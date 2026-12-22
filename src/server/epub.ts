import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import { load } from 'cheerio';
import { posix } from 'node:path';

export type Passage = { chapter: string; start: number; body: string };
const clean = (text: string) =>
  text
    .replace(/[\u0000\u00ad\u200b]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const resolve = (base: string, path: string) =>
  posix.join(posix.dirname(base), decodeURIComponent(path.split('#')[0]!));

async function archive(buffer: Buffer) {
  const zip = await new Promise<ZipFile>((res, rej) =>
    fromBuffer(buffer, { lazyEntries: true, autoClose: false }, (err, file) =>
      err ? rej(err) : res(file),
    ),
  );
  const files = new Map<string, Entry>();
  let remaining = 96 * 1024 * 1024;
  await new Promise<void>((res, rej) => {
    zip
      .on('error', rej)
      .on('end', res)
      .on('entry', (item: Entry) => {
        if (files.size >= 10000) return rej(new Error('Too many files'));
        files.set(item.fileName, item);
        zip.readEntry();
      });
    zip.readEntry();
  });
  async function read(name: string, max = 8 * 1024 * 1024) {
    const entry = files.get(name);
    if (!entry || entry.isEncrypted()) throw new Error('Missing or encrypted EPUB content');
    remaining -= entry.uncompressedSize;
    if (remaining < 0 || entry.uncompressedSize > max) throw new Error('EPUB exceeds extraction limits');
    const stream = await new Promise<NodeJS.ReadableStream>((res, rej) =>
      zip.openReadStream(entry, (err, s) => (err ? rej(err) : res(s))),
    );
    const data: Buffer[] = [];
    for await (const part of stream) data.push(Buffer.from(part));
    return Buffer.concat(data);
  }
  return { read, close: () => zip.close() };
}

// Contiguous UTF-16 offsets are shared by the progress, note and retrieval APIs.
export function chunkText(text: string, chapter: string, start = 0): Passage[] {
  const parts: Passage[] = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + 1800);
    if (end < text.length) {
      const section = text.slice(i + 900, end);
      const boundary = Math.max(section.lastIndexOf('\n'), section.lastIndexOf('. '));
      const split = boundary < 0 ? section.lastIndexOf(' ') : boundary;
      if (split >= 0) end = i + 901 + split;
      else if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    }
    parts.push({ chapter, start: start + i, body: text.slice(i, end) });
    i = end;
  }
  return parts;
}

export async function extract(bytes: ArrayBuffer) {
  const zip = await archive(Buffer.from(bytes));
  try {
    const container = load(await zip.read('META-INF/container.xml', 200_000), { xml: true });
    const opf = container('rootfile').first().attr('full-path');
    if (!opf) throw new Error('No package document');
    const $ = load(await zip.read(opf), { xml: true });
    const title = clean($('dc\\:title, metadata > title').first().text()).slice(0, 300);
    const author = clean($('dc\\:creator, metadata > creator').first().text()).slice(0, 200);
    const files = new Map<string, string>();
    const coverId = $('meta[name="cover"]').attr('content');
    let coverPath: string | undefined;
    $('manifest item').each((_, el) => {
      const { id, href, properties } = el.attribs;
      if (!id || !href) return;
      const path = resolve(opf, href);
      files.set(id, path);
      if (id === coverId || properties?.split(/\s+/).includes('cover-image')) coverPath = path;
    });
    let cover: Buffer | undefined;
    if (coverPath) {
      const image = await zip.read(coverPath).catch(() => null);
      if (image && imageType(image)) cover = image;
    }
    const parts: Passage[] = [];
    let length = 0,
      section = 0;
    for (const ref of $('spine itemref').toArray()) {
      if (ref.attribs.linear === 'no') continue;
      const file = files.get(ref.attribs.idref || '');
      if (!file) throw new Error('Broken spine');
      const doc = load(await zip.read(file));
      doc('style,script,nav,svg,noscript,template,[hidden]').remove();
      const body = doc('body');
      if (!clean(body.text())) continue;
      section++;
      let chapter = clean(doc('title').first().text()).slice(0, 120) || `Section ${section}`;
      body.find('p,li,br,div,blockquote,section,h1,h2,h3,h4,tr').after('\n');
      const marker = '\u0001';
      body.find('h1,h2,h3').before(marker);
      for (const [i, block] of body.text().split(marker).entries()) {
        const lines = block.split('\n').map(clean).filter(Boolean);
        if (!lines.length) continue;
        if (i) chapter = lines[0]!.slice(0, 120);
        const text = lines.join('\n') + '\n';
        parts.push(...chunkText(text, chapter, length));
        length += text.length;
        if (length > 12_000_000 || parts.length > 16000) throw new Error('Book too long');
      }
    }
    if (!parts.length) throw new Error('No readable text');
    return { title, author, cover, parts, length };
  } finally {
    zip.close();
  }
}

export function imageType(data: Uint8Array) {
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data[0] === 137 && data[1] === 80 && data[2] === 78 && data[3] === 71) return 'image/png';
  if (Buffer.from(data.subarray(8, 12)).toString() === 'WEBP') return 'image/webp';
  return null;
}
