// Local disposable Compose stack only. Never follows a callback to ChatGPT.
import assert from 'node:assert/strict';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const issuer = 'http://127.0.0.1:3301';
const resource = issuer + '/mcp';
const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
const wrong = 'https://invalid.example/';
const state = crypto.randomUUID() + '+/:=';
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(issuer + path, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const challenge = await fetch(resource);
assert.equal(challenge.status, 401);
assert.match(
  challenge.headers.get('WWW-Authenticate') ?? '',
  /resource_metadata=.*oauth-protected-resource\/mcp/,
);
const { authorizationServerMetadata: metadata, resourceMetadata } =
  await discoverOAuthServerInfo(resource);
assert.equal(resourceMetadata?.resource, resource);
assert.equal(metadata?.issuer, issuer);
assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
assert.equal((await post('/oauth/register', { redirect_uris: [redirectUri, wrong] })).status, 400);
const clientInformation = process.argv.includes('--cimd')
  ? { client_id: 'https://chatgpt.com/oauth/client.json', token_endpoint_auth_method: 'none' }
  : await registerClient(issuer, {
      metadata,
      clientMetadata: {
        client_name: 'ChatGPT',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    });
const options = { clientInformation, metadata, resource };
const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
  ...options,
  state,
  scope: 'library',
  redirectUrl: redirectUri,
});
assert.equal((await fetch(authorizationUrl, { redirect: 'error' })).status, 200);
for (const [name, value] of Object.entries({
  resource: wrong,
  redirect_uri: redirectUri + '?x',
  client_id: wrong,
  scope: 'admin',
  code_challenge_method: 'plain',
  code_challenge: 'invalid',
  response_type: 'token',
})) {
  const url = new URL(authorizationUrl);
  url.searchParams.set(name, value);
  assert.equal((await fetch(url, { redirect: 'error' })).status, 400, name);
}
assert.equal((await fetch(authorizationUrl + '&state=another')).status, 400);
const query = authorizationUrl.search;
const decide = (allow: boolean, headers: Record<string, string>) =>
  post('/api/oauth/consent', { allow, query }, headers);
assert.equal((await decide(true, { origin: issuer })).status, 401);
const login = await post('/api/login', { password: 'integration-only' });
const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
const headers = { origin: issuer, cookie };
assert.equal((await decide(true, { cookie })).status, 403);
assert.equal((await decide(true, { cookie, origin: wrong })).status, 403);
async function callback(allow: boolean) {
  const response = await decide(allow, headers);
  assert.equal(response.status, 200);
  const url = new URL((await response.json()).redirect);
  assert.equal(url.origin + url.pathname, redirectUri);
  assert.equal(url.searchParams.get('iss'), issuer);
  assert.equal(url.searchParams.get('state'), state);
  return url.searchParams;
}
const denied = await callback(false);
assert.equal(denied.get('error'), 'access_denied');
assert.ok(!denied.has('code'));
const code = async () => (await callback(true)).get('code')!;
const exchange = (authorizationCode: string, override: Record<string, string> = {}) =>
  exchangeAuthorization(issuer, {
    ...options,
    authorizationCode,
    codeVerifier,
    redirectUri,
    ...override,
  });
const refresh = (refreshToken: string) => refreshAuthorization(issuer, { ...options, refreshToken });
const list = async () =>
  (await (await fetch(issuer + '/api/oauth/connections', { headers })).json()) as { id: string }[];
const unauthorized = async (token: string) =>
  assert.equal((await fetch(resource, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
const first = await code();
await assert.rejects(exchange(first, { codeVerifier: 'a'.repeat(43) }));
await assert.rejects(exchange(first, { resource: wrong }));
await assert.rejects(exchange(first, { redirectUri: wrong }));
const initial = await exchange(first);
assert.ok(initial.access_token && initial.refresh_token);
assert.equal(
  (await fetch(issuer + '/api/books', { headers: { Authorization: `Bearer ${initial.access_token}` } }))
    .status,
  401,
);
const client = new Client({ name: 'oauth-test', version: '1' });
await client.connect(
  new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: `Bearer ${initial.access_token}` } },
  }),
);
const tools = await client.listTools();
assert.ok(tools.tools.every((t) => t._meta?.securitySchemes));
assert.equal(tools.tools.length, 7);
assert.ok(!(await client.callTool({ name: 'list_books', arguments: {} })).isError);
await client.close();
const next = await refresh(initial.refresh_token);
await unauthorized(initial.access_token);
await assert.rejects(refresh(initial.refresh_token));
await unauthorized(next.access_token);
const second = await code();
const secondTokens = await exchange(second);
await assert.rejects(exchange(second));
await unauthorized(secondTokens.access_token);
const third = await exchange(await code());
const entries = await list();
assert.equal(entries.length, 1);
assert.ok(
  (await fetch(issuer + '/api/oauth/connections/' + entries[0]!.id, { method: 'DELETE', headers })).ok,
);
await unauthorized(third.access_token);
await assert.rejects(refresh(third.refresh_token!));
const last = await exchange(await code());
assert.ok(
  (
    await fetch(issuer + '/oauth/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token: last.refresh_token!, client_id: clientInformation.client_id }),
    })
  ).ok,
);
await unauthorized(last.access_token);
assert.equal((await list()).length, 0);
await post('/api/logout', {}, headers);
console.log(
  'OAuth discovery, registration, redirect checks, consent, PKCE, SDK calls, rotation, replay and revocation passed.',
);
