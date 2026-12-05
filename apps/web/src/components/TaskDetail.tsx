import { useEffect, useState } from 'react';
import {
  AGENT_PHASE_LABEL_TA,
  RUN_STATUS_LABEL_TA,
  USER_TASK_ACTION_LABEL_TA,
  availableUserActions,
  type Task,
  type TaskGitAction,
  type TaskGitState,
  type TaskStatus,
  type UserTaskAction,
} from '@thiran/shared';
import { api } from '../api';
import { href } from '../router';
import { useResource } from '../useResource';
import { ErrorBox } from './FieldError';
import { ReviewCard } from './ReviewCard';
import { StatusBadge } from './StatusBadge';

const ACTIVE = new Set(['planning', 'executing', 'verifying']);

/** Very small Markdown subset for the server-built report: headings, lists, bold, code. Text only. */
export function ReportView({ text }: { text: string }) {
  return (
    <div className="report">
      {text.split('\n').map((line, i) => {
        if (line.startsWith('# ')) return <h3 key={i}>{line.slice(2)}</h3>;
        if (line.startsWith('## ')) return <h4 key={i}>{line.slice(3)}</h4>;
        if (line.trim() === '') return <div key={i} className="gap" />;
        if (/^_.*_$/.test(line))
          return (
            <small key={i} className="muted">
              {line.slice(1, -1)}
            </small>
          );
        const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((p, j) =>
          p.startsWith('**') ? (
            <strong key={j}>{p.slice(2, -2)}</strong>
          ) : p.startsWith('`') ? (
            <code key={j} className="mono">
              {p.slice(1, -1)}
            </code>
          ) : (
            p
          ),
        );
        return <p key={i}>{parts}</p>;
      })}
    </div>
  );
}

