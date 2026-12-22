import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { and, eq, isNull, or, gt, lt, sql } from 'drizzle-orm';
import { db, Problem } from './db';
import { tokens } from './schema';

export const password = process.env.APP_PASSWORD || '';
export const origin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : '';
const production = process.env.NODE_ENV === 'production';
if (production && (!origin.startsWith('https://') || !password))
  throw new Error('Production requires HTTPS APP_ORIGIN and APP_PASSWORD');
// No fallback to local access, previous sessions or bearer tokens while provisioning.
export const locked = production && (password.length < 16 || password.length > 1024);
if (locked) console.warn('Access disabled: set APP_PASSWORD to 16–1024 characters.');
if (!password && origin && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))
  throw new Error('Remote access requires APP_PASSWORD');
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const cookie = (request: Request) =>
  /(?:^|;\s*)marginalia=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('cookie') || '')?.[1];
const lifetime = 14 * 86400;
const setCookie = (value: string) =>
  `marginalia=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${value ? lifetime : 0}${origin.startsWith('https://') ? '; Secure' : ''}`;

export function allowed(request: Request, agentRoute = false) {
  const host = request.headers.get('host') || '';
  const source = request.headers.get('origin');
  if (origin)
    return (
      host === new URL(origin).host &&
      (!source || source === origin || (agentRoute && source === 'https://chatgpt.com'))
    );
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
  return local.test(host) && (!source || source === `http://${host}`);
}
async function valid(value: string | undefined, kind: 'agent' | 'session') {
  if (!value) return false;
  const [token] = await db
    .select()
    .from(tokens)
    .where(
      and(
        eq(tokens.kind, kind),
        eq(tokens.hash, digest(value)),
        or(isNull(tokens.expires), gt(tokens.expires, sql`now()`)),
      ),
    );
  return !!token;
}
export const signedIn = (request: Request) =>
  !locked && (!password || valid(cookie(request), 'session'));
export const isAgent = (request: Request) =>
  !locked &&
  valid(/^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('authorization') || '')?.[1], 'agent');
export const agentActive = async () =>
  !!(await db.select().from(tokens).where(eq(tokens.kind, 'agent')).limit(1)).length;
export async function rotate(enable: boolean) {
  const token = randomBytes(32).toString('hex');
  await db.transaction(async (tx) => {
    await tx.execute(sql`lock table tokens in share row exclusive mode`);
    await tx.delete(tokens).where(eq(tokens.kind, 'agent'));
    if (enable) await tx.insert(tokens).values({ kind: 'agent', hash: digest(token) });
  });
  return { token: enable ? token : null };
}
let attempts: number[] = [];
export async function login(input: string) {
  if (locked) throw new Problem('Sign-in temporarily unavailable', 503);
  attempts = attempts.filter((t) => Date.now() - t < 60000);
  if (attempts.length >= 10) throw new Problem('Too many attempts. Try again in one minute.', 429);
  if (!password || !timingSafeEqual(Buffer.from(digest(input)), Buffer.from(digest(password)))) {
    attempts.push(Date.now());
    throw new Problem('Incorrect password', 401);
  }
  const token = randomBytes(32).toString('hex');
  await db.delete(tokens).where(lt(tokens.expires, sql`now()`));
  await db
    .insert(tokens)
    .values({ kind: 'session', hash: digest(token), expires: new Date(Date.now() + lifetime * 1000) });
  return setCookie(token);
}
export async function logout(request: Request) {
  await db
    .delete(tokens)
    .where(and(eq(tokens.kind, 'session'), eq(tokens.hash, digest(cookie(request) || ''))));
  return setCookie('');
}
