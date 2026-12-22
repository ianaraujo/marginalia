import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import { db } from './db';
import { books, chunks, jobs, notes } from './schema';
import { extract } from './epub';
import { get, put } from './storage';
import { serveArchive } from './archive';
import { embed, hasVoyage } from './voyage';

type Job = typeof jobs.$inferSelect;
const owns = (job: Job) => and(eq(jobs.id, job.id), eq(jobs.lease, job.lease!));
async function claim() {
  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .select()
      .from(jobs)
      .where(lte(jobs.available, sql`now()`))
      .orderBy(asc(jobs.available))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!candidate) return;
    const [job] = await tx
      .update(jobs)
      .set({
        lease: crypto.randomUUID(),
        available: sql`now() + interval '3 minutes'`,
        attempts: candidate.attempts + 1,
      })
      .where(eq(jobs.id, candidate.id))
      .returning();
    return job;
  });
}
async function unpack(job: Job) {
  const { bookId } = job;
  await db.update(books).set({ state: 'processing', error: null }).where(eq(books.id, bookId));
  const { title, author, length, parts, cover } = await extract(await get(`${bookId}.epub`));
  if (cover) await put(`${bookId}.cover`, cover);
  await db.transaction(async (tx) => {
    if (!(await tx.delete(jobs).where(owns(job)).returning()).length) return;
    for (let i = 0; i < parts.length; i += 250) {
      await tx.insert(chunks).values(parts.slice(i, i + 250).map((p) => ({ ...p, bookId })));
    }
    await tx
      .update(books)
      .set({
        title: title || undefined,
        author: author || 'Unknown author',
        length,
        cover: cover ? `/api/books/${bookId}/cover` : undefined,
        state: 'ready',
      })
      .where(eq(books.id, bookId));
    if (hasVoyage) await tx.insert(jobs).values({ bookId, kind: 'embed' });
  });
}

async function vectorize(job: Job) {
  const { bookId } = job;
  // Short batches checkpoint successful work and let a waiting upload run between batches.
  const passages = await db
    .select({ body: chunks.body, start: chunks.start })
    .from(chunks)
    .where(and(eq(chunks.bookId, bookId), isNull(chunks.embedding)))
    .limit(32);
  const entries = await db
    .select({ body: notes.body, id: notes.id })
    .from(notes)
    .where(and(eq(notes.bookId, bookId), isNull(notes.embedding)))
    .limit(4);
  const items = [...passages, ...entries];
  if (!items.length) {
    await db.delete(jobs).where(owns(job));
    return;
  }
  const vectors = await embed(
    items.map((row) => row.body),
    'document',
  );
  await db.transaction(async (tx) => {
    for (const [i, row] of items.entries()) {
      const embedding = vectors[i]!;
      if ('id' in row)
        await tx
          .update(notes)
          .set({ embedding })
          .where(and(eq(notes.id, row.id), eq(notes.body, row.body)));
      else
        await tx
          .update(chunks)
          .set({ embedding })
          .where(and(eq(chunks.bookId, bookId), eq(chunks.start, row.start)));
    }
    await tx
      .update(jobs)
      .set({ available: sql`now()`, lease: null, attempts: 0, error: null })
      .where(owns(job));
  });
}
async function run(job: Job) {
  try {
    if (job.kind === 'extract') await unpack(job);
    else if (hasVoyage) await vectorize(job);
    else await db.delete(jobs).where(owns(job));
  } catch (error) {
    console.error(
      `Job ${job.id} (${job.kind}) failed:`,
      error instanceof Error ? error.name : 'unknown error',
    );
    await db.transaction(async (tx) => {
      if (job.kind === 'extract' && job.attempts >= 3) {
        if ((await tx.delete(jobs).where(owns(job)).returning()).length) {
          await tx
            .update(books)
            .set({
              state: 'failed',
              error: 'Could not read this EPUB. Check that it contains text and is DRM-free.',
            })
            .where(eq(books.id, job.bookId));
        }
      } else {
        const seconds = Math.min(3600, 2 ** Math.min(job.attempts, 12));
        await tx
          .update(jobs)
          .set({
            lease: null,
            error: 'Retry pending',
            available: sql`now() + ${seconds} * interval '1 second'`,
          })
          .where(owns(job));
      }
    });
  }
}

// Backfill when credentials are added to an existing installation.
if (hasVoyage)
  await db.execute(sql`insert into jobs ("bookId",kind)
  select id, 'embed' from books b where state = 'ready'
  and not exists (select 1 from jobs j where j."bookId" = b.id and kind='embed')
  and (exists (select 1 from chunks c where c."bookId"=b.id and embedding is null)
    or exists (select 1 from notes n where n."bookId"=b.id and embedding is null))`);
if (process.env.ARCHIVE_SOCKET) await serveArchive(process.env.ARCHIVE_SOCKET);
console.log('Worker ready');
while (true) {
  const job = await claim();
  if (job) await run(job);
  else await Bun.sleep(900);
}
