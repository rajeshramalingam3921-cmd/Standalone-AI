# Roadmap

Each phase must pass `pnpm check` and its acceptance criteria before the next starts.

| Phase | Scope                                                               | Acceptance criteria                                                                                     | Status         |
| ----- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------- |
| 1     | Inspect environment, write plan                                     | This document + ARCHITECTURE + SECURITY                                                                 | ✅ Done        |
| 2     | Monorepo, config, lint/test/build, CI, health endpoint, mobile UI   | `pnpm check` green; UI shows live server status on iPhone viewport                                      | ✅ Done        |
| 3     | Workspace UI: project dashboard, project create/select, task list   | Usable at 375px width; status badges for waiting/running/failed/completed; state survives refresh       | ✅ Done        |
| 4     | PostgreSQL + ORM, projects/tasks/events API, owner auth, rate limit | Integration tests against a real test DB; unauthenticated requests rejected; per-project data isolation | ✅ Done        |
| 5     | AI provider layer (Claude first) + chat UI                          | Mocked-provider tests for errors/rate limits/timeouts; keys never reach the browser or logs             | ✅ Done        |
| 6     | Agent engine: sandboxed file ops, diffs, approvals, command runner  | Path-escape tests; destructive actions blocked without approval; diff shown before apply                | ✅ Done        |
| 7     | Logging, audit, backups/rollback, dependency/security checks        | Audit trail for every change; rollback verified on a sample project                                     | ✅ Done        |
| 8     | End-to-end workflow test, setup/usage/deploy docs                   | Plan→approve→execute→verify→report on a sample project, verified end to end                             | ✅ Done (mock) |
| 9     | Git branch per task (opt-in), merge after verification              | Commit per applied change; refuses over uncommitted work; merge only for completed tasks                | ✅ Done        |
| 10    | Second AI review of proposed diffs (advisory)                       | Review shown with every diff; cannot write; failure never blocks; can be turned off                     | ✅ Done (mock) |
| 11    | Starter templates (business site, dashboard, POS, ERP, accounting)  | Each template builds and passes its own tests; no unverified compliance claims                          | ✅ Done        |
| 12    | Opt-in agent pre-approval checks in isolated git worktree           | Checks run in ephemeral worktree before approval; owner folder untouched; always cleaned up             | ✅ Done        |
| 13    | Multi-user accounts, roles (`viewer`/`editor`/`admin`) & sharing    | Unshared projects isolated (404); role checks enforced centrally; disable/reset revokes sessions        | ✅ Done        |

## Phase 1 findings (2026-11-24)

- Repository was empty (no commits, no files) — nothing to reuse or overwrite.
- Cloud environment: Node 22.23, pnpm 10.28, Git 2.43, PostgreSQL 16 (installed, not running),
  Docker, Rust, Playwright/Chromium.
- No Windows laptop connected; Windows-specific setup is unverified.
- No AI provider API keys configured (needed from Phase 5).

## Phase 3 notes (2026-11-25)

- Persistence is a JSON file (`DATA_DIR/thiran.json`, default `.thiran-data/`) behind a
  `Store` interface; Phase 4 replaces it with PostgreSQL without changing the API.
  Writes are serialized and atomic (temp file + rename, mode 600). A corrupt file stops the
  server instead of being overwritten.
- Tasks are created as `draft`. Users can only **approve**, **request changes** or **cancel**;
  no one can mark a task completed by hand — that will come only from verification (Phase 6).
- Verified in Chromium at iPhone 13 size: create project → add tasks → cancel (two-tap
  confirm) → filter → reload keeps screen, drafts and state → dashboard counts → server
  restart keeps data. Not yet verified on a physical iPhone.

## Phase 4 notes (2026-11-25)

- PostgreSQL via Drizzle ORM (ADR 0002); JSON file remains for zero-setup use. Both pass the
  same store contract tests (9 contract + 2 import tests run against real PostgreSQL 16).
- Owner sign-in with server-side sessions; login and API rate limits.
- Verified end to end on PostgreSQL 16: refusal with pending migrations → `db:migrate` →
  `db:import-json` of Phase 3 data → `set-password` in a real terminal (input not echoed) →
  browser sign-in at iPhone 13 size → create task → reload → logout → API returns 401;
  6th login attempt in 15 minutes returns 429; passwords never appear in logs.
- Not yet verified: physical iPhone, Windows host, CI run on GitHub.

## Phase 5 notes (2026-11-25)

