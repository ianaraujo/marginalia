// Destructive: use a dedicated test stack. Never rotate a real agent token.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Book, Match, Note } from '../src/shared/types';

const base = 'http://127.0.0.1:3301';
let cookie = '';
async function request<T>(path: string, method = 'GET', data?: unknown, status = 200): Promise<T> {
  const form = data instanceof FormData;
  const response = await fetch(base + '/api/' + path, {
    method,
    headers: { cookie, ...(!form && data ? { 'Content-Type': 'application/json' } : {}) },
    body: form ? data : JSON.stringify(data),
  });
  const value = await response.text();
  assert.equal(response.status, status, `${path} ${response.status}`);
  cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return JSON.parse(value);
}
await request('books', 'GET', undefined, 401);
await request('login', 'POST', { password: 'wrong' }, 401);
await request('login', 'POST', { password: 'integration-only' });
const session = await request<{ agent: boolean; voyage: boolean }>('session');
assert.equal(session.agent, false, 'Refusing to replace an existing token');
assert.equal(
  (await fetch(base + '/api/books', { headers: { cookie, origin: 'https://untrusted.example' } }))
    .status,
  403,
);
assert.equal((await fetch(base + '/mcp', { method: 'POST', headers: { cookie } })).status, 401);
// Minimal SQL rows confined to the disposable test DB, not an EPUB upload.
const id = crypto.randomUUID();
const seed = Bun.spawnSync(
  [
    'docker',
    'exec',
    '-i',
    'marginalia-test-db-1',
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'reader',
    '-d',
    'marginalia',
  ],
  {
    stdin: Buffer.from(`
BEGIN;
INSERT INTO books(id,title,state,length) VALUES ('${id}','test','ready',58);
INSERT INTO chunks ("bookId",start,chapter,body) VALUES
('${id}',0,'A','within alpha. '),('${id}',14,'B','within beta. '),('${id}',27,'C','gamma delta. trailing content. ');
INSERT INTO jobs ("bookId",kind) VALUES ('${id}','embed');
COMMIT;`),
  },
);
assert.equal(seed.exitCode, 0, 'Disposable test database required');
const path = 'books/' + id;
try {
  let book: Book | undefined;
  for (let n = 0; n < 30; n++) {
    book = (await request<Book[]>('books')).find((b) => b.id === id);
    if (book?.state === 'ready') break;
    await Bun.sleep(500);
  }
  assert.equal(book?.state, 'ready');
  assert.equal(book.title, 'test');
  assert.equal(book.position, 0);
  const phrase = 'within beta';
  const found = await request<Match[]>(path + '/matches', 'POST', { phrase });
  assert.equal(found.length, 1);
  assert.equal(found[0]?.chapter, 'B');
  const progress = await request<Book>(path + '/sync', 'POST', { phrase, position: found[0]?.position });
  assert.equal(progress.position, found[0]?.position);
  const note = await request<Note>(path + '/notes', 'POST', {
    position: progress.position,
    body: '**within** #viewpoint',
  });
  assert.equal(note.position, progress.position);
  const { token } = await request<{ token: string }>('agent', 'POST');
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  assert.match(client.getInstructions() || '', /NO-SPOILERS/);
  assert.equal((await client.listTools()).tools.length, 7);
  async function call(name: string, params: Record<string, unknown> = {}, fail = false) {
    const res = await client.callTool({ name, arguments: { bookId: id, ...params } });
    const contents = res.content as { text: string }[];
    assert.equal(!!res.isError, fail, `${name}: ${contents[0]?.text.slice(0, 100)}`);
    return JSON.parse(contents[0]!.text);
  }
  assert.equal((await call('list_books')).find((b: Book) => b.id === id).position, note.position);
  assert.equal((await call('get_progress')).position, progress.position);
  const read = await call('read_book', { start: progress.position - phrase.length, count: 200 });
  assert.equal(read.passages.at(-1).body, phrase);
  assert.equal((await call('read_book', { start: progress.position })).passages.length, 0);
  assert.ok((await call('read_book', { start: progress.position, fullBook: true })).passages.length > 0);
  if (session.voyage) {
    for (let n = 0; n < 40; n++) {
      const current = (await request<Book[]>('books')).find((b) => b.id === id)!;
      if (!current.indexing) break;
      assert.equal(current.retrying, false, 'Worker failed to index');
      await Bun.sleep(500);
    }
    const semantic = await call('search', { query: 'withinxyz' });
    assert.equal(semantic.notes[0]?.id, note.id);
    assert.ok(semantic.passages.length > 0);
    const near = await request<Match[]>(path + '/matches', 'POST', { phrase: 'withinxyz' });
    assert.equal(near[0]?.exact, false);
    console.log('Vector-only note, passage and fuzzy sync retrieval passed.');
  }
  const results = await call('search', { query: 'within' });
  assert.equal(results.notes[0].id, note.id);
  assert.ok(results.passages.length > 0);
  for (const p of results.passages) assert.ok(p.start + p.body.length <= progress.position);
  await call('sync_progress', { phrase: 'within' }, true);
  const later = await call('sync_progress', { phrase: 'gamma delta' });
  assert.equal(later.chapter, 'C');
  await call('write_note', { markdown: 'stale', position: progress.position }, true);
  const agent = await call('write_note', { markdown: '## Agent note', position: later.position });
  assert.equal(agent.source, 'agent');
  assert.equal(agent.position, later.position);
  assert.equal((await call('read_notes')).total, 2);
  const edit = await request<Note>(path + '/notes/' + note.id, 'PUT', {
    body: 'Revised',
    position: later.position,
  });
  assert.equal(edit.position, progress.position);
  await call('sync_progress', { phrase });
  assert.equal((await call('read_notes')).total, 1);
  await request('notes/' + note.id, 'DELETE');
  assert.equal((await call('read_notes')).total, 0);
  await client.close();
  await request('agent', 'DELETE');
  assert.equal(
    (await fetch(base + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } }))
      .status,
    401,
  );
  console.log(
    'REST, worker, login, MCP SDK, spoiler cutoff, timeline anchors and token revocation passed.',
  );
} finally {
  await request('agent', 'DELETE');
  await request(path, 'DELETE');
  const stale = cookie;
  await request('logout', 'POST');
  cookie = stale;
  await request('books', 'GET', undefined, 401);
}
