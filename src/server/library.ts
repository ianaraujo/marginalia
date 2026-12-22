import {
  and,
  asc,
  cosineDistance,
  desc,
  eq,
  getTableColumns,
  isNotNull,
  lt,
  lte,
  sql,
} from 'drizzle-orm';
import { db, Problem } from './db';
import { books, chunks, jobs, notes } from './schema';
import { hasVoyage, embed } from './voyage';
import { locate, closest } from './matching';
import type { Passage } from './epub';
import { percent } from '../shared/types';

const { embedding: _vector, ...noteFields } = getTableColumns(notes);
const passageFields = { start: chunks.start, body: chunks.body, chapter: chunks.chapter };
export const listBooks = () =>
  db
    .select({
      ...getTableColumns(books),
      indexing: sql<boolean>`exists(select 1 from jobs j where j."bookId"=books.id and j.kind='embed')`,
      retrying: sql<boolean>`exists(select 1 from jobs j where j."bookId"=books.id and j.error is not null)`,
    })
    .from(books)
    .orderBy(desc(books.created));
export async function bookById(id: string) {
  const [book] = await db.select().from(books).where(eq(books.id, id));
  if (!book) throw new Problem('Book not found', 404);
  if (book.state !== 'ready') throw new Problem('Book is not ready', 409);
  return book;
}
export type ReadyBook = Awaited<ReturnType<typeof bookById>>;
export const progress = (book: ReadyBook) => ({
  id: book.id,
  title: book.title,
  author: book.author,
  chapter: book.chapter,
  position: book.position,
  length: book.length,
  percent: percent(book, book.position),
  lastPhrase: book.phrase,
  synced: book.synced,
});
export const listNotes = (id: string, until?: number) =>
  db
    .select(noteFields)
    .from(notes)
    .where(and(eq(notes.bookId, id), until === undefined ? undefined : lte(notes.position, until)))
    .orderBy(desc(notes.created));

export async function saveNote(
  bookId: string,
  body: string,
  source: 'reader' | 'agent',
  noteId?: string,
  expectedPosition?: number,
) {
  return db.transaction(async (tx) => {
    const [book] = await tx.select().from(books).where(eq(books.id, bookId)).for('update');
    if (book?.state !== 'ready') throw new Problem('Book is not ready', 409);
    if (!noteId && expectedPosition !== undefined && expectedPosition !== book.position)
      throw new Problem('Progress changed. Check your current position before saving.', 409);
    const [saved] = noteId
      ? await tx
          .update(notes)
          .set({ body, updated: new Date(), embedding: null })
          .where(and(eq(notes.id, noteId), eq(notes.bookId, bookId)))
          .returning(noteFields)
      : await tx
          .insert(notes)
          .values({ bookId, body, source, position: book.position, chapter: book.chapter })
          .returning(noteFields);
    if (!saved) throw new Problem('Note not found', 404);
    if (hasVoyage) await tx.insert(jobs).values({ bookId, kind: 'embed' });
    return saved;
  });
}