- Provider interface (`apps/server/src/ai/types.ts`) with an Anthropic implementation (official
  SDK, streaming, effort setting, prompt caching, server-side safety fallback) and an offline
  mock. Adding another provider = one file implementing `AiProvider`.
- Per-project conversations in PostgreSQL/JSON (migration `0001_chat`, additive only).
- SSE streaming with stop, one-reply-at-a-time lock, per-client rate limit, safe error codes.
- Verified: provider tests against a local fake Messages API (streaming, request shape, every
  error class, timeout, abort, refusal, fallback model); chat API and UI tests; browser run at
  iPhone 13 size with the mock provider (send, stream, stop, error + retry, reload restores
  messages and draft). Migration applied to the dev database after a `pg_dump` backup.
- **Not verified: a real Claude API call** — no API key was available in this environment.

## Phase 6a notes (2026-11-25)

- Sandbox (`apps/server/src/agent/workspace.ts`), change sets with diff/apply/revert
  (`changes.ts`), command runner (`runner.ts`); migration `0002_workspace` (additive).
- Verified: 29 adversarial sandbox tests (traversal, symlink escape, secrets, devices,
  binary/non-UTF-8, atomic writes), runner tests (no shell, no secret env, process-tree kill on
  timeout, output cap), API tests (conflicts, isolation, busy lock), store contract on
  PostgreSQL. Browser run at iPhone 13 size on a sample project: folder outside the roots
  refused → test fails on a real bug → fix in editor → diff → two-tap apply → test passes →
  rollback → manual edit made meanwhile is not overwritten.
- Not verified: Windows (paths, `cmd.exe` wrapper, `taskkill`), a physical iPhone.

## Phase 6b notes (2026-11-25)

- Agent engine (`apps/server/src/agent/engine.ts`) on the task state machine; tools in
  `tools.ts`; Tamil report built from recorded facts (`report.ts`); migration `0003_agent`.
- Messages API tool loop in the provider (`runAgent`): no forced tool choice, full assistant
  content passed back, all tool results in one message, no tool runs from a `max_tokens`-cut
  turn, `is_error` results, turn/token limits.
- Verified: agent loop against a local fake Messages API (parallel tools, thinking echo,
  truncation, refusal, limits); 12 workflow tests (happy path, failing checks, no checks,
  limits, feedback, reject, cancel, double tap, restart recovery) and an adversarial scripted
  agent (secrets, traversal, `.git`, unknown tools, unconfigured checks); browser run at iPhone
  13 size with the mock agent: plan → approve → diff → apply → test fails → honest "needs
  attention" report → re-plan → request changes.
- Bugs found and fixed by these tests: failed-check output was dropped before re-planning;
  restart recovery could hang on an already-aborted run; `/task/` URLs fell back to the
  dashboard.
- **Not verified: a real Claude agent run** (no API key here), Windows, physical iPhone.

## Phase 7 notes (2026-11-25)

- Audit log (`audit_events`, migration `0004_audit` with an append-only trigger) wired into
  auth, projects, tasks, changes, commands, the agent and the CLI. Audit and System pages.
- `pnpm backup` (pg_dump custom format or validated JSON copy, 0600), `pnpm restore` (JSON mode,
  refuses while the server runs, keeps a pre-restore copy), `docs/OPERATIONS.md`.
- Secret scan (`scripts/check-secrets.mjs`) in `pnpm check`; `pnpm audit:deps` in CI; patched a
  moderate dev-only advisory (esbuild inside drizzle-kit) with a pnpm override.
- Verified for real: backup before migration → migrate → backup → restore into a fresh database
  (identical row counts, server starts on it) → `DELETE FROM audit_events` refused.
- Bugs found by that run and fixed: a backup taken before a schema migration exited with an
  error (audit table not there yet); `.dump` files were world-readable.

## Phase 8 notes (2026-11-25)

- Production mode: one server serves the built UI (strict same-origin CSP, immutable hashed
  assets, no-cache HTML) and the API; `TRUST_PROXY` for a local HTTPS proxy; `pnpm start`.
- iPhone Home-Screen app: web manifest and icons.
- `pnpm e2e` (CI): built server as a real process with isolated temp data (never reads `.env`):
  sign-in → project → failing test → AI plan/approve/diff/apply → checks → honest report →
  audit → rollback → CLI backup → restart persistence → sign-out. ~3 s.
- `pnpm e2e:live --yes`: the same against the real Claude API; expects the agent to fix the
  sample bug and the test to pass. Guarded by an explicit key + `--yes`; token-capped.
