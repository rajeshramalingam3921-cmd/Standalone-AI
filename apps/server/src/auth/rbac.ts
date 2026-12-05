import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  PROJECT_ROLE_RANK,
  type ApiError,
  type CurrentUser,
  type ProjectRole,
} from '@thiran/shared';
import { z } from 'zod';
import type { Store } from '../store/types.js';

const Uuid = z.uuid();

export function forbidden(
  reply: FastifyReply,
  message = 'You do not have permission for this action.',
) {
  return reply.status(403).send({ error: 'forbidden', message } satisfies ApiError);
}

export function requireOwner(req: FastifyRequest, reply: FastifyReply): boolean {
  if (req.auth?.role === 'owner') return true;
  void forbidden(reply, 'Only the installation owner can perform this action.');
  return false;
}

/**
 * Verify that `req.auth` has at least `minRole` on `projectId`.
 * - Owner always passes.
 * - A member without any grant on the project receives 404 (never leaks existence).
 * - A member with a lower role receives 403.
 */
export async function requireProjectRole(
  store: Store,
  req: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  minRole: ProjectRole,
): Promise<boolean> {
  if (req.auth?.role === 'owner') return true;
  if (!req.auth?.id || !Uuid.safeParse(projectId).success) {
    void reply
      .status(404)
      .send({ error: 'not_found', message: 'Project not found.' } satisfies ApiError);
    return false;
  }
  const role = await store.getProjectMemberRole(projectId, req.auth.id);
  if (!role) {
    void reply
      .status(404)
      .send({ error: 'not_found', message: 'Project not found.' } satisfies ApiError);
    return false;
  }
  if (PROJECT_ROLE_RANK[role] < PROJECT_ROLE_RANK[minRole]) {
    void forbidden(reply, `Requires ${minRole} access on this project.`);
    return false;
  }
  return true;
}

const PROJECT_PATH = /^\/api\/projects\/([^/]+)(\/.*)?$/;

/**
 * Centralized RBAC guard executed for every authenticated /api/* request so
 * no project or admin route can accidentally bypass role enforcement.
 */
export async function enforceRouteRbac(
  store: Store,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  if (req.auth?.role === 'owner') return true;

  const path = req.url.split('?')[0]!;
  const method = req.method;

  // Owner-only global endpoints.
  if (
    path === '/api/users' ||
    path.startsWith('/api/users/') ||
    path === '/api/system/status' ||
    (path === '/api/projects' && method === 'POST') ||
    (path === '/api/templates/scaffold' && method === 'POST')
  ) {
    void forbidden(reply, 'Only the installation owner can perform this action.');
    return false;
  }

  // Project-scoped routes: /api/projects/:projectId...
  const match = PROJECT_PATH.exec(path);
  if (match) {
    const projectId = decodeURIComponent(match[1]!);
    const sub = match[2] ?? '';

    let required: ProjectRole = 'viewer';
    if (sub === '' && method === 'PATCH') {
      required = 'admin';
    } else if (sub === '/members' || sub.startsWith('/members/')) {
      required = 'admin';
    } else if (method !== 'GET' && method !== 'HEAD') {
      required = 'editor';
    }

    return requireProjectRole(store, req, reply, projectId, required);
  }

  return true;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: CurrentUser;
  }
}
