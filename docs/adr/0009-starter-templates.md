# ADR 0009: Starter Project Templates

## Context

The roadmap calls for starter templates covering common small-business applications
(`business-site`, `dashboard`, `pos`, `erp`, `accounting`) where each template builds and passes
its own tests with no unverified compliance claims.

## Decision

1. **Zero-dependency Node 22+ ESM templates under `templates/<id>/`**:
   - Each template runs directly on Node 22 (`node scripts/build.mjs`, `node --test`,
     `node dist/server.mjs`) without requiring an external package installation step at scaffold
     time.
   - Each template binds to `127.0.0.1` by default, sets `X-Content-Type-Options: nosniff`, and
     uses integer minor units for money (`pos`, `accounting`) to avoid floating-point drift.
   - Regulated-domain templates (`pos`, `erp`, `accounting`) carry explicit disclaimers in both
     the API catalog and generated `README.md` stating they are starter apps only and make no
     statutory, tax, GST/VAT, or payment-compliance claims.

2. **Sandboxed scaffolder (`POST /api/templates/scaffold`)**:
   - Target path must be absolute and resolve strictly inside a configured `WORKSPACE_ROOTS`
     folder (never a root itself, never through a symlink).
   - Refuses non-empty folders (`409 folder_not_empty`) so existing user files can never be
     overwritten.
   - Writes every file atomically through the existing `openWorkspace` sandbox, pre-populates
     the project's `build` and `test` allow-listed commands, and records a `template.scaffolded`
     audit event.

## Consequences

- Every template is continuously tested by the server test suite (`templates.test.ts`), which
  scaffolds all 5 templates and runs their real `build` and `test` commands via `runCommand`.
- Owners can start a working, verified project from the mobile UI in one step and immediately
  hand follow-up customization tasks to the Thiran AI agent.
