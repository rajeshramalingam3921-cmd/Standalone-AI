import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  COMMAND_NAMES,
  ChangeSetCreateSchema,
  TaskGitActionSchema,
  type ApiError,
  type FileContent,
  type FileEntry,
  type Project,
  type WorkspaceInfo,
} from '@thiran/shared';
import { z } from 'zod';
import {
  ChangeConflictError,
  NoChangesError,
  applyChangeSet,
  prepareChangeSet,
  revertChangeSet,
  toView,
} from '../agent/changes.js';
import type { AgentEngine } from '../agent/engine.js';
import { GitError, gitInfo } from '../agent/git.js';
import {
  applyWithGit,
  mergeTaskBranch,
  revertWithGit,
  switchBranch,
  type GitWriteResult,
} from '../agent/task-branch.js';
import type { ProjectLocks } from '../agent/locks.js';
import { runCommand } from '../agent/runner.js';
import {
  WorkspaceError,
  openWorkspace,
  resolveWorkspace,
  type Workspace,
} from '../agent/workspace.js';
import type { AppConfig } from '../config.js';
import type { Store } from '../store/types.js';

const Uuid = z.uuid();

const WS_ERROR_STATUS: Record<WorkspaceError['code'], number> = {
  not_configured: 409,
  not_allowed: 409,
  missing: 409,
  invalid_path: 400,
  denied: 403,
  not_found: 404,
  not_a_file: 400,
  not_a_directory: 400,
  too_large: 413,
  binary: 415,
};

const send = (reply: FastifyReply, status: number, body: ApiError & Record<string, unknown>) =>
  reply.status(status).send(body);

