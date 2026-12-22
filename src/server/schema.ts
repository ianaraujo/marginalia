import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const id = () => uuid().primaryKey().defaultRandom();
const time = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const bookId = () =>
  uuid()
    .notNull()
    .references(() => books.id, { onDelete: 'cascade' });
const embedding = () => vector({ dimensions: 1024 });

export const books = pgTable('books', {
  id: id(),
  title: text().notNull(),
  author: text().notNull().default(''),
  cover: text(),
  state: text({ enum: ['queued', 'processing', 'ready', 'failed'] })
    .notNull()
    .default('queued'),
  created: time(),
  error: text(),
  length: integer().notNull().default(0),
  position: integer().notNull().default(0),
  chapter: text().notNull().default('Not started'),
  phrase: text().notNull().default(''),
  synced: timestamp({ withTimezone: true }),
});
export const chunks = pgTable(
  'chunks',
  {
    bookId: bookId(),
    start: integer().notNull(),
    chapter: text().notNull(),
    body: text().notNull(),
    embedding: embedding(),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.start] }),
    index('passage_fts').using('gin', sql`to_tsvector('simple', ${t.body})`),
  ],
);
export const notes = pgTable(
  'notes',
  {
    id: id(),
    bookId: bookId(),
    body: text().notNull(),
    position: integer().notNull(),
    chapter: text().notNull(),
    source: text({ enum: ['reader', 'agent'] })
      .notNull()
      .default('reader'),
    created: time(),
    updated: time(),
    embedding: embedding(),
  },
  (t) => [index('timeline').on(t.bookId, t.position)],
);
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    bookId: bookId(),
    kind: text({ enum: ['extract', 'embed'] }).notNull(),
    attempts: integer().notNull().default(0),
    available: time(),
    lease: uuid(),
    error: text(),
  },
  (t) => [index('queue').on(t.available)],
);
// Public metadata clients use their verified HTTPS URL as client ID; only
// dynamically registered clients need a stored registration.
export const oauthClients = pgTable('oauth_clients', {
  id: id(),
  redirects: text().array().notNull(),
  method: text({ enum: ['none', 'client_secret_basic', 'client_secret_post'] }).notNull(),
  secretHash: text(),
  created: time(),
});
export const grants = pgTable(
  'oauth_grants',
  {
    id: id(),
    clientId: text().notNull(),
    resource: text().notNull(),
    scope: text().notNull(),
    redirect: text().notNull(),
    challenge: text().notNull(),
    codeHash: text().notNull().unique(),
    created: time(),
    expires: timestamp({ withTimezone: true }).notNull(),
    accessHash: text().unique(),
    accessExpires: timestamp({ withTimezone: true }),
  },
  (t) => [index('grant_expiry').on(t.expires)],
);
export const refreshTokens = pgTable(
  'oauth_refresh_tokens',
  {
    hash: text().primaryKey(),
    grantId: uuid()
      .notNull()
      .references(() => grants.id, { onDelete: 'cascade' }),
    used: boolean().notNull().default(false),
  },
  (t) => [index('refresh_grant').on(t.grantId)],
);

export const tokens = pgTable('tokens', {
  hash: text().primaryKey(),
  kind: text({ enum: ['session', 'agent'] }).notNull(),
  created: time(),
  expires: timestamp({ withTimezone: true }),
});
