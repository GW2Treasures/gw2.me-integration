import { type APIResponse, expect, type Page, type Request } from '@playwright/test';
import { gw2meUrl, type Instance } from './adapters.ts';
import { addVirtualAuthenticator, register } from './gw2me.ts';

export interface TokenResponse {
  access_token: string,
  token_type: string,
  refresh_token?: string,
  scope?: string,
}

interface CallbackResult {
  status: number,
  body: {
    token?: TokenResponse,
    user?: { sub: string, user: { id: string, name: string }},
    error?: string,
    detail?: string,
  },
}

/** Drives a browser through the flow of one adapter instance with a new gw2.me user. */
export class Flow {
  readonly page: Page;
  readonly instance: Instance;

  username = '';

  /** Parameters of the request to the authorization endpoint */
  authorizationParams = new URLSearchParams();

  constructor(page: Page, instance: Instance) {
    this.page = page;
    this.instance = instance;
  }

  /** Opens `/login` of the adapter, registers a new gw2.me user and stops at the consent screen. */
  async start() {
    await addVirtualAuthenticator(this.page);

    const onRequest = (request: Request) => {
      const url = new URL(request.url());
      if(url.origin === gw2meUrl && url.pathname === '/oauth2/authorize') {
        this.authorizationParams = url.searchParams;
      }
    };
    this.page.on('request', onRequest);

    const response = await this.page.goto(`${this.instance.url}/login`);
    expect(this.page.url(), `/login redirects to gw2.me (${response?.status()} ${await response?.text().then((text) => text.slice(0, 500), () => '')})`)
      .toMatch(`${gw2meUrl}/authorize/`);

    this.username = await register(this.page);
    await expect(this.authorizeButton).toBeVisible();
  }

  get authorizeButton() {
    return this.page.getByRole('button', { name: `Authorize ${this.instance.id}`, exact: true });
  }

  authorize() {
    return this.finish(() => this.authorizeButton.click());
  }

  cancel() {
    return this.finish(() => this.page.getByRole('button', { name: 'Cancel', exact: true }).click());
  }

  /** Clicks "Authorize", but modifies the parameters of the callback before they reach the adapter. */
  async authorizeWithModifiedCallback(modify: (params: URLSearchParams) => void) {
    const pattern = (url: URL) => this.isCallback(url.toString());
    const intercepted = Promise.withResolvers<URL>();

    await this.page.route(pattern, async (route) => {
      intercepted.resolve(new URL(route.request().url()));
      await route.fulfill({ status: 200, body: 'Intercepted by the runner' });
    });
    await this.authorizeButton.click();

    const url = await intercepted.promise;
    await this.page.waitForURL(pattern);
    await this.page.unroute(pattern);

    modify(url.searchParams);
    return this.finish(() => this.page.goto(url.toString()));
  }

  /** Starts and authorizes the flow and verifies the result */
  async complete(): Promise<TokenResponse> {
    await this.start();
    const result = await this.authorize();

    expect(result).toMatchObject({ status: 200, body: { token: { access_token: expect.any(String) }}});
    return result.body.token!;
  }

  /** Calls one of the additional routes of the adapter using the cookies of the browser. */
  async post(route: '/refresh' | '/revoke' | '/introspect'): Promise<any> {
    const response = await this.page.request.post(`${this.instance.url}${route}`);
    await expectOk(response, `POST ${route}`);
    return response.json();
  }

  /** Lets the adapter call `/api/user` with its current access token, returns the status of gw2.me. */
  async getUserStatus(): Promise<number> {
    const response = await this.page.request.get(`${this.instance.url}/user`);
    await expectOk(response, 'GET /user');
    return (await response.json()).status;
  }

  private isCallback(url: string) {
    return url.startsWith(`${this.instance.redirectUri}?`);
  }

  private async finish(action: () => Promise<unknown>): Promise<CallbackResult> {
    const [response] = await Promise.all([
      this.page.waitForResponse((response) => this.isCallback(response.url())),
      action(),
    ]);

    const text = await response.text();
    try {
      return { status: response.status(), body: JSON.parse(text) };
    } catch {
      throw new Error(`/callback did not respond with JSON (${response.status()}): ${text.slice(0, 500)}`);
    }
  }
}

async function expectOk(response: APIResponse, name: string) {
  expect(response.ok(), `${name} is successful (${response.status()} ${(await response.text()).slice(0, 500)})`).toBe(true);
}
