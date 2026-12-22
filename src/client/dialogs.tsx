import { useRef, useState } from 'react';
import { ArrowRight, BookOpen, Check, FileUp, KeyRound, LogOut, Search, Upload } from 'lucide-react';
import { percent, type Book, type Match, type Session } from '../shared/types';
import { api, CopyText, Logo, message, Modal } from './ui';
import { Connections } from './oauth';

type Close = { close: () => void };
export function SignIn({ refresh }: { refresh: () => Promise<void> }) {
  const [error, setError] = useState('');
  return (
    <main className="signin">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const password = new FormData(e.currentTarget).get('password');
          try {
            await api('login', 'POST', { password });
            await refresh();
          } catch (e) {
            setError(message(e));
          }
        }}
      >
        <Logo />
        <p>
          {location.pathname === '/oauth/authorize'
            ? 'Sign in to review ChatGPT’s request for library access.'
            : 'Sign in to your personal library.'}
        </p>
        <input
          type="password"
          placeholder="Library password"
          autoComplete="current-password"
          name="password"
          required
        />
        {error && <p className="error">{error}</p>}
        <button className="primary">
          Sign in <ArrowRight />
        </button>
      </form>
    </main>
  );
}
export function UploadBook({ added, close }: Close & { added: (id: string) => Promise<void> }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [drag, setDrag] = useState(false);
  async function upload(file?: File) {
    if (!file || busy) return;
    if (!file.name.toLowerCase().endsWith('.epub') || file.size > 50 * 1024 * 1024) {
      setError('Choose an EPUB up to 50 MB.');
      return;
    }
    const form = new FormData();
    form.append('file', file);
    setBusy(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('books', 'POST', form);
      await added(id);
      close();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <Modal title="Add a book" close={close}>
      <p>Upload an EPUB to sync your physical copy and start taking notes.</p>
      <input
        ref={ref}
        hidden
        type="file"
        accept=".epub,application/epub+zip"
        onChange={(e) => upload(e.target.files?.[0])}
      />
      <button
        className={`drop ${drag ? 'drag' : ''}`}
        disabled={busy}
        onClick={() => ref.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          upload(e.dataTransfer.files[0]);
        }}
      >
        {busy ? (
          <>
            <FileUp />
            Uploading…
          </>
        ) : (
          <>
            <Upload />
            Choose a file or drop it here<small>DRM-free EPUB · Up to 50 MB</small>
          </>
        )}
      </button>
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}
export function Sync({ book, done, close }: Close & { book: Book; done: () => Promise<void> }) {
  const [phrase, setPhrase] = useState(''),
    [matches, setMatches] = useState<Match[]>(),
    [error, setError] = useState('');
  const [busy, setBusy] = useState(false),
    [selected, select] = useState<Match>();
  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (!matches) {
        const data = await api<Match[]>(`books/${book.id}/matches`, 'POST', { phrase });
        if (data.length === 1) select(data[0]);
        setMatches(data);
      } else if (selected) {
        await api(`books/${book.id}/sync`, 'POST', { phrase, position: selected.position });
        await done();
        close();
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Sync progress" close={close}>
      <p>
        Type the last few words you read in <strong>{book.title}</strong>. We’ll locate your place in the
        EPUB.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          data-focus
          value={phrase}
          placeholder="Enter a phrase from the book…"
          minLength={3}
          maxLength={400}
          disabled={busy}
          onChange={(e) => {
            setPhrase(e.target.value);
            setMatches(undefined);
            select(undefined);
            setError('');
          }}
        />
        {!matches && book.phrase && <small className="last">Last synced: “{book.phrase}”</small>}
        {matches &&
          (matches.length ? (
            <>
              <p>
                {matches[0]?.exact
                  ? matches.length > 1
                    ? 'Choose the right occurrence.'
                    : 'Exact match found'
                  : 'No exact match. Check these approximate stopping points carefully, or try another phrase.'}
              </p>
              <div className="matches">
                {matches.map((m) => (
                  <button
                    type="button"
                    key={m.position}
                    className={selected === m ? 'chosen' : ''}
                    onClick={() => select(m)}
                  >
                    <b>
                      {m.chapter} · {percent(book, m.position)}% {selected === m && <Check />}
                    </b>
                    …{m.excerpt}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p>No matches. Try a different phrase or check the spelling.</p>
          ))}
        {selected && selected.position < book.position && (
          <p>
            This will move progress back from {percent(book, book.position)}%. Existing notes will stay
            in place.
          </p>
        )}
        {error && <p className="error">{error}</p>}
        <footer>
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy || phrase.trim().length < 3 || (!!matches && !selected)}
          >
            {matches ? (
              <>
                <Check />
                Confirm sync
              </>
            ) : (
              <>
                <Search />
                Find my place
              </>
            )}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
export function Agent({
  session,
  refresh,
  close,
}: Close & { session: Session; refresh: () => Promise<void> }) {
  const [token, setToken] = useState(''),
    [error, setError] = useState('');
  async function change(enable: boolean) {
    if (
      session.agent &&
      !confirm(
        'The current manual token will stop working. OAuth connections will not change. Continue?',
      )
    )
      return;
    try {
      const data = await api<{ token: string }>('agent', enable ? 'POST' : 'DELETE');
      setToken(data.token || '');
      await refresh();
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <Modal title="Agent access" close={close}>
      <p>
        {session.oauth ? (
          <>
            In ChatGPT, add a custom MCP server with the URL below. Choose <strong>OAuth</strong> and
            automatic registration. No manual token is needed.
          </>
        ) : (
          <>
            Connect a trusted MCP client using Streamable HTTP. Agents can read entire books, search and
            add notes, and sync progress.
          </>
        )}
      </p>
      <div className="hint">
        <BookOpen />
        Agents receive strict spoiler-free instructions. Reads stop at your place by default, but
        full-book access is available.
      </div>
      <h4>Server URL</h4>
      <CopyText text={location.origin + '/mcp'} />
      {session.oauth && <Connections />}
      <details className="manual-token" open={!session.oauth}>
        <summary>Manual bearer token{session.agent ? ' · active' : ''}</summary>
        <small>
          For other MCP clients that accept an Authorization header. Only share with trusted clients.
        </small>
        {token && (
          <>
            <h4>Authorization header · copy now</h4>
            <CopyText text={'Bearer ' + token} />
            <small>This token won’t be shown again.</small>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <footer>
          {session.agent && (
            <button className="secondary danger" onClick={() => change(false)}>
              Revoke
            </button>
          )}
          <button className="primary" onClick={() => change(true)}>
            <KeyRound />
            {session.agent ? 'Replace token' : 'Create token'}
          </button>
        </footer>
      </details>
    </Modal>
  );
}
export function Settings({ session, close }: Close & { session: Session }) {
  return (
    <Modal title="Settings" close={close}>
      <p>Library configuration is managed on your server.</p>
      <dl>
        {[
          ['File storage', session.storage === 'local' ? 'Local storage' : 'Cloudflare R2'],
          ['Search', session.voyage ? 'Voyage 4 Large' : 'Keyword · offline'],
          ['Authentication', session.password ? 'Password' : 'Local access'],
          ['Manual MCP token', session.agent ? 'Active' : 'Not configured'],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {session.password && (
        <footer>
          <button
            className="secondary"
            onClick={async () => {
              await api('logout', 'POST');
              location.reload();
            }}
          >
            <LogOut />
            Sign out
          </button>
        </footer>
      )}
    </Modal>
  );
}
