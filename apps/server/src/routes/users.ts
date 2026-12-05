import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  ProjectMemberSetSchema,
  UserCreateSchema,
  UserUpdateSchema,
  type ApiError,
} from '@thiran/shared';
import { z } from 'zod';
import { checkPasswordStrength, hashPassword } from '../auth/password.js';
import { requireOwner, requireProjectRole } from '../auth/rbac.js';
import { ConflictError, NotFoundError } from '../store/errors.js';
import type { Store } from '../store/types.js';

const Uuid = z.uuid();

function validationError(reply: FastifyReply, error: z.ZodError) {
  return reply.status(400).send({
    error: 'validation_error',
    message: 'Some fields are invalid.',
    issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  } satisfies ApiError);
}

export function registerUserRoutes(app: FastifyInstance, store: Store): void {
  // Owner-only user account management.
  app.get('/api/users', async (req, reply) => {
    if (!requireOwner(req, reply)) return;
    return store.listUsers();
  });

  app.post('/api/users', async (req, reply) => {
    if (!requireOwner(req, reply)) return;
    const parsed = UserCreateSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const weak = checkPasswordStrength(parsed.data.password);
    if (weak) {
      return reply.status(400).send({
        error: 'validation_error',
        message: weak,
        issues: [{ path: 'password', message: weak }],
      } satisfies ApiError);
    }
    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const user = await store.createUser({ username: parsed.data.username, passwordHash });
      await app.audit.record({
        actor: 'owner',
        action: 'user.created',
        targetType: 'user',
        targetId: user.id,
        detail: { username: user.username },
      });
      return reply.status(201).send(user);
    } catch (e) {
      if (e instanceof ConflictError) {
        return reply.status(409).send({ error: 'conflict', message: e.message } satisfies ApiError);
      }
      throw e;
    }
  });

  app.patch<{ Params: { userId: string } }>('/api/users/:userId', async (req, reply) => {
    if (!requireOwner(req, reply)) return;
    const { userId } = req.params;
    if (!Uuid.safeParse(userId).success) {
      return reply
        .status(404)
        .send({ error: 'not_found', message: 'User not found.' } satisfies ApiError);
    }
    const parsed = UserUpdateSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);

    let passwordHash: string | undefined;
    if (parsed.data.password !== undefined) {
      const weak = checkPasswordStrength(parsed.data.password);
      if (weak) {
        return reply.status(400).send({
          error: 'validation_error',
          message: weak,
          issues: [{ path: 'password', message: weak }],
        } satisfies ApiError);
      }
      passwordHash = await hashPassword(parsed.data.password);
    }

    try {
      const updated = await store.updateUser(userId, {
        ...(parsed.data.disabled !== undefined && { disabled: parsed.data.disabled }),
        ...(passwordHash !== undefined && { passwordHash }),
      });
      await app.audit.record({
        actor: 'owner',
        action: 'user.updated',
        targetType: 'user',
        targetId: updated.id,
        detail: {
          username: updated.username,
          ...(parsed.data.disabled !== undefined && { disabled: parsed.data.disabled }),
          ...(passwordHash !== undefined && { passwordReset: true }),
        },
      });
      return updated;
    } catch (e) {
      if (e instanceof NotFoundError) {
        return reply
          .status(404)
          .send({ error: 'not_found', message: 'User not found.' } satisfies ApiError);
      }
      throw e;
    }
  });

  // Per-project sharing (owner or project admin).
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/members',
    async (req, reply) => {
      const { projectId } = req.params;
      if (!Uuid.safeParse(projectId).success || !(await store.getProject(projectId))) {
        return reply
          .status(404)
          .send({ error: 'not_found', message: 'Project not found.' } satisfies ApiError);
      }
      if (!(await requireProjectRole(store, req, reply, projectId, 'admin'))) return;
      return store.listProjectMembers(projectId);
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/members',
    async (req, reply) => {
      const { projectId } = req.params;
      if (!Uuid.safeParse(projectId).success || !(await store.getProject(projectId))) {
        return reply
          .status(404)
          .send({ error: 'not_found', message: 'Project not found.' } satisfies ApiError);
      }
      if (!(await requireProjectRole(store, req, reply, projectId, 'admin'))) return;
      const parsed = ProjectMemberSetSchema.safeParse(req.body);
      if (!parsed.success) return validationError(reply, parsed.error);
      try {
        const member = await store.setProjectMember(
          projectId,
          parsed.data.userId,
          parsed.data.role,
        );
        await app.audit.record({
          actor: 'owner',
          action: 'project.member_set',
          projectId,
          targetType: 'user',
          targetId: member.userId,
          detail: {
            username: member.username,
            role: member.role,
            by: req.auth?.username ?? 'owner',
          },
        });
        return reply.status(200).send(member);
      } catch (e) {
        if (e instanceof NotFoundError) {
          return reply
            .status(404)
            .send({ error: 'not_found', message: e.message } satisfies ApiError);
        }
        throw e;
      }
    },
  );

  app.delete<{ Params: { projectId: string; userId: string } }>(
    '/api/projects/:projectId/members/:userId',
    async (req, reply) => {
      const { projectId, userId } = req.params;
      if (
        !Uuid.safeParse(projectId).success ||
        !Uuid.safeParse(userId).success ||
        !(await store.getProject(projectId))
      ) {
        return reply
          .status(404)
          .send({ error: 'not_found', message: 'Project or user not found.' } satisfies ApiError);
      }
      if (!(await requireProjectRole(store, req, reply, projectId, 'admin'))) return;
      const removed = await store.removeProjectMember(projectId, userId);
      if (!removed) {
        return reply
          .status(404)
          .send({ error: 'not_found', message: 'Member not found.' } satisfies ApiError);
      }
      await app.audit.record({
        actor: 'owner',
        action: 'project.member_removed',
        projectId,
        targetType: 'user',
        targetId: userId,
        detail: { by: req.auth?.username ?? 'owner' },
      });
      return { removed: true };
    },
  );
}