- Guides: SETUP-WINDOWS, IPHONE-ACCESS, USER-GUIDE-TA.
- **Open verification items:** real Claude run, Windows, physical iPhone/Tailscale.

## Git branch per task (2026-12-03)

- Opt-in per project (Settings → Git). Every applied/reverted change is a commit; each AI task's
  changes go to `thiran/task-<id8>`, checks run there, and the owner can merge a completed task
  into its base branch (`--no-ff`) or switch between the branches from the task page (ADR 0007).
- Refuses to write over uncommitted work, half-done merges/rebases or a detached HEAD; never
  pushes, rebases or resets; repository hooks never run.
- Migration `0005_git_branches` (one column, additive).
- Verified: 8 tests against real git repositories (branch + commit + verify + merge, dirty-tree
  refusal leaves everything untouched, not-a-repo-root refusal, setting off, merge refused for
  unverified tasks, switch both ways, second attempt adds a commit, conflicting merge aborted,
  owner edits/reverts committed, hooks never run — this last test fails if the hook guard is
  removed); store contract on PostgreSQL 16; task page UI test.
- Not verified: Windows git, a physical iPhone.

## Second AI review of diffs (2026-12-05)

- Each proposed change is reviewed by a separate, read-only agent run before the owner sees it;
  verdict and findings are shown on the task and change pages as advice (ADR 0008).
  `AGENT_REVIEW=off` disables it; `AGENT_REVIEW_MODEL` picks the model.
- After a merge, the report's Git block is updated (it said "not merged yet" before).
- Verified: 6 review tests (diff and plan in the prompt, separate model and tools, review cannot
  write or read secrets, read_file shows the proposal, provider error / no submission recorded as
  "not reviewed" without blocking, off switch, config validation), task page UI test, browser run
  at iPhone 13 size with the mock reviewer.
- **Not verified: a real Claude review** (no API key here) — whether its findings are useful is
  unknown until `pnpm e2e:live` runs.

## Phase 11: Starter templates (2026-12-05)

- Five zero-dependency Node 22+ ESM starter templates under `templates/`: `business-site`,
  `dashboard`, `pos`, `erp`, and `accounting` (ADR 0009).
- Sandboxed scaffolder (`GET /api/templates`, `POST /api/templates/scaffold`) enforces
  `WORKSPACE_ROOTS`, refuses symlinks and non-empty folders, writes atomically, pre-configures
  allow-listed `build`/`test` commands, and logs `template.scaffolded`.
- Regulated-domain templates (`pos`, `erp`, `accounting`) include explicit disclaimers stating
  they make no certified tax, statutory, or compliance claims.
- Verified: `templates.test.ts` scaffolds all 5 templates and runs each template's real `build`
  and `test` commands; security refusal tests; `templates-ui.test.tsx`.

## Phase 12: Opt-in git worktree pre-approval checks (2026-12-05)

- Opt-in per project (`worktreeChecks`, migration `0006_worktree_checks`, ADR 0010).
- Runs owner-configured check commands on proposed diffs inside a temporary detached
  `git worktree` (no hooks, no fsmonitor, no server secrets), leaving the owner's working folder
  untouched before approval, and always removes/prunes the worktree in `finally`.
- Results and failure output snippets appear on the task page and in `agent.prechecks` audit
  events.
- Verified: real-git tests in `worktree-checks.test.ts` (pass, fail, untouched working tree,
  worktree cleanup, hook guard, non-git graceful skip).

## Phase 13: Multi-user accounts, roles and per-project sharing (2026-12-05)

- Additive migration `0007_multi_user` (`users`, `project_members`, nullable `sessions.user_id`,
  ADR 0011). Single-owner password-only login stays backward-compatible.
- Owner manages member accounts (`/api/users`, System page); owners and project admins share
  individual projects with `viewer`, `editor`, or `admin` roles (`/api/projects/:id/members`,
  Project Settings).
- Centralized RBAC enforcement in `apps/server/src/auth/rbac.ts`: unshared projects return 404,
  unauthorized mutations return 403, and disabling a user or resetting a password immediately
  revokes their active sessions.
- Verified: `multi-user.test.ts` covering isolation, all 3 project roles, owner-only boundaries,
  session revocation, and audit logging.

## Remaining external / environment-dependent items

- **Live Claude verification (`pnpm e2e:live --yes`)**: requires an `ANTHROPIC_API_KEY`.
- **Windows host & physical iPhone/Tailscale verification**: requires target hardware.
- **Native mobile wrapper**: only if the iPhone web app shell proves insufficient.
