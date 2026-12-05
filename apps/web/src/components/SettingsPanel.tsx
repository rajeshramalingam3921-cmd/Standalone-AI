import { useState, type FormEvent } from 'react';
import { COMMAND_NAMES, type CommandName, type GitInfo, type Project } from '@thiran/shared';
import { api } from '../api';
import { href } from '../router';
import { useResource } from '../useResource';
import { ErrorBox, fieldError } from './FieldError';
import { WorkspaceNotice } from './WorkspaceNotice';

/** "pnpm test --run" → ["pnpm","test","--run"]. Arguments containing spaces are not supported here. */
export function splitArgs(s: string): string[] {
  return s.trim().split(/\s+/).filter(Boolean);
}

export function SettingsPanel({ project, onSaved }: { project: Project; onSaved: () => void }) {
  const [ws, reloadWs] = useResource(`ws:${project.id}`, () => api.workspace(project.id));
  const [path, setPath] = useState(project.workspacePath);
  const [cmds, setCmds] = useState<Record<CommandName, string>>(() => ({
    build: project.commands.build?.join(' ') ?? '',
    test: project.commands.test?.join(' ') ?? '',
    lint: project.commands.lint?.join(' ') ?? '',
  }));
  const [gitBranches, setGitBranches] = useState(project.gitBranches);
  const [worktreeChecks, setWorktreeChecks] = useState(project.worktreeChecks);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    issues?: { path: string; message: string }[];
  }>();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setFailure(undefined);
    const commands = Object.fromEntries(
      COMMAND_NAMES.filter((n) => cmds[n].trim()).map((n) => [n, splitArgs(cmds[n])]),
    );
    const r = await api.updateProject(project.id, {
      workspacePath: path.trim(),
      commands,
      gitBranches,
      worktreeChecks,
    });
    setSaving(false);
    if (!r.ok) return setFailure(r);
    setSaved(true);
    onSaved();
    await reloadWs();
  }

  return (
    <form className="card form" onSubmit={onSubmit} aria-label="Project settings">
      <h3>Project folder</h3>
      {ws.state === 'ready' && ws.data.state === 'ok' && (
        <p className="badge tone-done">Folder அணுகக்கூடியது ✓</p>
      )}
      {ws.state === 'ready' && <WorkspaceNotice projectId={project.id} state={ws.data.state} />}
      <ErrorBox message={failure?.message} />
      <label>
        Folder பாதை (server கணினியில்)
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="C:\code\restaurant-pos"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <small className="muted">
          WORKSPACE_ROOTS-க்குள் இருக்க வேண்டும். .env, keys, .git, node_modules போன்றவை ஒருபோதும்
          படிக்கப்படாது.
        </small>
      </label>

      <h3>அனுமதிக்கப்பட்ட commands</h3>
      <p className="muted">
        இவை மட்டுமே project folder-இல் ஓட முடியும். Shell இல்லை (|, &amp;&amp;, &gt; வேலை செய்யாது). AI
        இவற்றை மாற்ற முடியாது.
      </p>
      {COMMAND_NAMES.map((n) => (
        <label key={n}>
          {n}
          <input
            value={cmds[n]}
            onChange={(e) => setCmds((c) => ({ ...c, [n]: e.target.value }))}
            placeholder={n === 'build' ? 'pnpm build' : n === 'test' ? 'pnpm test' : 'pnpm lint'}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <ErrorBox message={fieldError(failure?.issues, `commands.${n}`)} />
        </label>
      ))}
      <h3>Git</h3>
      <GitStatusLine git={ws.state === 'ready' ? ws.data.git : null} />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={gitBranches}
          // Turning it on needs a usable repository; turning it off is always allowed.
          disabled={!gitBranches && !(ws.state === 'ready' && ws.data.git?.state === 'ok')}
          onChange={(e) => setGitBranches(e.target.checked)}
        />
        ஒவ்வொரு AI task-க்கும் தனி git branch
      </label>
      <small className="muted">
        இயக்கினால்: AI மாற்றங்கள் <code className="mono">thiran/task-…</code> branch-இல் commit ஆகும்; உங்கள்
        மாற்றங்கள் இப்போதுள்ள branch-இல் commit ஆகும். சோதனைகள் வெற்றி பெற்ற பிறகு மட்டுமே task பக்கத்தில் merge
        செய்யலாம். Commit செய்யப்படாத மாற்றங்கள் இருந்தால் எழுதாது. எதுவும் push செய்யப்படாது.
      </small>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={worktreeChecks}
          disabled={!worktreeChecks && !(ws.state === 'ready' && ws.data.git?.state === 'ok')}
          onChange={(e) => setWorktreeChecks(e.target.checked)}
        />
        அனுமதிக்கு முன் தனி git worktree-இல் சோதனைகளை ஓட்டு
      </label>
      <small className="muted">
        இயக்கினால்: AI மாற்றங்களை உங்கள் folder-இல் எழுதுவதற்கு முன்பே தற்காலிக git worktree-இல் அமைக்கப்பட்ட
        சோதனை commands ஓட்டி முடிவுகளைக் காட்டும். Worktree தானாக அழிக்கப்படும்.
      </small>
      <a href={href({ name: 'audit', projectId: project.id })}>இந்த project-இன் செயல்பாட்டுப் பதிவு →</a>
      <button type="submit" className="button" disabled={saving}>
        {saving ? 'சேமிக்கிறது…' : 'சேமி'}
      </button>
      {saved && <p className="badge tone-done">சேமிக்கப்பட்டது</p>}
    </form>
  );
}

function GitStatusLine({ git }: { git: GitInfo | null }) {
  if (!git) return null;
  if (git.state === 'ok') {
    return (
      <p className="muted">
        Branch: <code className="mono">{git.branch ?? '(detached)'}</code> ·{' '}
        {git.clean ? 'சுத்தமாக உள்ளது' : 'commit செய்யப்படாத மாற்றங்கள் உள்ளன'}
      </p>
    );
  }
  const text = {
    none: 'இந்த folder ஒரு git repository அல்ல',
    not_root: 'இந்த folder git repository-இன் மேல் folder அல்ல',
    unavailable: 'Server கணினியில் git இல்லை',
  }[git.state];
  return <p className="muted">{text}</p>;
}
