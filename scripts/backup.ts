import { SQL } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { r2 } from '../src/server/storage';

const once = process.argv.includes('--once');
const unix = process.env.ARCHIVE_SOCKET;
const localDir = process.env.BACKUP_LOCAL_DIR;
const daily = 86_400_000;
const retry = 900_000;

async function snapshot(path: string) {
  const sql = new SQL({
    adapter: 'postgres',
    hostname: process.env.PGHOST,
    database: process.env.PGDATABASE,
    username: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    max: 1,
  });
  try {
    return await sql.begin(async (tx) => {
      // pg_dump and the file inventory must observe the same committed books.
      await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
      const [{ snapshot }] = await tx`SELECT pg_export_snapshot() AS snapshot`;
      const rows = await tx`SELECT id, cover IS NOT NULL AS covered FROM books ORDER BY id`;
      const dump = Bun.spawn(
        [
          'pg_dump',
          '--format=custom',
          '--no-owner',
          '--no-acl',
          `--snapshot=${snapshot}`,
          '--file',
          path,
        ],
        { stderr: 'ignore' },
      );
      if ((await dump.exited) !== 0) throw new Error('Dump failed');
      return rows.flatMap(({ id, covered }: { id: string; covered: boolean }) =>
        covered ? [`${id}.epub`, `${id}.cover`] : [`${id}.epub`],
      ) as string[];
    });
  } finally {
    await sql.close();
  }
}

async function archive() {
  if (!unix) throw new Error('ARCHIVE_SOCKET is required');
  const destination = localDir ? null : r2();
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-'));
  const path = join(dir, 'database.dump');
  async function save(name: string, bytes: Uint8Array | Bun.BunFile) {
    const key = `marginalia/${stamp}/${name}`;
    if (destination) {
      await destination.write(key, bytes);
      const size = bytes instanceof Uint8Array ? bytes.byteLength : bytes.size;
      if ((await destination.stat(key)).size !== size) throw new Error('Object length mismatch');
    } else await Bun.write(`${localDir}/${key}`, bytes, { createPath: true });
  }
  try {
    const files = await snapshot(path);
    const checksums: string[] = [];
    for (const key of files) {
      const response = await fetch(`http://worker/${key}`, {
        unix,
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error('Book export failed');
      const bytes = await response.bytes();
      if (!bytes.length) throw new Error('Empty file');
      await save(`files/${key}`, bytes);
      checksums.push(`${new Bun.CryptoHasher('sha256').update(bytes).digest('hex')}  files/${key}`);
    }
    const file = Bun.file(path);
    const hash = new Bun.CryptoHasher('sha256');
    for await (const part of file.stream()) hash.update(part);
    checksums.push(`${hash.digest('hex')}  database.dump`);
    await save('database.dump', file);
    // Publish the checksum manifest last: absent means an incomplete backup.
    await save('SHA256SUMS', new TextEncoder().encode(checksums.join('\n') + '\n'));
    console.log('Backup complete:', stamp, 'file objects:', files.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

do {
  try {
    await archive();
  } catch {
    console.error('Backup incomplete. Check database, worker archive socket and destination access.');
    if (once) process.exit(1);
    await Bun.sleep(retry);
    continue;
  }
  if (!once) await Bun.sleep(daily);
} while (!once);
