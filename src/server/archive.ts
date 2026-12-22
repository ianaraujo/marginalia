import { chmod, rm } from 'node:fs/promises';
import { get } from './storage';

// Private, read-only handoff to the dump process. No TCP port and no books
// credentials in the backup container. Only the worker can write to this mount.
export async function serveArchive(unix: string) {
  await rm(unix, { force: true });
  const server = Bun.serve({
    unix,
    idleTimeout: 120,
    async fetch(request) {
      const key = new URL(request.url).pathname.slice(1);
      if (
        request.method !== 'GET' ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(epub|cover)$/.test(key)
      )
        return new Response(null, { status: 404 });
      try {
        return new Response(await get(key), { headers: { 'Content-Type': 'application/octet-stream' } });
      } catch {
        return new Response(null, { status: 502 });
      }
    },
  });
  await chmod(unix, 0o666); // different container UIDs; isolated volume is the access boundary
  return server;
}
