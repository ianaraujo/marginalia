import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { chunkText, extract } from '../src/server/epub';
import { closest, locate } from '../src/server/matching';
import { percent } from '../src/shared/types';

test('chunk boundaries are contiguous and do not split astral characters', () => {
  const text = 'a'.repeat(1799) + '📚' + ' words. '.repeat(600);
  const parts = chunkText(text, 'I');
  expect(parts.map((p) => p.body).join('')).toBe(text);
  for (const p of parts) {
    expect(text.slice(p.start, p.start + p.body.length)).toBe(p.body);
    expect(p.body.length).toBeLessThanOrEqual(1800);
    expect(p.body.isWellFormed()).toBe(true);
  }
});
test('phrases span chunks and preserve original offsets through typography differences', () => {
  const left = 'Élodie’s “last—\n';
  const right = 'words” were never heard.';
  const parts = [
    { start: 0, chapter: 'A', body: left },
    { start: left.length, chapter: 'B', body: right },
  ];
  const found = locate(parts, "Elodie's last words");
  expect(found.length).toBe(1);
  expect(found[0]).toMatchObject({ chapter: 'B', position: left.length + 5, exact: true });
  expect(found[0]?.excerpt).not.toContain('never');
  expect(locate(parts, 'hear')).toHaveLength(0);
  expect(locate(parts, 'never heard')[0]?.position).toBe(left.length + right.length);
});
test('repetitions stay ambiguous, near matches are suggestions only', () => {
  const parts = chunkText('I saw a face. I saw a face. She saw a light.', 'III');
  expect(locate(parts, 'saw a face')).toHaveLength(2);
  expect(closest(parts, 'she saw light')[0]?.exact).toBe(false);
});
test('percent reserves 0 and 100 for endpoints', () => {
  expect([0, 1, 425, 999, 1000].map((p) => percent({ length: 1000 }, p))).toEqual([0, 1, 43, 99, 100]);
});
test('EPUB extraction follows spine order and identifies chapter headings', async () => {
  // Exercise just the parser with an in-memory archive; no uploads or network.
  const bytes = zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="OEBPS/doc.opf"/></container>'),
    'OEBPS/doc.opf': strToU8(
      '<package><metadata><title>Test</title><creator>Unit</creator></metadata><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
    ),
    'OEBPS/a.xhtml': strToU8('<body><h2>End</h2><p>final marker</p></body>'),
    'OEBPS/b.xhtml': strToU8('<body><h1>Start</h1><p>first marker</p></body>'),
  });
  const book = await extract(Uint8Array.from(bytes).buffer);
  expect(book.title).toBe('Test');
  expect(book.author).toBe('Unit');
  expect(book.parts[0]?.chapter).toBe('Start');
  expect(book.parts.at(-1)?.chapter).toBe('End');
  expect(book.parts.map((p) => p.body).join('').length).toBe(book.length);
  expect(locate(book.parts, 'final marker')[0]?.chapter).toBe('End');
});
test('reject invalid archives', async () => {
  await expect(extract(new ArrayBuffer(50))).rejects.toThrow();
});