export function TaskDetail({ projectId, taskId }: { projectId: string; taskId: string }) {
  const [res, reload] = useResource(`task:${taskId}`, async () => {
    const r = await api.listTasks(projectId);
    if (!r.ok) return r;
    const t = r.data.find((x) => x.id === taskId);
    return t
      ? { ok: true as const, data: t }
      : { ok: false as const, status: 404, message: 'Task கிடைக்கவில்லை' };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);

  const task: Task | undefined = res.state === 'ready' ? res.data : undefined;
  const active = !!task?.agent && ACTIVE.has(task.agent.phase);

  // Live updates while the agent is working.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void reload(), 1500);
    return () => clearInterval(t);
  }, [active, reload]);

  async function act(action: UserTaskAction) {
    if (action === 'cancel' && !confirmCancel) return setConfirmCancel(true);
    if (action === 'request_changes' && !showFeedback) return setShowFeedback(true);
    setConfirmCancel(false);
    setBusy(true);
    setError(undefined);
    const r = await api.taskAction(
      projectId,
      taskId,
      action,
      action === 'request_changes' ? feedback : undefined,
    );
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setShowFeedback(false);
    setFeedback('');
    await reload();
  }

  if (res.state === 'loading') return <p className="muted">ஏற்றுகிறது…</p>;
  if (res.state === 'error') return <ErrorBox message={res.message} />;
  const t = res.data;
  const a = t.agent;
  const actions = availableUserActions(t.status);

  return (
    <>
      <a className="back" href={href({ name: 'project', projectId })}>
        ← Tasks
      </a>
      <section className="card">
        <div className="task-head">
          <h2 className="card-title">{t.title}</h2>
          <StatusBadge status={t.status} />
        </div>
        {t.description && <p className="pre muted">{t.description}</p>}
        {a && (
          <p className={`agent-phase ${active ? 'agent-active' : ''}`} aria-live="polite">
            {active && <span className="spinner" aria-hidden="true" />}
            {AGENT_PHASE_LABEL_TA[a.phase]} · முயற்சி {a.attempts} · திட்டம் {a.plans}
          </p>
        )}
        <ErrorBox message={error} />
        {showFeedback && (
          <label className="form">
            AI-க்கு உங்கள் கருத்து (எதை மாற்ற வேண்டும்?)
            <textarea
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              rows={3}
              maxLength={4000}
            />
          </label>
        )}
        {actions.length > 0 && (
          <div className="actions" style={{ marginTop: 8 }}>
            {actions.map((x) => (
              <button
                key={x}
                type="button"
                className={`button button-small ${x === 'cancel' ? 'button-danger' : x === 'request_changes' ? 'button-ghost' : ''}`}
                disabled={busy || (x === 'request_changes' && showFeedback && !feedback.trim())}
                onClick={() => void act(x)}
              >
                {x === 'cancel' && confirmCancel
                  ? 'உறுதியாக ரத்து செய்?'
                  : x === 'request_changes' && showFeedback
                    ? 'கருத்தை அனுப்பு'
                    : USER_TASK_ACTION_LABEL_TA[x]}
              </button>
            ))}
          </div>
        )}
      </section>

      {a?.plan && (
        <section className="card">
          <h3>AI திட்டம்</h3>
          <p className="pre">{a.plan.summary}</p>
          <ol>
            {a.plan.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {a.plan.files.length > 0 && (
            <p>
              <strong>Files:</strong>{' '}
              {a.plan.files.map((f) => (
                <code key={f} className="mono chip">
                  {f}
                </code>
              ))}
            </p>
          )}
          <p>
            <strong>சோதனைகள்:</strong> {a.plan.checks.length ? a.plan.checks.join(', ') : 'இல்லை'}
          </p>
        </section>
      )}

      {a?.changeSetId && a.phase === 'awaiting_diff' && (
        <a
          className="card card-link notice"
          href={href({ name: 'project', projectId, tab: 'changes', changeId: a.changeSetId })}
        >
          <strong>AI பரிந்துரைத்த மாற்றங்கள் தயார்</strong>
          <span>diff-ஐப் பார்த்து அனுமதிக்கவும் அல்லது நிராகரிக்கவும் →</span>
        </a>
      )}

      {a?.review && a.review.changeSetId === a.changeSetId && <ReviewCard review={a.review} />}

      {a?.preChecks && a.preChecks.changeSetId === a.changeSetId && (
        <section className="card" aria-label="Worktree pre-checks">
          <h3>தனி worktree முன்-சோதனைகள்</h3>
          <p className="muted">
            {a.preChecks.status === 'passed'
              ? '✅ அனுமதிக்கு முன் சோதனைகள் வெற்றி பெற்றன (உங்கள் folder இன்னும் மாற்றப்படவில்லை)'
              : a.preChecks.status === 'skipped'
                ? `தவிர்க்கப்பட்டது (${a.preChecks.reason ?? 'skipped'})`
                : '❌ சில முன்-சோதனைகள் தோல்வியடைந்தன (உங்கள் folder இன்னும் மாற்றப்படவில்லை)'}
          </p>
          {a.preChecks.results.length > 0 && (
            <ul>
              {a.preChecks.results.map((c) => (
                <li key={c.name}>
                  <strong>{c.name}</strong>: {RUN_STATUS_LABEL_TA[c.status]}
                  {c.exitCode !== null && ` (exit ${c.exitCode})`}
                  {c.status !== 'passed' && c.outputSnippet && (
                    <pre className="mono pre">{c.outputSnippet}</pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {a && a.checks.length > 0 && (
        <section className="card">
          <h3>சோதனை முடிவுகள்</h3>
          <ul>
            {a.checks.map((c) => (
              <li key={c.runId}>
                {c.name}: {RUN_STATUS_LABEL_TA[c.status]}
                {c.exitCode !== null && ` (exit ${c.exitCode})`}
              </li>
            ))}
          </ul>
          <a href={href({ name: 'project', projectId, tab: 'checks' })}>முழு output →</a>
        </section>
      )}

      {a?.git && (
        <GitCard
          projectId={projectId}
          taskId={taskId}
          git={a.git}
          status={t.status}
          disabled={active}
          onChanged={reload}
        />
      )}

      {a?.report && (
        <section className="card" aria-label="அறிக்கை">
          <ReportView text={a.report} />
        </section>
      )}

      {a && a.activity.length > 0 && (
        <details className="card" open={active}>
          <summary>
            <strong>செயல்பாட்டுப் பதிவு</strong> ({a.activity.length})
          </summary>
          <ol className="activity">
            {a.activity.slice(-60).map((x, i) => (
              <li key={i} className={`activity-${x.kind}`}>
                <small className="muted">{new Date(x.at).toLocaleTimeString('ta-IN')}</small>{' '}
                {x.text}
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

const SHORT = (sha: string) => sha.slice(0, 10);

/** The task's git branch: commits, which branch is checked out, switch and merge. */
export function GitCard({
  projectId,
  taskId,
  git,
  status,
  disabled,
  onChanged,
}: {
  projectId: string;
  taskId: string;
  git: TaskGitState;
  status: TaskStatus;
  disabled: boolean;
  onChanged: () => Promise<unknown> | void;
}) {
  const [ws, reloadWs] = useResource(`ws:${projectId}`, () => api.workspace(projectId));
  const [busy, setBusy] = useState(false);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [error, setError] = useState<{ message: string; paths?: string[] }>();
  const current =
    ws.state === 'ready' && ws.data.git?.state === 'ok' ? ws.data.git.branch : undefined;

  async function run(action: TaskGitAction) {
    if (action === 'merge' && !confirmMerge) return setConfirmMerge(true);
    setConfirmMerge(false);
    setBusy(true);
    setError(undefined);
    const r = await api.taskGit(projectId, taskId, action);
    setBusy(false);
    if (!r.ok) setError({ message: r.message, ...(r.paths && { paths: r.paths }) });
    await Promise.all([reloadWs(), onChanged()]);
  }

  const canMerge = status === 'completed' && !git.merged;
  return (
    <section className="card" aria-label="Git branch">
      <h3>Git branch</h3>
      <p>
        <code className="mono chip">{git.branch}</code> ←{' '}
        <code className="mono chip">{git.baseBranch}</code>
      </p>
      {current !== undefined && (
        <p className="muted">
          இப்போது checkout: <code className="mono">{current ?? '(detached)'}</code>
          {current !== git.branch &&
            !git.merged &&
            ' · அடுத்த AI ஓட்டம் இந்த branch-இன் files-ஐப் படிக்கும்'}
        </p>
      )}
      {git.commits.length > 0 && (
        <ul>
          {git.commits.map((c) => (
            <li key={c.sha}>
              <code className="mono">{SHORT(c.sha)}</code> {c.kind === 'revert' ? '↩ ' : ''}
              {c.message}
            </li>
          ))}
        </ul>
      )}
      {git.merged && (
        <p className="badge tone-done">
          {git.merged.into}-இல் merge செய்யப்பட்டது ({SHORT(git.merged.commit)})
        </p>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error.message}
          {error.paths && (
            <ul>
              {error.paths.map((p) => (
                <li key={p}>
                  <code className="mono">{p}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="actions">
        {current !== undefined && current !== git.branch && !git.merged && (
          <button
            type="button"
            className="button button-small button-ghost"
            disabled={busy || disabled}
            onClick={() => void run('switch_to_task')}
          >
            Task branch-க்கு மாறு
          </button>
        )}
        {current !== undefined && current !== git.baseBranch && (
          <button
            type="button"
            className="button button-small button-ghost"
            disabled={busy || disabled}
            onClick={() => void run('switch_to_base')}
          >
            {git.baseBranch}-க்குத் திரும்பு
          </button>
        )}
        {canMerge && (
          <button
            type="button"
            className="button button-small"
            disabled={busy || disabled}
            onClick={() => void run('merge')}
          >
            {confirmMerge ? 'உறுதியாக merge செய்?' : `${git.baseBranch}-இல் merge செய்`}
          </button>
        )}
      </div>
      {!canMerge && !git.merged && (
        <small className="muted">எல்லாச் சோதனைகளும் வெற்றி பெற்ற பிறகே merge செய்யலாம்.</small>
      )}
    </section>
  );
}
