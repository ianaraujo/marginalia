import type { Match } from '../shared/types';
import type { Passage } from './epub';

// Only construct the index-to-original-text map for chunks that contain a hit.
const fold = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
const insideWord = (char?: string) =>
  !!char && /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u.test(char);
function indexMap(text: string) {
  const offsets: number[] = [];
  let end = 0;
  for (const char of text) {
    end += char.length;
    for (let j = fold(char).length; j > 0; j--) offsets.push(end);
  }
  return offsets;
}
export function locate(parts: Passage[], phrase: string): Match[] {
  const query = fold(phrase);
  if (query.length < 3) return [];
  const found: Match[] = [];
  let tail = '';
  for (const [partIndex, part] of parts.entries()) {
    const text = tail + part.body;
    const folded = fold(text);
    let offsets: number[] | undefined;
    let from = 0;
    while (true) {
      const index = folded.indexOf(query, from);
      if (index < 0) break;
      from = index + 1;
      offsets ??= indexMap(text);
      let end = offsets[index + query.length - 1]!;
      if (end <= tail.length) continue;
      const start = offsets[index]! - 1;
      if (insideWord(text[start - 1]) || insideWord(text[end] ?? parts[partIndex + 1]?.body[0]))
        continue;
      if (partIndex === parts.length - 1 && !fold(text.slice(end))) end = text.length;
      const position = part.start + end - tail.length;
      found.push({
        position,
        chapter: part.chapter,
        exact: true,
        excerpt: text.slice(Math.max(0, end - phrase.length - 105), end).trim(),
      });
      if (found.length >= 50) return found;
    }
    tail = text.slice(-Math.max(180, phrase.length * 2));
  }
  return found;
}

export function closest(parts: Passage[], phrase: string): Match[] {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const terms = new Set(words(phrase));
  return parts
    .map((part) => {
      const lines = [...part.body.matchAll(/[^.!?\n]+[.!?]?/gu)];
      let best = 0,
        end = 0;
      for (const line of lines) {
        const tokens = new Set(words(line[0]));
        const score = [...terms].filter((word) => tokens.has(word)).length / Math.sqrt(tokens.size + 1);
        if (score > best) {
          best = score;
          end = line.index + line[0].length;
        }
      }
      return {
        score: best,
        chapter: part.chapter,
        position: part.start + end,
        excerpt: part.body.slice(Math.max(0, end - 220), end).trim(),
        exact: false,
      };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);
}
