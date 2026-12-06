import { useState, type FormEvent } from 'react';
import type { UserAccount } from '@thiran/shared';
import { api } from '../api';
import { href } from '../router';
import { useResource } from '../useResource';
import { ErrorBox } from './FieldError';

export function SystemPage() {
  const [s] = useResource('system', () => api.systemStatus());
  if (s.state === 'loading') return <p className="muted">ஏற்றுகிறது…</p>;
  if (s.state === 'error') return <ErrorBox message={s.message} />;
  const d = s.data;
  const ok = (good: boolean) => (
    <span className={`badge tone-${good ? 'done' : 'waiting'}`}>{good ? 'சரி' : 'கவனிக்கவும்'}</span>
  );
  return (
    <>
      <a className="back" href={href({ name: 'dashboard' })}>
        ← Projects
      </a>
      <h2>System நிலை</h2>
      <section className="card">
        <dl className="meta system-meta">
          <dt>Version</dt>
          <dd>{d.version}</dd>
          <dt>தரவு சேமிப்பு</dt>
          <dd>
            {d.store === 'postgres' ? 'PostgreSQL' : 'JSON file'} {ok(d.store === 'postgres')}
          </dd>
          <dt>AI</dt>
          <dd>
            {d.aiProvider === 'mock'
              ? 'Mock (சோதனை)'
              : d.aiProvider === 'openai'
                ? 'OpenAI-compatible API'
                : d.aiProvider === 'gemini'
                  ? 'Google Gemini API'
                  : 'Claude API'}{' '}
            {ok(d.aiConfigured && d.aiProvider !== 'mock')}
          </dd>
          <dt>Workspace roots</dt>
          <dd>
            {d.workspaceRoots} {ok(d.workspaceRoots > 0)}
          </dd>
          <dt>கடைசி backup</dt>
          <dd>
            {d.lastBackupAt
              ? new Date(d.lastBackupAt).toLocaleString('ta-IN', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })
              : 'இல்லை'}{' '}
            {ok(!d.backupStale)}
          </dd>
        </dl>
      </section>
      {d.backupStale && (
        <section className="card notice" role="status">
          <strong>Backup தேவை</strong>
          <p>
            கடந்த 7 நாட்களில் backup இல்லை. Server கணினியில் <code>pnpm backup</code> ஓட்டி, உருவான file-ஐ
            வேறு disk அல்லது cloud-க்கு நகலெடுக்கவும்.
          </p>
        </section>
      )}
      <UsersCard />
      <a className="card card-link" href={href({ name: 'audit' })}>
        <strong>செயல்பாட்டுப் பதிவு →</strong>
        <span className="muted">யார், எப்போது, என்ன செய்தார்கள்</span>
      </a>
    </>
  );
}

function UsersCard() {
  const [res, reload] = useResource('users', () => api.listUsers());
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (res.state !== 'ready' || !Array.isArray(res.data)) return null;
  const users = res.data;

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const r = await api.createUser({ username, password });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setUsername('');
    setPassword('');
    await reload();
  }

  async function toggleDisabled(u: UserAccount) {
    setBusy(true);
    setError(undefined);
    const r = await api.updateUser(u.id, { disabled: !u.disabled });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    await reload();
  }

  return (
    <section className="card form" aria-label="பயனர் கணக்குகள்">
      <h3>பயனர் கணக்குகள் (Multi-user)</h3>
      <p className="muted">
        புதிய பயனர்களுக்கு இயல்பாக எந்த project அணுகலும் இருக்காது. ஒவ்வொரு project-இன் Settings-இல் பகிரவும்.
      </p>
      <ErrorBox message={error} />
      {users.length > 0 && (
        <ul className="list">
          {users.map((u) => (
            <li key={u.id} className="row-between">
              <span>
                <strong>{u.username}</strong>{' '}
                {u.disabled && <span className="badge tone-failed">முடக்கப்பட்டது</span>}
              </span>
              <button
                type="button"
                className="button button-small button-ghost"
                disabled={busy}
                onClick={() => void toggleDisabled(u)}
              >
                {u.disabled ? 'இயக்கு' : 'முடக்கு'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="form" onSubmit={onCreate}>
        <label>
          புதிய பயனர் பெயர்
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="alice"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            required
          />
        </label>
        <label>
          கடவுச்சொல் (குறைந்தது 12 எழுத்துகள்)
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={12}
            required
          />
        </label>
        <button
          type="submit"
          className="button button-small"
          disabled={busy || !username || !password}
        >
          பயனர் உருவாக்கு
        </button>
      </form>
    </section>
  );
}
