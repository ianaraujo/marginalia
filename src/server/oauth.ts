import { createHash } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { digest, locked, origin, password } from './auth';
import { db } from './db';
import { grants, refreshTokens } from './schema';
import {
  authenticateClient,
  clientMethods,
  OAuthError,
  register,
  secret,
  verifyRedirect,
} from './oauth-clients';

const scope = 'library';
const resource = `${origin}/mcp`;
const accessSeconds = 3600;
const codeSeconds = 300;
const grantSeconds = 90 * 86400;
const after = (seconds: number) => new Date(Date.now() + seconds * 1000);
export const oauthEnabled = Boolean(origin && password && !locked);
const prm = '/.well-known/oauth-protected-resource';
const metadata = '/.well-known/oauth-authorization-server';
const authorize = '/oauth/authorize';
const machinePaths = [prm, prm + '/mcp', metadata, '/oauth/register', '/oauth/token', '/oauth/revoke'];
export const oauthPaths = new Set([...machinePaths, authorize]);
export function challenge(request: Request) {
  if (!oauthEnabled) return 'Bearer';
  return (
    `Bearer resource_metadata="${origin}${prm}/mcp", scope="${scope}"` +
    (request.headers.has('authorization') ? ', error="invalid_token"' : '')
  );
}
const serverMetadata = {
  issuer: origin,
  authorization_endpoint: origin + authorize,
  token_endpoint: origin + '/oauth/token',
  registration_endpoint: origin + '/oauth/register',
  revocation_endpoint: origin + '/oauth/revoke',
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true,
  token_endpoint_auth_methods_supported: clientMethods,
  revocation_endpoint_auth_methods_supported: clientMethods,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  scopes_supported: [scope],
};
const resourceMetadata = {
  resource,
  resource_name: 'Marginalia',
  authorization_servers: [origin],
  scopes_supported: [scope],
  bearer_methods_supported: ['header'],
};

function parameters(raw: string) {
  if (raw.length > 8192) throw new OAuthError();
  const p = new URLSearchParams(raw);
  if (new Set(p.keys()).size !== p.size) throw new OAuthError();
  return p;
}
function checkTarget(p: URLSearchParams, required: boolean) {
  if ((required || p.has('resource')) && p.get('resource') !== resource)
    throw new OAuthError('invalid_target');
  if (p.has('scope') && p.get('scope') !== scope) throw new OAuthError('invalid_scope');
}
const authRequest = z.object({
  client_id: z.string().min(1).max(300),
  redirect_uri: z.string().max(300),
  response_type: z.literal('code'),
  code_challenge_method: z.literal('S256'),
  code_challenge: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  state: z.string().min(1).max(4096).optional(),
  response_mode: z.literal('query').optional(),
});
async function validateAuthorization(query: string) {
  const p = parameters(query);
  if (p.has('request') || p.has('request_uri')) throw new OAuthError();
  checkTarget(p, true);
  const parsed = authRequest.safeParse(Object.fromEntries(p));
  if (!parsed.success) throw new OAuthError();
  await verifyRedirect(parsed.data.client_id, parsed.data.redirect_uri);
  return parsed.data;
}

// Called only by the signed-in consent screen. Never redirect to an unvalidated
// URI, never implicitly approve a repeat request, and keep state opaque.
export async function consent(request: Request, body: unknown) {
  if (
    !oauthEnabled ||
    request.headers.get('origin') !== origin ||
    !request.headers.get('content-type')?.startsWith('application/json')
  )
    throw new OAuthError('access_denied', 403);
  const { query, allow } = z.object({ query: z.string().max(8192), allow: z.boolean() }).parse(body);
  const input = await validateAuthorization(query);
  const url = new URL(input.redirect_uri);
  url.searchParams.set('iss', origin);
  if (input.state) url.searchParams.set('state', input.state);
  if (!allow) url.searchParams.set('error', 'access_denied');
  else {
    const code = secret();
    await db.delete(grants).where(lt(grants.expires, sql`now()`));
    await db
      .insert(grants)
      .values({
        clientId: input.client_id,
        redirect: input.redirect_uri,
        resource,
        scope,
        codeHash: digest(code),
        challenge: input.code_challenge,
        expires: after(codeSeconds),
      });
    url.searchParams.set('code', code);
  }
  return { redirect: url.href };
}
const refreshGrant = (value: string) =>
  db
    .select({ id: refreshTokens.grantId })
    .from(refreshTokens)
    .where(eq(refreshTokens.hash, digest(value)));
