import { expect, test } from '@playwright/test';
import { gw2meUrl } from '../src/adapters.ts';
import { addVirtualAuthenticator, register } from '../src/gw2me.ts';

// These tests don't use any adapter. If they fail, the problem is gw2.me or the runner and not a library.
test.describe('gw2.me', () => {
  test('metadata uses BASE_URL', async ({ page }) => {
    const response = await page.request.get(`${gw2meUrl}/.well-known/oauth-authorization-server`);
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: gw2meUrl,
      authorization_endpoint: `${gw2meUrl}/oauth2/authorize`,
      token_endpoint: `${gw2meUrl}/api/token`,
    });
  });

  test('register and login with passkey', async ({ page, context }) => {
    await addVirtualAuthenticator(page);
    await page.goto(`${gw2meUrl}/login`);

    const username = await register(page);
    await page.waitForURL(`${gw2meUrl}/profile`);

    // login again as a user gw2.me does not remember
    await context.clearCookies();
    await page.goto(`${gw2meUrl}/login`);
    await page.getByRole('button', { name: 'Use passkeys to login' }).click();
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await page.waitForURL(`${gw2meUrl}/profile`);
    await expect(page.getByText(username).first()).toBeVisible();
  });
});
