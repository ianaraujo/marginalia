import { randomBytes, timingSafeEqual } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './db';
import { oauthClients } from './schema';
import { digest } from './auth';

export class OAuthError extends Error {
  constructor(
    public error = 'invalid_request',
    public status = 400,
  ) {
    super(error);
  }
}
export const secret = () => randomBytes(32).toString('base64url');
const stableRedirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const callback = /^https:\/\/chatgpt\.com\/connector\/oauth\/[a-zA-Z0-9_-]{1,160}$/;
function isRedirect(uri: string) {
  return uri === stableRedirect || callback.test(uri);
}

// Accept only OpenAI's documented client documents. Never fetch arbitrary client_id,
// redirect_uri, jwks_uri, logos, or HTTP redirects supplied by registration data.
function chatgptRedirect(id: string) {
  if (id === 'https://chatgpt.com/oauth/client.json') return stableRedirect;
  const match = /^https:\/\/chatgpt\.com\/oauth\/([a-zA-Z0-9_-]{1,160})\/client\.json$/.exec(id);
  return match ? `https://chatgpt.com/connector/oauth/${match[1]}` : undefined;
}
const cache = new Map<string, number>();
let metadataRequests: number[] = [];
async function verifyMetadata(id: string, redirect: string) {
  if ((cache.get(id) ?? 0) > Date.now()) return;
  metadataRequests = metadataRequests.filter((time) => time > Date.now() - 60000);
  if (metadataRequests.length >= 30) throw new OAuthError('temporarily_unavailable', 429);
  metadataRequests.push(Date.now());
  try {
    const response = await fetch(id, {
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error();
    const doc = z
      .object({
        client_id: z.literal(id),
        redirect_uris: z.array(z.string()),
        token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
        token_endpoint_auth_method: z.string().optional(),
      })
      .parse(await response.json());
    const methods = doc.token_endpoint_auth_methods_supported ?? [doc.token_endpoint_auth_method];
    if (!doc.redirect_uris.includes(redirect) || !methods.includes('none')) throw new Error();
    if (cache.size >= 64) cache.clear();
    cache.set(id, Date.now() + 3600000);
  } catch {
    throw new OAuthError('invalid_client');
  }
}
const methods = ['none', 'client_secret_basic', 'client_secret_post'] as const;
export const clientMethods = [...methods];
const registration = z.object({
  redirect_uris: z.array(z.string().refine(isRedirect)).min(1).max(5),
  token_endpoint_auth_method: z.enum(methods).default('none'),
  response_types: z.array(z.literal('code')).min(1).optional(),
  grant_types: z
    .array(z.enum(['authorization_code', 'refresh_token']))
    .refine((v) => v.includes('authorization_code'))
    .optional(),
  scope: z.literal('library').optional(),
});
let registrations: number[] = [];
export async function register(metadata: unknown) {
  const parsed = registration.safeParse(metadata);
  if (!parsed.success)
    throw new OAuthError(
      parsed.error.issues.some((e) => e.path[0] === 'redirect_uris')
        ? 'invalid_redirect_uri'
        : 'invalid_client_metadata',
    );
  registrations = registrations.filter((t) => t > Date.now() - 60000);
  if (registrations.length >= 20) throw new OAuthError('temporarily_unavailable', 429);
  registrations.push(Date.now());
  const { redirect_uris: redirects, token_endpoint_auth_method: method } = parsed.data;
  const value = method === 'none' ? undefined : secret();
  // Bound unauthenticated registrations without expiring connected clients.
  const client = await db.transaction(async (tx) => {
    await tx.execute(sql`lock table oauth_clients in share row exclusive mode`);
    await tx.execute(sql`delete from oauth_clients c where c.created < now() - interval '30 days'
      and not exists(select 1 from oauth_grants g where g."clientId"=c.id::text and g.expires>now())`);
    if ((await tx.$count(oauthClients)) >= 256) throw new OAuthError('temporarily_unavailable', 429);
    const [client] = await tx
      .insert(oauthClients)
      .values({ redirects, method, secretHash: value ? digest(value) : null })
      .returning();
    return client!;
  });
  return {
    client_id: client.id,
    client_name: 'ChatGPT',
    client_id_issued_at: Math.floor(client.created.getTime() / 1000),
    redirect_uris: redirects,
    token_endpoint_auth_method: method,
    grant_types: parsed.data.grant_types ?? ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: 'library',
    ...(value && { client_secret: value, client_secret_expires_at: 0 }),
  };
}
async function registered(id: string) {
  if (!z.uuid().safeParse(id).success) throw new OAuthError('invalid_client');
  const [client] = await db.select().from(oauthClients).where(eq(oauthClients.id, id));
  if (!client) throw new OAuthError('invalid_client');
  return client;
}
export async function verifyRedirect(id: string, redirect: string) {
  const expected = chatgptRedirect(id);
  if (!isRedirect(redirect)) throw new OAuthError();
  if (expected) {
    if (redirect !== expected) throw new OAuthError();
    await verifyMetadata(id, expected);
  } else if (!(await registered(id)).redirects.includes(redirect)) throw new OAuthError();
}

export async function authenticateClient(request: Request, params: URLSearchParams) {
  let id = params.get('client_id') ?? '';
  let supplied = params.get('client_secret');
  const header = request.headers.get('authorization');
  const failure = new OAuthError('invalid_client', 401);
  if (params.has('client_assertion')) throw failure;
  if (header) {
    if (!/^Basic [A-Za-z0-9+/]+=*$/i.test(header) || supplied !== null) throw failure;
    const [name, value, extra] = Buffer.from(header.slice(6), 'base64').toString().split(':');
    if (!name || !value || extra !== undefined || (id && name !== id)) throw failure;
    id = name;
    supplied = value;
  }
  if (chatgptRedirect(id)) {
    if (supplied !== null) throw failure;
    return id;
  }
  const client = await registered(id);
  const method = header ? 'client_secret_basic' : supplied !== null ? 'client_secret_post' : 'none';
  if (method !== client.method) throw failure;
  if (
    method !== 'none' &&
    (!client.secretHash ||
      !supplied ||
      !timingSafeEqual(Buffer.from(client.secretHash), Buffer.from(digest(supplied))))
  )
    throw failure;
  return id;
}