async function exchange(clientId: string, p: URLSearchParams) {
  const type = p.get('grant_type');
  if (type !== 'authorization_code' && type !== 'refresh_token')
    throw new OAuthError('unsupported_grant_type');
  const initial = type === 'authorization_code';
  checkTarget(p, initial);
  const verifier = p.get('code_verifier') ?? '';
  const token = p.get(initial ? 'code' : 'refresh_token');
  if (!token || (initial && !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)))
    throw new OAuthError('invalid_grant');
  const conditions = initial
    ? and(
        eq(grants.codeHash, digest(token)),
        eq(grants.redirect, p.get('redirect_uri') ?? ''),
        eq(grants.challenge, createHash('sha256').update(verifier).digest('base64url')),
        gt(grants.created, after(-codeSeconds)),
      )
    : eq(grants.id, refreshGrant(token));
  const result = await db.transaction(async (tx) => {
    // Serialize both redemptions and refresh rotation on the grant, so two
    // concurrent requests cannot mint independent token families.
    const [g] = await tx
      .select()
      .from(grants)
      .where(
        and(
          conditions,
          eq(grants.clientId, clientId),
          eq(grants.resource, resource),
          eq(grants.scope, scope),
          gt(grants.expires, sql`now()`),
        ),
      )
      .for('update');
    if (!g) return;
    const replay = initial
      ? !!g.accessHash
      : !(
          await tx
            .update(refreshTokens)
            .set({ used: true })
            .where(
              and(
                eq(refreshTokens.hash, digest(token)),
                eq(refreshTokens.grantId, g.id),
                eq(refreshTokens.used, false),
              ),
            )
            .returning({ id: refreshTokens.grantId })
        ).length;
    if (replay) {
      await tx.delete(grants).where(eq(grants.id, g.id));
      return; // commit revocation before returning invalid_grant
    }
    const access = 'mg_a_' + secret(),
      refresh = 'mg_r_' + secret();
    const expires = initial ? after(grantSeconds) : g.expires;
    const lifetime = Math.min(accessSeconds, Math.ceil((expires.getTime() - Date.now()) / 1000));
    await tx
      .update(grants)
      .set({ accessHash: digest(access), accessExpires: after(lifetime), expires })
      .where(eq(grants.id, g.id));
    await tx.insert(refreshTokens).values({ grantId: g.id, hash: digest(refresh) });
    return {
      access_token: access,
      refresh_token: refresh,
      expires_in: lifetime,
      token_type: 'Bearer',
      scope,
    };
  });
  if (!result) throw new OAuthError('invalid_grant');
  return result;
}
export async function validAccess(request: Request) {
  const value = /^Bearer (mg_a_[a-zA-Z0-9_-]{43})$/i.exec(
    request.headers.get('authorization') ?? '',
  )?.[1];
  if (!oauthEnabled || !value) return false;
  const [grant] = await db
    .select({ id: grants.id })
    .from(grants)
    .where(
      and(
        eq(grants.accessHash, digest(value)),
        eq(grants.resource, resource),
        eq(grants.scope, scope),
        gt(grants.accessExpires, sql`now()`),
        gt(grants.expires, sql`now()`),
      ),
    );
  return !!grant;
}
export const connections = () =>
  db
    .select({ id: grants.id, created: grants.created, expires: grants.expires })
    .from(grants)
    .where(
      and(isNotNull(grants.accessHash), gt(grants.expires, sql`now()`), eq(grants.resource, resource)),
    )
    .orderBy(desc(grants.created));
export async function disconnect(id: string) {
  await db.delete(grants).where(eq(grants.id, id));
  return { ok: true };
}
async function bodyText(request: Request, mime: string) {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== mime || !request.body)
    throw new OAuthError();
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0,
    text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new OAuthError();
    }
    text += decoder.decode(value, { stream: true });
  }
}
export async function oauthEndpoint(request: Request, path: string) {
  if (!oauthEnabled) return new Response(null, { status: 404 });
  if (request.method === 'GET') {
    if (path === metadata) return Response.json(serverMetadata);
    if (path === prm || path === prm + '/mcp') return Response.json(resourceMetadata);
    if (path === authorize) {
      await validateAuthorization(new URL(request.url).search);
      return new Response(Bun.file('dist/index.html'));
    }
  }
  if (request.method === 'POST') {
    if (path === '/oauth/register') {
      const data = await bodyText(request, 'application/json');
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        throw new OAuthError('invalid_client_metadata');
      }
      return Response.json(await register(parsed), { status: 201 });
    }
    if (path === '/oauth/token' || path === '/oauth/revoke') {
      const p = parameters(await bodyText(request, 'application/x-www-form-urlencoded'));
      const id = await authenticateClient(request, p);
      if (path === '/oauth/token') return Response.json(await exchange(id, p));
      const token = p.get('token');
      if (!token) throw new OAuthError();
      await db
        .delete(grants)
        .where(
          and(
            eq(grants.clientId, id),
            token.startsWith('mg_r_')
              ? eq(grants.id, refreshGrant(token))
              : eq(grants.accessHash, digest(token)),
          ),
        );
      return new Response(null, { status: 200 });
    }
  }
  return new Response(null, { status: 405 });
}
