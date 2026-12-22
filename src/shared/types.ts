export type Book = {
  id: string;
  title: string;
  author: string;
  cover: string | null;
  state: 'queued' | 'processing' | 'ready' | 'failed';
  error: string | null;
  length: number;
  position: number;
  chapter: string;
  phrase: string;
  synced: string | null;
  indexing: boolean;
  retrying: boolean;
};
export type Note = {
  id: string;
  bookId: string;
  body: string;
  position: number;
  chapter: string;
  created: string;
  updated: string;
  source: 'reader' | 'agent';
};
export type Match = { chapter: string; position: number; excerpt: string; exact: boolean };
export type Session = {
  signedIn: boolean;
  locked: boolean;
  password: boolean;
  voyage: boolean;
  storage: string;
  agent: boolean;
  oauth: boolean;
};
export function percent(book: { length: number }, position: number) {
  return !book.length || !position
    ? 0
    : position >= book.length
      ? 100
      : Math.max(1, Math.min(99, Math.round((100 * position) / book.length)));
}
