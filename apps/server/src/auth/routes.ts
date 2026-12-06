import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { LoginSchema, type ApiError, type CurrentUser, type SessionStatus } from '@thiran/shared';
import type { AppConfig } from '../config.js';
import type { Store } from '../store/types.js';
import { verifyPassword } from './password.js';
import { enforceRouteRbac } from './rbac.js';

export const SESSION_COOKIE = 'thiran_session';

/** Only a SHA-256 of the session token is stored; a leaked database cannot be replayed. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Routes reachable without a session. Everything else under /api requires one. */
const PUBLIC_ROUTES = new Set([
  '/api/health',
  '/api/auth/session',
  '/api/auth/login',
  '/api/auth/logout',
]);

export interface AuthOptions {
  now?: () => Date;
}

export function registerAuth(
  app: FastifyInstance,
  store: Store,
  config: AppConfig,
  opts: AuthOptions = {},
): void {
  const now = opts.now ?? (() => new Date());
  const ttlMs = config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.COOKIE_SECURE,
  } as const;

  async function resolveCurrentUser(req: FastifyRequest): Promise<CurrentUser | undefined> {
    const token = req.cookies[SESSION_COOKIE];
    if (!token || token.length > 200) return undefined;
    const session = await store.getSession(hashToken(token));
    if (!session || new Date(session.expiresAt) <= now()) return undefined;
    if (!session.userId) {
      return { id: null, username: 'owner', role: 'owner' };
    }
    const user = await store.getUserById(session.userId);
    if (!user || user.disabled) return undefined;
    return { id: user.id, username: user.username, role: 'member' };
  }

  const unauthenticated = (reply: FastifyReply) =>
    reply
      .status(401)
      .send({ error: 'unauthenticated', message: 'Please sign in.' } satisfies ApiError);

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0]!;
    if (!path.startsWith('/api/') || PUBLIC_ROUTES.has(path)) return;
    const user = await resolveCurrentUser(req);
    if (!user) return unauthenticated(reply);
    req.auth = user;
    if (!(await enforceRouteRbac(store, req, reply))) return reply;
  });

  app.get('/api/auth/session', async (req): Promise<SessionStatus> => {
    const setupRequired = !(await store.getOwnerPasswordHash());
    return { authenticated: !setupRequired && !!(await resolveCurrentUser(req)), setupRequired };
  });

  app.get('/api/auth/me', async (req): Promise<CurrentUser> => {
    return req.auth!;
  });

  app.post(
    '/api/auth/login',
    {
      config: {
        // Brute-force protection: limited attempts per client per 15 minutes.
        rateLimit: { max: config.LOGIN_RATE_LIMIT_MAX, timeWindow: '15 minutes' },
      },
    },
    async (req, reply) => {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: 'validation_error', message: 'Password is required.' } satisfies ApiError);
      }

      const username = parsed.data.username?.trim() ?? '';
      const isOwnerLogin = username === '' || username.toLowerCase() === 'owner';

      let sessionUserId: string | null = null;
      let loggedUsername = 'owner';

      if (isOwnerLogin) {
        const stored = await store.getOwnerPasswordHash();
        if (!stored) {
          return reply.status(409).send({
            error: 'setup_required',
            message: 'No owner password is set. Run the set-password command on the server.',
          } satisfies ApiError);
        }
        if (!(await verifyPassword(parsed.data.password, stored))) {
          req.log.warn({ ip: req.ip }, 'Failed login attempt');
          await app.audit.record({
            actor: 'system',
            action: 'auth.login_failed',
            detail: { ip: req.ip, username: 'owner' },
          });
          return reply.status(401).send({
            error: 'invalid_credentials',
            message: 'Incorrect password.',
          } satisfies ApiError);
        }
      } else {
        const user = await store.getUserByUsername(username);
        if (
          !user ||
          user.disabled ||
          !(await verifyPassword(parsed.data.password, user.passwordHash))
        ) {
          req.log.warn({ ip: req.ip, username }, 'Failed member login attempt');
          await app.audit.record({
            actor: 'system',
            action: 'auth.login_failed',
            detail: { ip: req.ip, username },
          });
          return reply.status(401).send({
            error: 'invalid_credentials',
            message: 'Incorrect username or password.',
          } satisfies ApiError);
        }
        sessionUserId = user.id;
        loggedUsername = user.username;
      }

      await store.deleteExpiredSessions(now());
      const token = randomBytes(32).toString('base64url');
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + ttlMs);
      await store.createSession({
        tokenHash: hashToken(token),
        userId: sessionUserId,
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
      req.log.info({ ip: req.ip, username: loggedUsername }, 'User signed in');
      await app.audit.record({
        actor: 'owner',
        action: 'auth.login',
        detail: { ip: req.ip, username: loggedUsername },
      });
      return reply
        .setCookie(SESSION_COOKIE, token, { ...cookieOptions, expires: expiresAt })
        .send({ authenticated: true, setupRequired: false } satisfies SessionStatus);
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const current = await resolveCurrentUser(req);
    if (token && token.length <= 200) await store.deleteSession(hashToken(token));
    await app.audit.record({
      actor: 'owner',
      action: 'auth.logout',
      detail: { ip: req.ip, ...(current && { username: current.username }) },
    });
    return reply
      .clearCookie(SESSION_COOKIE, cookieOptions)
      .send({ authenticated: false, setupRequired: false } satisfies SessionStatus);
  });
}
