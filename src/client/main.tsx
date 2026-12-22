import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BookOpen,
  BookPlus,
  Check,
  Download,
  LoaderCircle,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { percent, type Book, type Note, type Session } from '../shared/types';
import { api, Confirm, Cover, Logo, message, Options } from './ui';
import { Agent, Settings, SignIn, Sync, UploadBook } from './dialogs';
import { draftKey, Notes } from './notes';
import { Consent } from './oauth';
import './style.css';
import './layout.css';

type Panel = 'add' | 'sync' | 'agent' | 'settings' | 'delete';
function exportNotes(book: Book, entries: Note[]) {
  const content = [
    `# ${book.title}\n${book.author}`,
    ...entries.map(
      (n) => `---\n\n**${n.chapter} · ${percent(book, n.position)}%** · ${n.created}\n\n${n.body}`,
    ),
  ].join('\n\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/markdown' }));
  link.download = book.title + '.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function Library({
  session,
  sessionRefresh,
}: {
  session: Session;
  sessionRefresh: () => Promise<void>;
}) {
  const [books, setBooks] = useState<Book[]>(),
    [selected, select] = useState(localStorage.getItem('marginalia.book'));
  const [panel, setPanel] = useState<Panel>(),
    [drawer, setDrawer] = useState(false),
    [filter, setFilter] = useState<string>();
  const [notes, setNotes] = useState<Note[]>([]),
    [error, setError] = useState(''),
    [toast, notify] = useState('');
  const current = books?.find((b) => b.id === selected) || books?.[0];
  const id = current?.id,
    ready = current?.state === 'ready';
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++request.current;
    try {
      const library = await api<Book[]>('books');
      const entries =
        id && library.some((b) => b.id === id && b.state === 'ready')
          ? await api<Note[]>(`books/${id}/notes`)
          : [];
      if (request.current === version) {
        setBooks(library);
        setNotes(entries);
        setError('');
      }
    } catch (e) {
      setError(message(e));
    }
  }, [id]);
  const pending = books?.some((b) => b.state === 'processing' || b.state === 'queued');
  useEffect(() => {
    void refresh();
    const timer = setInterval(
      () => {
        if (!document.hidden) void refresh();
      },
      pending ? 1400 : 12000,
    );
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh, pending]);
  useEffect(() => {
    const timer = setTimeout(() => notify(''), 2500);
    return () => clearTimeout(timer);
  }, [toast]);
  function choose(next: string) {
    if (next !== id) setNotes([]);
    select(next);
    localStorage.setItem('marginalia.book', next);
    setDrawer(false);
    setFilter(undefined);
    window.scrollTo(0, 0);
  }
  function open(p?: Panel) {
    setDrawer(false);
    setPanel(p);
  }
  function close() {
    setPanel(undefined);
  }
  const visible = books?.filter(
    (b) => !filter || `${b.title} ${b.author}`.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <>
      <div className="mobile">
        <button className="icon" aria-label="Open library" onClick={() => setDrawer(true)}>
          <Menu />
        </button>
        <Logo />
        <button title="Add book" className="icon" onClick={() => open('add')}>
          <Plus />
        </button>
      </div>
      {drawer && (
        <button className="scrim" aria-label="Close sidebar" onClick={() => setDrawer(false)} />
      )}
      <aside className={drawer ? 'visible' : ''}>
        <Logo />
        <button className="add" onClick={() => open('add')}>
          <Plus />
          Add book
        </button>
        <div className="section-title">
          Library
          <button
            title="Search library"
            className="icon"
            onClick={() => setFilter(filter === undefined ? '' : undefined)}
          >
            {filter === undefined ? <Search /> : <X />}
          </button>
        </div>
        {filter !== undefined && (
          <input
            className="filter"
            placeholder="Title or author…"
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFilter(undefined);
            }}
          />
        )}
        <div className="shelf">
          {visible?.map((b) => (
            <button
              className={b.id === id ? 'selected' : ''}
              aria-current={b.id === id}
              key={b.id}
              onClick={() => choose(b.id)}
            >
              <Cover book={b} />
              <span>
                <strong>{b.title}</strong>
                <small>
                  {b.state === 'ready'
                    ? b.author
                    : b.state === 'failed'
                      ? 'Upload failed'
                      : 'Processing…'}
                </small>
              </span>
            </button>
          ))}
          {filter && !visible?.length && <p>No books found.</p>}
        </div>
        <div className="side-foot">
          <button onClick={() => open('agent')}>
            <Unplug />
            Agent access<span className="badge">MCP</span>
          </button>
          <button onClick={() => open('settings')}>
            <Settings2 />
            Settings
          </button>
        </div>
      </aside>
      <main className="workspace">
        <div className="page">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {books && !current && (
            <div className="welcome">
              <img src="/art/bay.webp" alt="" />
              <h1>Your library awaits</h1>
              <p>Add an EPUB to track your reading and keep notes in the margins.</p>
              <button className="primary" onClick={() => open('add')}>
                <BookPlus />
                Add your first book
              </button>
            </div>
          )}
          {current && (
            <>
              <section className="hero">
                <img className="scene" alt="" src="/art/bay.webp" />
                <Cover book={current} />
                <div className="details">
                  <div className="eyebrow">
                    <BookOpen />
                    {!ready
                      ? 'Library'
                      : !current.position
                        ? 'Not started'
                        : current.position === current.length
                          ? 'Finished'
                          : 'Currently reading'}
                  </div>
                  <h1>{current.title}</h1>
                  <div className="author">{current.author}</div>
                  {ready ? (
                    <>
                      <div className="progress">
                        <div>
                          <span>{current.chapter}</span>
                          <strong>{percent(current, current.position)}%</strong>
                        </div>
                        <div className="track">
                          <div style={{ width: percent(current, current.position) + '%' }} />
                        </div>
                      </div>
                      <button className="primary sync" onClick={() => open('sync')}>
                        <RefreshCw />
                        Sync progress
                      </button>
                    </>
                  ) : current.error ? (
                    <p className="error">{current.error}</p>
                  ) : (
                    <p className="processing">
                      <LoaderCircle />
                      Extracting book…
                    </p>
                  )}
                </div>
                <Options label="Book options">
                  {ready && (
                    <button disabled={!notes.length} onClick={() => exportNotes(current, notes)}>
                      <Download />
                      Export Markdown
                    </button>
                  )}
                  <button className="danger" onClick={() => open('delete')}>
                    <Trash2 />
                    Delete book
                  </button>
                </Options>
              </section>
              {current.indexing && (
                <p className="status">
                  {current.retrying
                    ? 'Embedding delayed. The worker will retry automatically.'
                    : 'Indexing for semantic search…'}
                </p>
              )}
              {ready && (
                <Notes
                  key={id}
                  book={current}
                  entries={notes.filter((n) => n.bookId === id)}
                  refresh={refresh}
                  notify={notify}
                />
              )}
            </>
          )}
        </div>
      </main>
      {panel === 'add' && (
        <UploadBook
          close={close}
          added={async (id) => {
            await refresh();
            choose(id);
          }}
        />
      )}
      {panel === 'settings' && <Settings session={session} close={close} />}
      {panel === 'agent' && <Agent session={session} refresh={sessionRefresh} close={close} />}
      {panel === 'sync' && current && (
        <Sync
          book={current}
          close={close}
          done={async () => {
            await refresh();
            notify('Reading progress synced');
          }}
        />
      )}
      {panel === 'delete' && current && (
        <Confirm
          title="Delete book"
          close={close}
          action={async () => {
            await api(`books/${id}`, 'DELETE');
            localStorage.removeItem(draftKey(current.id));
            await refresh();
          }}
        >
          Delete <strong>{current.title}</strong>, its progress, and all attached notes? This cannot be
          undone.
        </Confirm>
      )}
      {toast && (
        <div className="toast" role="status">
          <Check />
          {toast}
        </div>
      )}
    </>
  );
}
function App() {
  const [session, setSession] = useState<Session>(),
    [error, setError] = useState('');
  async function refresh() {
    setSession(await api<Session>('session'));
  }
  useEffect(() => {
    refresh().catch((e) => setError(message(e)));
  }, []);
  if (error) return <p className="error empty">{error}</p>;
  if (!session) return null;
  if (session.locked)
    return (
      <main className="signin">
        <section>
          <Logo />
          <p>Sign-in is temporarily unavailable.</p>
        </section>
      </main>
    );
  if (session.signedIn && session.oauth && location.pathname === '/oauth/authorize') return <Consent />;
  return session.signedIn ? (
    <Library session={session} sessionRefresh={refresh} />
  ) : (
    <SignIn refresh={refresh} />
  );
}
createRoot(document.getElementById('root')!).render(<App />);
