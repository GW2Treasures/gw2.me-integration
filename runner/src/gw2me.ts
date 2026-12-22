import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { gw2meUrl } from './adapters.ts';

/** Adds a virtual authenticator to the page, so passkeys can be used without any user interaction. */
export async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    }
  });
}

/** Registers a new user with a passkey. The page has to show the login form of gw2.me. */
export async function register(page: Page): Promise<string> {
  const username = `it-${randomBytes(6).toString('hex')}`;

  await page.getByRole('button', { name: 'Use passkeys to login' }).click();
  await page.getByRole('button', { name: 'Register Now' }).click();
  await page.getByLabel('Username').fill(username);
  await page.getByRole('button', { name: 'Register', exact: true }).click();

  return username;
}

/** Calls `/api/user` with a bearer token. The request has to belong to a page or context, so it is sent from the browser container. */
function fetchUser(request: APIRequestContext, accessToken: string) {
  return request.get(`${gw2meUrl}/api/user`, { headers: { Authorization: `Bearer ${accessToken}` }});
}

export async function expectTokenIsValid(request: APIRequestContext, accessToken: string, username: string) {
  const response = await fetchUser(request, accessToken);
  expect(response.status(), 'the access token is accepted by /api/user').toBe(200);
  expect(await response.json()).toMatchObject({ user: { name: username }});
}

export async function expectTokenIsInvalid(request: APIRequestContext, accessToken: string) {
  const response = await fetchUser(request, accessToken);
  expect(response.status(), 'the access token is rejected by /api/user').toBe(401);
}