export function registerWorkspaceRoutes(
  app: FastifyInstance,
  store: Store,
  config: AppConfig,
  locks: ProjectLocks,
  agent: AgentEngine,
  now: () => Date = () => new Date(),
): void {
  async function getProject(id: string) {
    return Uuid.safeParse(id).success ? store.getProject(id) : undefined;
  }

  /** Resolve the project's folder; replies with an error and returns undefined if unusable. */
  async function workspaceOf(
    project: Project,
    reply: FastifyReply,
  ): Promise<Workspace | undefined> {
    const st = await resolveWorkspace(project.workspacePath, config.WORKSPACE_ROOTS);
    if (st.state !== 'ok') {
      send(reply, 409, {
        error: 'workspace_unavailable',
        message: 'The project folder is not set, not allowed, or missing.',
        state: st.state,
      });
      return undefined;
    }
    return openWorkspace(st.root);
  }

  function handle(reply: FastifyReply, e: unknown) {
    if (e instanceof WorkspaceError) {
      return send(reply, WS_ERROR_STATUS[e.code], { error: `file_${e.code}`, message: e.message });
    }
    if (e instanceof ChangeConflictError) {
      return send(reply, 409, {
        error: 'files_changed',
        message: 'Some files changed in the meantime.',
        paths: e.paths,
      });
    }
    if (e instanceof GitError) {
      return send(reply, 409, {
        error: e.code,
        message: e.message,
        ...(e.paths.length > 0 && { paths: e.paths }),
      });
    }
    if (e instanceof NoChangesError) {
      return send(reply, 400, { error: 'no_changes', message: 'Nothing would change.' });
    }
    throw e;
  }

  type P = { Params: { projectId: string } };

  app.get<P>('/api/projects/:projectId/workspace', async (req, reply) => {
    const project = await getProject(req.params.projectId);
    if (!project) return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
    const st = await resolveWorkspace(project.workspacePath, config.WORKSPACE_ROOTS);
    const git = st.state === 'ok' ? await gitInfo(st.root) : null;
    // The resolved absolute path is not returned; the owner already knows the folder.
    return { state: st.state, commands: project.commands, git } satisfies WorkspaceInfo;
  });

  app.get<P & { Querystring: { dir?: string } }>(
    '/api/projects/:projectId/files',
    async (req, reply) => {
      const project = await getProject(req.params.projectId);
      if (!project) return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
      const ws = await workspaceOf(project, reply);
      if (!ws) return reply;
      try {
        return (await ws.list(String(req.query.dir ?? ''))) satisfies FileEntry[];
      } catch (e) {
        return handle(reply, e);
      }
    },
  );

  app.get<P & { Querystring: { path?: string } }>(
    '/api/projects/:projectId/file',
    async (req, reply) => {
      const project = await getProject(req.params.projectId);
      if (!project) return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
      const ws = await workspaceOf(project, reply);
      if (!ws) return reply;
      try {
        return (await ws.read(String(req.query.path ?? ''))) satisfies FileContent;
      } catch (e) {
        return handle(reply, e);
      }
    },
  );

  // ---- Change sets: propose → review diff → apply (owner) → optional revert ----

  app.get<P>('/api/projects/:projectId/changes', async (req, reply) => {
    if (!(await getProject(req.params.projectId))) {
      return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
    }
    const list = await store.listChangeSets(req.params.projectId);
    return list.map((cs) => {
      const v = toView(cs);
      return { ...v, files: v.files.map(({ diff: _diff, ...f }) => f) };
    });
  });

  app.post<P>('/api/projects/:projectId/changes', async (req, reply) => {
    const project = await getProject(req.params.projectId);
    if (!project) return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
    const parsed = ChangeSetCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return send(reply, 400, {
        error: 'validation_error',
        message: 'Some fields are invalid.',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const ws = await workspaceOf(project, reply);
    if (!ws) return reply;
    try {
      const cs = await prepareChangeSet(
        ws,
        {
          projectId: project.id,
          title: parsed.data.title,
          source: 'user',
          files: parsed.data.files,
        },
        now(),
      );
      await store.createChangeSet(cs);
      await app.audit.record({
        actor: 'owner',
        action: 'change.created',
        projectId: project.id,
        targetType: 'change',
        targetId: cs.id,
        detail: { title: cs.title, paths: cs.files.map((f) => f.path) },
      });
      return reply.status(201).send(toView(cs));
    } catch (e) {
      return handle(reply, e);
    }
  });

  type C = { Params: { projectId: string; changeId: string } };

  async function loadChange(req: { params: C['Params'] }, reply: FastifyReply) {
    const project = await getProject(req.params.projectId);
    const cs =
      project && Uuid.safeParse(req.params.changeId).success
        ? await store.getChangeSet(project.id, req.params.changeId)
        : undefined;
    if (!project || !cs) {
      send(reply, 404, { error: 'not_found', message: 'Change not found.' });
      return undefined;
    }
    return { project, cs };
  }

  app.get<C>('/api/projects/:projectId/changes/:changeId', async (req, reply) => {
    const found = await loadChange(req, reply);
    return found ? toView(found.cs) : reply;
  });

  app.post<C>('/api/projects/:projectId/changes/:changeId/reject', async (req, reply) => {
    const found = await loadChange(req, reply);
    if (!found) return reply;
    const ok = await store.setChangeSetStatus(
      found.project.id,
      found.cs.id,
      'pending',
      'rejected',
      now().toISOString(),
    );
    if (!ok)
      return send(reply, 409, {
        error: 'invalid_state',
        message: 'Only pending changes can be rejected.',
      });
    await app.audit.record({
      actor: 'owner',
      action: 'change.rejected',
      projectId: found.project.id,
      targetType: 'change',
      targetId: found.cs.id,
      detail: { source: found.cs.source, paths: found.cs.files.map((f) => f.path) },
    });
    await agent.onChangeRejected(found.project, found.cs);
    return toView((await store.getChangeSet(found.project.id, found.cs.id))!);
  });

  for (const action of ['apply', 'revert'] as const) {
    app.post<C>(`/api/projects/:projectId/changes/:changeId/${action}`, async (req, reply) => {
      const found = await loadChange(req, reply);
      if (!found) return reply;
      const { project, cs } = found;
      const [from, to] =
        action === 'apply' ? (['pending', 'applied'] as const) : (['applied', 'reverted'] as const);
      if (cs.status !== from) {
        return send(reply, 409, { error: 'invalid_state', message: `Change is ${cs.status}.` });
      }
      const ws = await workspaceOf(project, reply);
      if (!ws) return reply;
      if (!locks.tryAcquire(project.id)) {
        return send(reply, 409, {
          error: 'busy',
          message: 'Another operation is running for this project.',
        });
      }
      const task =
        cs.source === 'agent' && cs.taskId ? await store.getTask(project.id, cs.taskId) : undefined;
      // With branch per task on, every write is committed (agent changes on the task branch).
      const useGit = project.gitBranches;
      let done: boolean;
      let gitResult: GitWriteResult | null = null;
      try {
        if (useGit) {
          gitResult = await (action === 'apply'
            ? applyWithGit(ws, cs, task)
            : revertWithGit(ws, cs, task));
        } else {
          await (action === 'apply' ? applyChangeSet(ws, cs) : revertChangeSet(ws, cs));
        }
        done = await store.setChangeSetStatus(project.id, cs.id, from, to, now().toISOString());
        req.log.info(
          { projectId: project.id, changeId: cs.id, files: cs.files.length },
          `Change ${action}`,
        );
      } catch (e) {
        if (e instanceof GitError) {
          await app.audit.record({
            actor: 'owner',
            action: 'git.failed',
            projectId: project.id,
            targetType: 'change',
            targetId: cs.id,
            detail: { attempted: action, code: e.code, paths: e.paths },
          });
        }
        if (e instanceof ChangeConflictError) {
          await app.audit.record({
            actor: 'owner',
            action: 'change.conflict',
            projectId: project.id,
            targetType: 'change',
            targetId: cs.id,
            detail: { attempted: action, paths: e.paths },
          });
        }
        return handle(reply, e);
      } finally {
        locks.release(project.id);
      }
      if (done) {
        await app.audit.record({
          actor: 'owner',
          action: action === 'apply' ? 'change.applied' : 'change.reverted',
          projectId: project.id,
          targetType: 'change',
          targetId: cs.id,
          detail: { source: cs.source, paths: cs.files.map((f) => f.path) },
        });
      }
      if (gitResult) await recordGitWrite(project.id, cs.id, task, gitResult);
      // An applied agent change triggers the owner-defined checks (outside the lock above).
      if (done && action === 'apply') await agent.onChangeApplied(project, cs);
      return toView((await store.getChangeSet(project.id, cs.id))!);
    });
  }

  async function recordGitWrite(
    projectId: string,
    changeId: string,
    task: { id: string } | undefined,
    r: GitWriteResult,
  ) {
    if (r.createdBranch) {
      await app.audit.record({
        actor: 'owner',
        action: 'git.branch_created',
        projectId,
        targetType: 'task',
        targetId: task?.id ?? null,
        detail: { branch: r.createdBranch, from: r.switchedFrom },
      });
    }
    await app.audit.record({
      actor: 'owner',
      action: 'git.committed',
      projectId,
      targetType: 'change',
      targetId: changeId,
      detail: { branch: r.branch, commit: r.commit },
    });
    if (task && r.git) {
      await agent.setGit(
        projectId,
        task.id,
        r.git,
        `Git: \`${r.branch}\` branch-இல் commit ${r.commit.slice(0, 10)}`,
      );
    }
  }

  // ---- Task branch: switch / merge (owner only) ----

  app.post<{ Params: { projectId: string; taskId: string } }>(
    '/api/projects/:projectId/tasks/:taskId/git',
    async (req, reply) => {
      const { projectId, taskId } = req.params;
      const project = await getProject(projectId);
      const task =
        project && Uuid.safeParse(taskId).success
          ? await store.getTask(project.id, taskId)
          : undefined;
      if (!project || !task)
        return send(reply, 404, { error: 'not_found', message: 'Task not found.' });
      const parsed = TaskGitActionSchema.safeParse(req.body);
      if (!parsed.success) {
        return send(reply, 400, { error: 'validation_error', message: 'Unknown git action.' });
      }
      const g = task.agent?.git;
      if (!g) {
        return send(reply, 409, {
          error: 'no_task_branch',
          message: 'This task has no git branch.',
        });
      }
      const action = parsed.data.action;
      if (action === 'merge') {
        // Only verified work is merged: every configured check passed.
        if (task.status !== 'completed') {
          return send(reply, 409, {
            error: 'not_verified',
            message: 'Only a completed (all checks passed) task can be merged.',
          });
        }
        if (g.merged) {
          return send(reply, 409, { error: 'already_merged', message: 'Already merged.' });
        }
      }
      const ws = await workspaceOf(project, reply);
      if (!ws) return reply;
      if (!locks.tryAcquire(project.id)) {
        return send(reply, 409, {
          error: 'busy',
          message: 'Another operation is running for this project.',
        });
      }
      try {
        if (action === 'merge') {
          const { commit } = await mergeTaskBranch(ws.root, g, task.title);
          const merged = { into: g.baseBranch, commit, at: now().toISOString() };
          await agent.setGit(
            project.id,
            task.id,
            { ...g, merged },
            `Git: \`${g.branch}\` → \`${g.baseBranch}\` merge (${commit.slice(0, 10)})`,
          );
          await app.audit.record({
            actor: 'owner',
            action: 'git.merged',
            projectId: project.id,
            targetType: 'task',
            targetId: task.id,
            detail: { branch: g.branch, into: g.baseBranch, commit },
          });
        } else {
          const to = action === 'switch_to_task' ? g.branch : g.baseBranch;
          const { from } = await switchBranch(ws.root, to);
          await app.audit.record({
            actor: 'owner',
            action: 'git.switched',
            projectId: project.id,
            targetType: 'task',
            targetId: task.id,
            detail: { from, to },
          });
        }
      } catch (e) {
        if (e instanceof GitError) {
          await app.audit.record({
            actor: 'owner',
            action: 'git.failed',
            projectId: project.id,
            targetType: 'task',
            targetId: task.id,
            detail: { attempted: action, code: e.code, paths: e.paths },
          });
        }
        return handle(reply, e);
      } finally {
        locks.release(project.id);
      }
      return {
        task: (await store.getTask(project.id, task.id))!,
        git: await gitInfo(ws.root),
      };
    },
  );

  // ---- Owner-defined commands (build / test / lint) ----

  app.get<P>('/api/projects/:projectId/runs', async (req, reply) => {
    if (!(await getProject(req.params.projectId))) {
      return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
    }
    return store.listRuns(req.params.projectId);
  });

  app.get<{ Params: { projectId: string; runId: string } }>(
    '/api/projects/:projectId/runs/:runId',
    async (req, reply) => {
      const run =
        Uuid.safeParse(req.params.runId).success && Uuid.safeParse(req.params.projectId).success
          ? await store.getRun(req.params.projectId, req.params.runId)
          : undefined;
      return run ?? send(reply, 404, { error: 'not_found', message: 'Run not found.' });
    },
  );

  app.post<P>(
    '/api/projects/:projectId/runs',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const project = await getProject(req.params.projectId);
      if (!project) return send(reply, 404, { error: 'not_found', message: 'Project not found.' });
      const parsed = z
        .object({ name: z.enum(COMMAND_NAMES) })
        .strict()
        .safeParse(req.body);
      if (!parsed.success)
        return send(reply, 400, { error: 'validation_error', message: 'Unknown command.' });
      const argv = project.commands[parsed.data.name];
      if (!argv) {
        return send(reply, 400, {
          error: 'command_not_configured',
          message: 'This command is not set up.',
        });
      }
      const ws = await workspaceOf(project, reply);
      if (!ws) return reply;
      if (!locks.tryAcquire(project.id)) {
        return send(reply, 409, {
          error: 'busy',
          message: 'Another operation is running for this project.',
        });
      }
      const run = await store.createRun({
        id: randomUUID(),
        projectId: project.id,
        name: parsed.data.name,
        argv,
        status: 'running',
        exitCode: null,
        output: '',
        startedAt: now().toISOString(),
        finishedAt: null,
      });
      req.log.info({ projectId: project.id, runId: run.id, name: run.name }, 'Command started');
      await app.audit.record({
        actor: 'owner',
        action: 'command.started',
        projectId: project.id,
        targetType: 'run',
        targetId: run.id,
        detail: { name: run.name, argv },
      });
      // Runs in the background; the client polls GET /runs/:id.
      void runCommand({
        argv,
        cwd: ws.root,
        timeoutMs: config.COMMAND_TIMEOUT_MS,
        maxOutput: config.COMMAND_OUTPUT_MAX,
      })
        .then(async (r) => {
          await store.updateRun(project.id, run.id, {
            status: r.status,
            exitCode: r.exitCode,
            output: r.output,
            finishedAt: now().toISOString(),
          });
          await app.audit.record({
            actor: 'owner',
            action: 'command.finished',
            projectId: project.id,
            targetType: 'run',
            targetId: run.id,
            detail: { name: run.name, status: r.status, exitCode: r.exitCode },
          });
        })
        .catch((e: unknown) =>
          app.log.error({ err: e, runId: run.id }, 'Command bookkeeping failed'),
        )
        .finally(() => locks.release(project.id));
      return reply.status(202).send(run);
    },
  );
}
