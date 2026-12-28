import { type Browser, expect, test } from '@playwright/test';
import { getInstances, gw2meUrl, type Instance } from '../src/adapters.ts';
import { compose, writeLogs } from '../src/docker.ts';
import { Flow } from '../src/flow.ts';
import { expectTokenIsInvalid, expectTokenIsValid } from '../src/gw2me.ts';

// run the instances in parallel...
test.describe.configure({ mode: 'parallel' });

for(const instance of getInstances()) {
  test.describe(instance.id, () => {
    // ... but the tests of one instance in order, an adapter only handles one flow at a time
    test.describe.configure({ mode: 'default' });

    let version: string;

    test.beforeAll(async ({ browser }) => {
      version = await startInstance(instance, browser);
    });

    test.beforeEach(() => {
      test.info().annotations.push({ type: 'version', description: version });
    });

    test.afterAll(async () => {
      await writeLogs(instance.id);

      if(!process.env.KEEP_STACK) {
        await compose('rm', '--force', '--stop', instance.id);
      }
    });

    if(instance.variant === 'wrong-secret') {
      defineWrongSecretTests(instance);
    } else {
      defineFlowTests(instance);
    }

    if(instance.variant === 'default') {
      defineErrorTests(instance);
    }
  });
}

/** Starts the container and returns the version of the library */
async function startInstance({ id, url }: Instance, browser: Browser): Promise<string> {
  await compose('up', '--detach', '--no-deps', id);

  // the ports are not published, so the request has to be sent from the browser container
  const context = await browser.newContext();

  let version: string | undefined;
  await expect(async () => {
    const response = await context.request.get(`${url}/health`);
    expect(response.status()).toBe(200);
    version = (await response.json()).version;
  }, `${id} is healthy`).toPass({ timeout: 30_000, intervals: [100, 250, 500] });

  await context.close();

  expect(version, '/health returns the version of the library').toEqual(expect.any(String));
  return version!;
}

function defineFlowTests(instance: Instance) {
  const { authMethod, variant, adapter: { capabilities }} = instance;
  const isPublic = authMethod === 'none';
  const isDPoP = variant === 'dpop';

  // gw2.me only issues refresh tokens to public clients if they are bound to a DPoP key
  const hasRefreshToken = !isPublic || isDPoP;

  test('authorization code', async ({ page }) => {
    const flow = new Flow(page, instance);
    await flow.start();

    if(variant === 'par') {
      expect(flow.authorizationParams.get('request_uri')).toMatch(/^urn:ietf:params:oauth:request_uri:/);
      expect(flow.authorizationParams.has('redirect_uri'), 'parameters are only pushed').toBe(false);
    } else {
      expect(flow.authorizationParams.get('redirect_uri')).toBe(instance.redirectUri);
      expect(flow.authorizationParams.get('state')).toBeTruthy();

      if(capabilities.pkce) {
        expect(flow.authorizationParams.get('code_challenge_method')).toBe('S256');
        expect(flow.authorizationParams.get('code_challenge')).toBeTruthy();
      }
    }

    const { status, body } = await flow.authorize();

    expect(body).toMatchObject({
      token: { access_token: expect.any(String), token_type: expect.stringMatching(isDPoP ? /^dpop$/i : /^bearer$/i) },
      user: { user: { name: flow.username }},
    });
    expect(status).toBe(200);

    expect(!!body.token?.refresh_token, 'has refresh token').toBe(hasRefreshToken);

    if(isDPoP) {
      await expectTokenIsInvalid(page.request, body.token!.access_token);
    } else {
      await expectTokenIsValid(page.request, body.token!.access_token, flow.username);
    }
  });

  if(capabilities.refresh && hasRefreshToken) {
    test('refresh', async ({ page }) => {
      const flow = new Flow(page, instance);
      let previous = await flow.complete();

      // refresh twice, to make sure the adapter still has a usable refresh token after the first time
      for(let i = 0; i < 2; i++) {
        const refreshed = await flow.post('/refresh');
        expect(refreshed.access_token).toEqual(expect.any(String));
        expect(refreshed.access_token).not.toBe(previous.access_token);

        if(isDPoP) {
          expect(await flow.getUserStatus()).toBe(200);
        } else {
          await expectTokenIsValid(page.request, refreshed.access_token, flow.username);
          // refreshing doesn't invalidate existing access tokens
          await expectTokenIsValid(page.request, previous.access_token, flow.username);
        }

        previous = refreshed;
      }
    });
  }

  if(capabilities.revoke) {
    test('revoke', async ({ page }) => {
      const flow = new Flow(page, instance);
      const token = await flow.complete();

      if(isDPoP) {
        expect(await flow.getUserStatus()).toBe(200);
        await flow.post('/revoke');
        expect(await flow.getUserStatus()).toBe(401);
      } else {
        await expectTokenIsValid(page.request, token.access_token, flow.username);
        await flow.post('/revoke');
        await expectTokenIsInvalid(page.request, token.access_token);
      }
    });
  }

  // the introspection endpoint requires client authentication
  if(capabilities.introspect && !isPublic) {
    test('introspect', async ({ page }) => {
      const flow = new Flow(page, instance);
      await flow.complete();

      expect(await flow.post('/introspect')).toMatchObject({
        active: true,
        client_id: flow.authorizationParams.get('client_id'),
        scope: 'identify',
        iss: gw2meUrl,
      });

      if(capabilities.revoke) {
        await flow.post('/revoke');
        expect(await flow.post('/introspect')).toMatchObject({ active: false });
      }
    });
  }
}

