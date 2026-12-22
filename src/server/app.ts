import { Elysia } from 'elysia';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, init, Problem } from './db';
import { books, jobs, notes } from './schema';
import { get, put, remove } from './storage';
import {
  agentActive,
  allowed,
  isAgent,
  locked,
  login,
  logout,
  password,
  rotate,
  signedIn,
} from './auth';
import { bookById, findPosition, listBooks, listNotes, saveNote, sync } from './library';
import { mcp } from './mcp';
import { OAuthError } from './oauth-clients';
import {
  challenge,
  connections,
  consent,
  disconnect,
  oauthEnabled,
  oauthEndpoint,
  oauthPaths,
  validAccess,
} from './oauth';
import { hasVoyage } from './voyage';
import { imageType } from './epub';

await init();
const uuid = z.uuid();
const phrase = z.string().trim().min(3).max(400);
const note = z.object({ body: z.string().trim().min(1).max(16000), position: z.int().min(0) });
const limit = 50 * 1024 * 1024;
const app = new Elysia({ serve: { maxRequestBodySize: limit + 1024 * 1024, idleTimeout: 90 } })
  .onError(({ error, code, set }) => {
    if (error instanceof OAuthError) {
      set.status = error.status;
      set.headers['cache-control'] = 'no-store';
      if (error.status === 401) set.headers['www-authenticate'] = 'Basic realm="Marginalia"';
      return { error: error.error };
    }
    if (error instanceof Problem) {
      set.status = error.status;
      return { error: error.message };
    }
    if (error instanceof z.ZodError || code === 'PARSE') {
      set.status = 400;
      return { error: 'Invalid request' };
    }
    if (code === 'NOT_FOUND') {
      set.status = 404;
      return { error: 'Not found' };
    }
    console.error(code, error instanceof Error ? error.name : 'Error');
    set.status = 500;
    return { error: 'Server error. Please try again.' };
  })
  .onRequest(async ({ request, set }) => {
    const path = new URL(request.url).pathname;
    set.headers['x-content-type-options'] = 'nosniff';
    set.headers['referrer-policy'] = 'no-referrer';
    set.headers['content-security-policy'] =
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
    if (path === '/health') return;
    if (!allowed(request, oauthPaths.has(path) || path === '/mcp'))
      return new Response('Forbidden', { status: 403 });
    const isStatic = path === '/' || /^\/(assets|art)\/[\w.-]+$/.test(path);
    if (!isStatic) set.headers['cache-control'] = 'private, no-store';
    if (oauthPaths.has(path)) return oauthEndpoint(request, path);
    if (path.startsWith('/mcp')) {
      if (!(await isAgent(request)) && !(await validAccess(request)))
        return new Response('Unauthorized', {
          status: 401,
          headers: { 'WWW-Authenticate': challenge(request) },
        });
    } else if (
      !isStatic &&
      path !== '/api/session' &&
      path !== '/api/login' &&
      !(await signedIn(request))
    ) {
      return Response.json({ error: 'Sign in required' }, { status: 401 });
    }
  })
  .get('/health', () => ({ ok: true }))
  .get('/api/session', async ({ request }) => {
    const active = await signedIn(request);
    return {
      signedIn: active,
      locked,
      password: !!password,
      ...(active && {
        voyage: hasVoyage,
        storage: process.env.STORAGE || 'local',
        agent: await agentActive(),
        oauth: oauthEnabled,
      }),
    };
  })
  .post('/api/login', async ({ body, set }) => {
    set.headers['set-cookie'] = await login(
      z.object({ password: z.string().max(1024) }).parse(body).password,
    );
    return { ok: true };
  })
  .post('/api/logout', async ({ request, set }) => {
    set.headers['set-cookie'] = await logout(request);
    return { ok: true };
  })
  .post('/api/oauth/consent', ({ request, body }) => consent(request, body))
  .get('/api/oauth/connections', connections)
  .delete('/api/oauth/connections/:id', ({ params }) => disconnect(uuid.parse(params.id)))
  .post('/api/agent', () => rotate(true))
  .delete('/api/agent', () => rotate(false))
  .get('/api/books', listBooks)
  .post(
    '/api/books',
    async ({ request }) => {
      const file = (await request.formData()).get('file');
      if (!(file instanceof File) || !/\.epub$/i.test(file.name) || file.size > limit || !file.size)
        throw new Problem('Choose an EPUB up to 50 MB.');
      const bytes = await file.bytes();
      if (bytes[0] !== 80 || bytes[1] !== 75)
        throw new Problem('This file is not a valid EPUB archive.');
      const id = crypto.randomUUID();
      await put(`${id}.epub`, bytes);
      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(books)
            .values({ id, title: file.name.slice(0, -5).slice(0, 300) || 'Untitled' });
          await tx.insert(jobs).values({ bookId: id, kind: 'extract' });
        });
      } catch (e) {
        await remove(`${id}.epub`);
        throw e;
      }
      return { id };
    },
    { parse: 'none' },
  )
  .get('/api/books/:id/cover', async ({ params }) => {
    const book = await bookById(uuid.parse(params.id));
    if (!book.cover?.startsWith('/api/')) throw new Problem('No cover', 404);
    const image = await get(`${book.id}.cover`);
    return new Response(image, {
      headers: { 'content-type': imageType(new Uint8Array(image)) || 'application/octet-stream' },
    });
  })
  .delete('/api/books/:id', async ({ params }) => {
    const id = uuid.parse(params.id);
    await db.delete(books).where(eq(books.id, id));
    await Promise.all([remove(`${id}.epub`), remove(`${id}.cover`)]);
    return { ok: true };
  })
  .post('/api/books/:id/matches', async ({ params, body }) =>
    findPosition(await bookById(uuid.parse(params.id)), z.object({ phrase }).parse(body).phrase),
  )
  .post('/api/books/:id/sync', async ({ params, body }) => {
    const input = z.object({ phrase, position: z.int().positive() }).parse(body);
    return sync(await bookById(uuid.parse(params.id)), input.phrase, input.position);
  })
  .get('/api/books/:id/notes', ({ params }) => listNotes(uuid.parse(params.id)))
  .post('/api/books/:id/notes', ({ params, body }) => {
    const input = note.parse(body);
    return saveNote(uuid.parse(params.id), input.body, 'reader', undefined, input.position);
  })
  .put('/api/books/:id/notes/:noteId', ({ params, body }) =>
    saveNote(uuid.parse(params.id), note.parse(body).body, 'reader', uuid.parse(params.noteId)),
  )
  .delete('/api/notes/:id', async ({ params }) => {
    await db.delete(notes).where(eq(notes.id, uuid.parse(params.id)));
    return { ok: true };
  })
  .post('/mcp', ({ request }) => mcp(request), { parse: 'none' })
  .all('/mcp', () => new Response(null, { status: 405, headers: { Allow: 'POST' } }))
  .get('/*', async ({ path }) => {
    if (path.startsWith('/api/')) throw new Problem('Not found', 404);
    if (/^\/(assets|art)\/[\w.-]+$/.test(path)) return new Response(Bun.file(`dist${path}`));
    return new Response(Bun.file('dist/index.html'));
  })
  .listen({ port: Number(process.env.PORT || 3000), hostname: process.env.HOST || '127.0.0.1' });
console.log(`Marginalia on port ${app.server?.port}`);
