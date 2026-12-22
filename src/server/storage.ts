import { mkdir, rm } from 'node:fs/promises';
import { S3Client } from 'bun';

export function r2(bucket = process.env.R2_BUCKET) {
  const {
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_ENDPOINT: endpoint,
  } = process.env;
  if (!bucket || !accessKeyId || !secretAccessKey || !endpoint)
    throw new Error('Missing R2 configuration');
  return new S3Client({ bucket, accessKeyId, secretAccessKey, endpoint, region: 'auto' });
}
const dir = process.env.DATA_DIR || './data';
const driver = process.env.STORAGE || 'local';
if (!['local', 'r2'].includes(driver)) throw new Error('Unknown STORAGE');
const remote = driver === 'r2' ? r2() : null;
export async function put(key: string, bytes: Uint8Array) {
  if (remote) return remote.write(key, bytes);
  await mkdir(dir, { recursive: true });
  return Bun.write(`${dir}/${key}`, bytes);
}
export const get = (key: string) =>
  (remote ? remote.file(key) : Bun.file(`${dir}/${key}`)).arrayBuffer();
export const remove = (key: string) =>
  remote ? remote.delete(key) : rm(`${dir}/${key}`, { force: true });
