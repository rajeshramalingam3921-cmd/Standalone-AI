# ADR 0011: Multi-User Accounts, Roles, and Per-Project Sharing

## Context

Thiran AI started with a single installation owner authenticated by one password. To collaborate
with teammates without sharing the owner's credentials or exposing unrelated projects, the
platform needs individual user accounts, role-based access control (RBAC), and explicit
per-project sharing.

## Decision

1. **Backward-compatible owner + member accounts (`0007_multi_user`)**:
   - The installation `owner` remains unchanged (`POST /api/auth/login` with password only, or
     `username: "owner"`). Existing single-owner deployments and scripts keep working without
     modification.
   - Additional accounts live in `users` (`id`, case-insensitive unique `username`, scrypt
     `password_hash`, `disabled`, timestamps). Only the owner can create, disable, or reset
     passwords for member accounts (`/api/users`).
   - `sessions` gains a nullable `user_id` column (`null` = owner session, UUID = member session).
     Disabling a user or resetting their password deletes all of their active sessions.
   - `GET /api/auth/me` returns `{ id, username, role }` for the active session without changing
     the shape of `GET /api/auth/session`.

2. **Explicit per-project sharing (`project_members`)**:
   - Member accounts start with **zero** project access.
   - Access is granted per project with one of three roles:
     - `viewer`: read-only access to project metadata, tasks, files, chat history, diffs, runs,
       and project-scoped audit logs.
     - `editor`: `viewer` + create/act on tasks, chat, propose/apply/reject/revert changes, run
       allow-listed commands, and perform task git actions.
     - `admin`: `editor` + update project settings/commands/git flags and manage project members.
   - Accessing an unshared project returns `404` (never confirms whether the project exists).
   - Performing an action above the user's role returns `403 forbidden`.
   - Global operations (`POST /api/projects`, `POST /api/templates/scaffold`, `/api/users`,
     `/api/system/status`, global unscoped `/api/audit`) remain owner-only.

3. **Centralized RBAC enforcement (`apps/server/src/auth/rbac.ts`)**:
   - Enforced directly inside the Fastify authentication `onRequest` hook for all `/api/*` routes
     so new project routes cannot accidentally bypass authorization checks.

## Consequences

- Teams can share individual projects with least-privilege roles (`viewer`, `editor`, `admin`)
  while keeping system administration and unshared projects isolated to the owner.
- All account creation, disable/reset, and project-sharing changes are recorded in the
  append-only audit log (`user.created`, `user.updated`, `project.member_set`,
  `project.member_removed`).
