import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowDownWideNarrow,
  Bold,
  Bookmark,
  Bot,
  Check,
  CodeXml,
  Copy,
  Eye,
  Heading,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  NotebookPen,
  Pencil,
  Plus,
  Quote,
  Route,
  Search,
  Strikethrough,
  Trash2,
  X,
} from 'lucide-react';
import { percent, type Book, type Note } from '../shared/types';
import { api, Confirm, message, Options } from './ui';

function Render({ text, search }: { text: string; search?: (term: string) => void }) {
  const formatted = text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(
            /(^|\s)(#[\p{L}\p{N}_-]+|\[\[[^\]\n]+\]\])/gu,
            (_, prefix: string, tag: string) => {
              const term = tag.startsWith('#') ? tag : tag.slice(2, -2);
              return `${prefix}[${term}](#find:${encodeURIComponent(term)})`;
            },
          ),
    )
    .join('');
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href?.startsWith('#find:') ? (
              <button className="tag" onClick={() => search?.(String(children))}>
                {children}
              </button>
            ) : (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
          img: ({ alt }) => <em>{alt}</em>,
        }}
      >
        {formatted}
      </Markdown>
    </div>
  );
}
function Pin({ book, entry }: { book: Book; entry?: Note }) {
  const { chapter, position } = entry || book;
  return (
    <span className="pin">
      <Bookmark />
      <b>{chapter}</b> <span>·</span> {percent(book, position)}%
    </span>
  );
}
const formats = [
  [Bold, 'Bold', '**', '**'],
  [Italic, 'Italic', '_', '_'],
  [Strikethrough, 'Strikethrough', '~~', '~~'],
  [Heading, 'Heading', '## ', ''],
  [List, 'Bulleted list', '- ', ''],
  [ListOrdered, 'Numbered list', '1. ', ''],
  [ListTodo, 'Task list', '- [ ] ', ''],
  [Quote, 'Quote', '> ', ''],
  [CodeXml, 'Code', '`', '`'],
  [Link, 'Link', '[', '](https://)'],
] as const;
export function draftKey(bookId: string) {
  return 'marginalia.draft.' + bookId;
}
function Editor({
  book,
  entry,
  refresh,
  cancel,
}: {
  book: Book;
  entry?: Note;
  refresh: () => Promise<void>;
  cancel?: () => void;
}) {
  const key = draftKey(book.id);
  const [text, set] = useState(() => entry?.body || localStorage.getItem(key) || '');
  const [preview, show] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }
  }, [text, preview]);
  function write(value: string) {
    set(value);
    if (!entry) {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    }
  }
  function format(i: number) {
    const el = ref.current;
    if (!el) return;
    const [, label, before, after] = formats[i]!;
    const { selectionStart: a, selectionEnd: b } = el;
    const selection = text.slice(a, b) || label;
    const lead = (!after && a && text[a - 1] !== '\n' ? '\n' : '') + before;
    const content = after ? selection : selection.replaceAll('\n', '\n' + before);
    write(text.slice(0, a) + lead + content + after + text.slice(b));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + lead.length, a + lead.length + content.length);
    });
  }
  async function save() {
    if (!text.trim() || busy || text.length > 16000) return;
    setBusy(true);
    setError('');
    try {
      await api(`books/${book.id}/notes${entry ? '/' + entry.id : ''}`, entry ? 'PUT' : 'POST', {
        body: text,
        position: book.position,
      });
      write('');
      show(false);
      cancel?.();
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function shortcuts(e: KeyboardEvent) {
    if (!e.metaKey && !e.ctrlKey) return;
    const i = ['b', 'i'].indexOf(e.key.toLowerCase());
    if (e.key === 'Enter') {
      e.preventDefault();
      void save();
    }
    if (i !== -1 || e.key === 'k') {
      e.preventDefault();
      format(i === -1 ? 9 : i);
    }
  }
  return (
    <div className="editor card" onKeyDown={shortcuts}>
      <div className="toolbar">
        <div>
          {formats.map(([Icon, label], i) => (
            <button
              key={label}
              className="icon"
              title={label}
              aria-label={label}
              disabled={preview || busy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => format(i)}
            >
              <Icon />
            </button>
          ))}
        </div>
        <button
          className="preview"
          aria-label={preview ? 'Edit' : 'Preview'}
          onClick={() => show(!preview)}
        >
          {preview ? (
            <>
              <Pencil />
              Edit
            </>
          ) : (
            <>
              <Eye />
              Preview
            </>
          )}
        </button>
      </div>
      {preview ? (
        <div className="rendered">
          <Render text={text || '*Nothing to preview yet.*'} />
        </div>
      ) : (
        <textarea
          ref={ref}
          aria-label="Markdown note"
          rows={2}
          placeholder="Write a note in Markdown…"
          value={text}
          disabled={busy}
          onChange={(e) => write(e.target.value)}
          autoFocus={!!entry}
        />
      )}
      {(error || text.length > 16000) && (
        <small className="error">{error || 'Notes can be up to 16,000 characters.'}</small>
      )}
      <footer>
        <Pin book={book} entry={entry} />
        {cancel && (
          <button className="secondary" onClick={cancel}>
            Cancel
          </button>
        )}
        <button
          className="primary"
          disabled={!text.trim() || busy || text.length > 16000}
          onClick={save}
        >
          {entry ? <Check /> : <Plus />}
          {entry ? 'Save changes' : 'Save note'}
        </button>
      </footer>
    </div>
  );
}
function dateLabel(value: string) {
  const date = new Date(value),
    today = new Date();
  if (date.toDateString() === today.toDateString())
    return 'Today, ' + date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
export function Notes({
  book,
  entries,
  refresh,
  notify,
}: {
  book: Book;
  entries: Note[];
  refresh: () => Promise<void>;
  notify: (msg: string) => void;
}) {
  const [timeline, setTimeline] = useState(false),
    [search, setSearch] = useState<string>(),
    [oldest, sort] = useState(false);
  const [editing, edit] = useState<string>(),
    [deleting, remove] = useState<Note>();
  const list = entries.filter((n) => !search || n.body.toLowerCase().includes(search.toLowerCase()));
  if (timeline) list.sort((a, b) => a.position - b.position || a.created.localeCompare(b.created));
  else if (oldest) list.reverse();
  return (
    <section className="notes">
      <nav className="tabs">
        <button className={!timeline ? 'active' : ''} onClick={() => setTimeline(false)}>
          <NotebookPen />
          Notes <span>{entries.length}</span>
        </button>
        <button className={timeline ? 'active' : ''} onClick={() => setTimeline(true)}>
          <Route />
          Timeline
        </button>
        <div className="tools">
          <button
            className="icon"
            title="Search notes"
            aria-label="Search notes"
            onClick={() => setSearch(search === undefined ? '' : undefined)}
          >
            <Search />
          </button>
          {!timeline && (
            <Options label="Sort notes" trigger={<ArrowDownWideNarrow />}>
              <button onClick={() => sort(false)}>Newest first {!oldest && <Check />}</button>
              <button onClick={() => sort(true)}>Oldest first {oldest && <Check />}</button>
            </Options>
          )}
        </div>
      </nav>
      {search !== undefined && (
        <div className="search">
          <Search />
          <input
            autoFocus
            placeholder="Search notes or #tags…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSearch(undefined);
            }}
          />
          <button className="icon" title="Close search" onClick={() => setSearch(undefined)}>
            <X />
          </button>
        </div>
      )}
      {!timeline && search === undefined && <Editor book={book} refresh={refresh} />}
      <div className={timeline ? 'timeline feed' : 'feed'}>
        {list.map((n) =>
          editing === n.id ? (
            <Editor key={n.id} book={book} entry={n} refresh={refresh} cancel={() => edit(undefined)} />
          ) : (
            <article className="card" key={n.id}>
              <header>
                <Pin book={book} entry={n} />
                {n.source === 'agent' && <Bot aria-label="Agent note" />}
                <time dateTime={n.created}>{dateLabel(n.created)}</time>
                <Options label="Note options">
                  <button onClick={() => edit(n.id)}>
                    <Pencil />
                    Edit note
                  </button>
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(n.body);
                      notify('Markdown copied');
                    }}
                  >
                    <Copy />
                    Copy Markdown
                  </button>
                  <button className="danger" onClick={() => remove(n)}>
                    <Trash2 />
                    Delete note
                  </button>
                </Options>
              </header>
              <Render text={n.body} search={setSearch} />
            </article>
          ),
        )}
      </div>
      {!list.length && (
        <p className="empty">
          {search
            ? 'No matching notes.'
            : timeline
              ? 'Save a note to see it along your reading timeline.'
              : 'Your notes will appear here, pinned to your reading progress.'}
        </p>
      )}
      {deleting && (
        <Confirm
          title="Delete note"
          close={() => remove(undefined)}
          action={async () => {
            await api(`notes/${deleting.id}`, 'DELETE');
            await refresh();
          }}
        >
          Permanently delete this note from {deleting.chapter}?
        </Confirm>
      )}
    </section>
  );
}
