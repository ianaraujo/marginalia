import { test, expect } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';

test('login, empty library, upload dialog, mobile settings and logout', async ({ page }) => {
  await page.goto('http://127.0.0.1:3301');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const password = page.getByPlaceholder('Library password');
  await password.fill('integration-only');
  await button('Sign in').click();
  await expect(page.getByText('Your library awaits')).toBeVisible();
  await button('Add book').first().click();
  await expect(page.locator('input[type=file]')).toHaveAttribute('accept', /epub/);
  await button('Close').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Open library').click();
  await button('Settings').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await button('Sign out').click();
  await expect(password).toBeVisible();
});

test('browser consent, callback, token exchange and disconnect', async ({ page, request }) => {
  const base = 'http://127.0.0.1:3301';
  const redirect_uri = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const resource = base + '/mcp';
  const client = await request.post(base + '/oauth/register', {
    data: { redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' },
  });
  expect(client.status()).toBe(201);
  const { client_id } = await client.json();
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri,
    resource,
    scope: 'library',
    state: 'test-state',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  // Intercept in Chromium: no authorization code leaves the test machine.
  await page.route('https://chatgpt.com/**', (route) => route.fulfill({ body: 'Intercepted' }));
  await page.goto(`${base}/oauth/authorize?${query}`);
  await page.getByPlaceholder('Library password').fill('integration-only');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Connect ChatGPT?' })).toBeVisible();
  await page.getByRole('button', { name: 'Allow access' }).click();
  await page.waitForURL(redirect_uri + '?**');
  const params = new URL(page.url()).searchParams;
  expect(params.get('iss')).toBe(base);
  expect(params.get('state')).toBe('test-state');
  const result = await request.post(base + '/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code_verifier: verifier,
      code: params.get('code')!,
      client_id,
      resource,
      redirect_uri,
    },
  });
  expect(result.status()).toBe(200);
  const { access_token } = await result.json();
  await page.goto(base);
  await page.getByRole('button', { name: /Agent access/ }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByText('No connected apps yet.')).toBeVisible();
  const res = await request.get(resource, { headers: { Authorization: `Bearer ${access_token}` } });
  expect(res.status()).toBe(401);
});