function defineErrorTests(instance: Instance) {
  test('user cancels', async ({ page }) => {
    const flow = new Flow(page, instance);
    await flow.start();

    const { status, body } = await flow.cancel();
    expect(body).toMatchObject({ error: 'access_denied' });
    expect(status).toBeGreaterThanOrEqual(400);
  });

  test('reused code', async ({ page, browser }) => {
    // use the code of a completed flow...
    let usedCode: string | null = null;
    const first = new Flow(page, instance);
    await first.start();
    const { status: firstStatus } = await first.authorizeWithModifiedCallback((params) => { usedCode = params.get('code'); });
    expect(firstStatus).toBe(200);
    expect(usedCode).toBeTruthy();

    // ...in a second flow, because libraries reject a repeated callback themselves (the state was already used)
    const context = await browser.newContext();
    const second = new Flow(await context.newPage(), instance);
    await second.start();
    const { status, body } = await second.authorizeWithModifiedCallback((params) => params.set('code', usedCode!));
    await context.close();

    expect(body).toMatchObject({ error: 'invalid_grant' });
    expect(status).toBeGreaterThanOrEqual(400);
  });

  if(instance.adapter.capabilities.iss_check) {
    test('wrong or missing iss', async ({ page, browser }) => {
      const wrong = new Flow(page, instance);
      await wrong.start();
      const wrongResult = await wrong.authorizeWithModifiedCallback((params) => params.set('iss', 'https://example.com'));
      expect(wrongResult.status, 'wrong iss').toBeGreaterThanOrEqual(400);

      // gw2.me announces `authorization_response_iss_parameter_supported`, so a missing `iss` has to be rejected too
      const context = await browser.newContext();
      const missing = new Flow(await context.newPage(), instance);
      await missing.start();
      const missingResult = await missing.authorizeWithModifiedCallback((params) => params.delete('iss'));
      await context.close();
      expect(missingResult.status, 'missing iss').toBeGreaterThanOrEqual(400);
    });
  }
}

function defineWrongSecretTests(instance: Instance) {
  test('wrong client secret', async ({ page }) => {
    const flow = new Flow(page, instance);
    await flow.start();

    const { status, body } = await flow.authorize();
    expect(body).toMatchObject({ error: 'invalid_client' });
    expect(status).toBeGreaterThanOrEqual(400);
  });
}