async function queryVector(query: string) {
  if (hasVoyage)
    try {
      return (await embed([query], 'query'))[0];
    } catch {
      console.warn('Voyage unavailable; falling back to lexical search');
    }
}
function clip(part: Passage, until: number) {
  return { ...part, body: part.body.slice(0, until - part.start) };
}
export async function retrieve(
  book: ReadyBook,
  query: string,
  until: number,
  limit: number,
  scope: 'book' | 'notes' | 'both',
) {
  const vector = await queryVector(query);
  const keywords = sql`websearch_to_tsquery('simple',${query})`;
  const rank = (body: typeof chunks.body | typeof notes.body) =>
    sql<number>`ts_rank_cd(to_tsvector('simple',${body}),${keywords})`;
  // Per-book exact pgvector ranking avoids approximate-index filtering misses on small libraries.
  const passageRank = vector
    ? sql`coalesce(1 - (${cosineDistance(chunks.embedding, vector)}),0) + ${rank(chunks.body)}`
    : rank(chunks.body);
  const noteRank = vector
    ? sql`coalesce(1 - (${cosineDistance(notes.embedding, vector)}),0) + ${rank(notes.body)}`
    : rank(notes.body);
  // A vector for the partially read chunk contains future information. Only search
  // its visible prefix, lexically, so even result ranking cannot signal spoilers.
  const [boundary] =
    scope === 'notes' || until === book.length
      ? []
      : await db
          .select(passageFields)
          .from(chunks)
          .where(and(eq(chunks.bookId, book.id), lt(chunks.start, until)))
          .orderBy(desc(chunks.start))
          .limit(1);
  const passages =
    scope === 'notes'
      ? []
      : await db
          .select(passageFields)
          .from(chunks)
          .where(
            and(
              eq(chunks.bookId, book.id),
              lt(chunks.start, boundary?.start ?? until),
              vector
                ? sql`(${isNotNull(chunks.embedding)} or ${rank(chunks.body)}>0)`
                : sql`to_tsvector('simple',${chunks.body}) @@ ${keywords}`,
            ),
          )
          .orderBy(desc(passageRank))
          .limit(limit);
  if (boundary) {
    const prefix = clip(boundary, until);
    const [hit] = await db
      .select({ matches: sql<boolean>`to_tsvector('simple',${prefix.body}) @@ ${keywords}` })
      .from(books)
      .where(eq(books.id, book.id));
    if (hit?.matches) passages.unshift(prefix);
  }
  const entries =
    scope === 'book'
      ? []
      : await db
          .select(noteFields)
          .from(notes)
          .where(
            and(
              eq(notes.bookId, book.id),
              lte(notes.position, until),
              vector
                ? sql`(${isNotNull(notes.embedding)} or ${rank(notes.body)}>0)`
                : sql`${rank(notes.body)}>0`,
            ),
          )
          .orderBy(desc(noteRank))
          .limit(limit);
  return { passages: passages.slice(0, limit), notes: entries };
}
export async function readRange(book: ReadyBook, start: number, count: number, until: number) {
  const end = Math.min(start + count, until);
  if (end <= start) return [];
  const rows = await db
    .select(passageFields)
    .from(chunks)
    .where(
      and(eq(chunks.bookId, book.id), lt(chunks.start, end), sql`${chunks.start} + 1800 > ${start}`),
    )
    .orderBy(asc(chunks.start));
  return rows
    .map((p) => ({
      ...p,
      body: p.body.slice(Math.max(0, start - p.start), end - p.start),
      start: Math.max(start, p.start),
    }))
    .filter((p) => p.body);
}
export async function findPosition(book: ReadyBook, phrase: string, exactOnly = false) {
  if (phrase.replace(/[^\p{L}\p{N}]/gu, '').length < 3)
    throw new Problem('Enter at least three letters or numbers.');
  const parts = await db
    .select(passageFields)
    .from(chunks)
    .where(eq(chunks.bookId, book.id))
    .orderBy(asc(chunks.start));
  const matches = locate(parts, phrase);
  // Exact unique matches are definitive. Use semantic ranking for ambiguity and near misses.
  if (exactOnly || matches.length === 1) return matches;
  const vector = await queryVector(phrase);
  const ranked = vector
    ? await db
        .select(passageFields)
        .from(chunks)
        .where(and(eq(chunks.bookId, book.id), isNotNull(chunks.embedding)))
        .orderBy(cosineDistance(chunks.embedding, vector))
        .limit(12)
    : [];
  if (matches.length) {
    const rank = (end: number) => {
      const i = ranked.findIndex((p) => p.start < end && end <= p.start + p.body.length);
      return i < 0 ? 100 : i;
    };
    return matches.sort(
      (a, b) =>
        rank(a.position) - rank(b.position) ||
        Math.abs(a.position - book.position) - Math.abs(b.position - book.position),
    );
  }
  const suggestions = closest(ranked.length ? ranked : parts, phrase);
  return suggestions.length
    ? suggestions
    : ranked
        .slice(0, 3)
        .map((p) => ({
          chapter: p.chapter,
          position: p.start + p.body.length,
          excerpt: p.body.slice(-200),
          exact: false,
        }));
}
export async function sync(book: ReadyBook, phrase: string, position?: number, exactOnly = false) {
  const candidates = await findPosition(book, phrase, exactOnly);
  const chosen =
    position === undefined && candidates.length === 1
      ? candidates[0]
      : candidates.find((m) => m.position === position);
  if (!chosen)
    throw new Problem(
      candidates.length
        ? 'Multiple matches or position changed. Please use a longer, unique phrase.'
        : 'No exact match. Try a different phrase.',
    );
  const [saved] = await db
    .update(books)
    .set({
      position: chosen.position,
      chapter: chosen.chapter,
      phrase: chosen.exact ? phrase : chosen.excerpt,
      synced: new Date(),
    })
    .where(and(eq(books.id, book.id), eq(books.position, book.position)))
    .returning();
  if (!saved) throw new Problem('Progress changed. Please try again.', 409);
  return progress(saved);
}
