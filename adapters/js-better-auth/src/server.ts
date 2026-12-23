import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { betterAuth } from 'better-auth';
import { genericOAuth } from 'better-auth/plugins';

const { GW2ME_URL, CLIENT_ID, CLIENT_SECRET, AUTH_METHOD, REDIRECT_URI, PORT } = process.env as Record<string, string>;

const { version } = JSON.parse(readFileSync('node_modules/better-auth/package.json', 'utf-8'));

// this adapter only handles one flow at a time
let result: { token: object, user: object } | undefined;
let tokenError: { error?: string } | undefined;

// Without a database the library is stateless and stores the session and the tokens in cookies
const auth = betterAuth({
  baseURL: new URL(REDIRECT_URI).origin,
  secret: randomBytes(32).toString('hex'),
  plugins: [genericOAuth({
    config: [{
      providerId: 'gw2me',
      discoveryUrl: `${GW2ME_URL}/.well-known/oauth-authorization-server`,
      // not part of the metadata of gw2.me
      userInfoUrl: `${GW2ME_URL}/api/user`,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      tokenEndpointAuth: { method: AUTH_METHOD as 'client_secret_basic' | 'client_secret_post' | 'none' },
      scopes: ['identify'],
      // The default is `id`, which gw2.me only returns as part of `user`.
      // This is also the only callback with access to the original token response, the API of the library omits `token_type`.
      accountSubject({ tokens, profile }) {
        result = { token: tokens.raw!, user: profile };
        return profile.sub!;
      },
      // The library requires an email, but gw2.me only returns it with the scope `email`.
      // Creating a placeholder is the documented solution.
      mapProfileToUser: (profile) => ({
        name: (profile.user as { name: string }).name,
        email: `${profile.sub}@gw2me.invalid`,
      }),
    }],
  })],
  logger: {
    // The library replaces all errors of the token endpoint with `invalid_code`, the OAuth error is only logged
    log(level, message, ...args) {
      console.log(level, message, ...args);
      if(message === 'Failed to validate authorization code') {
        tokenError = args[0] as typeof tokenError;
      }
    },
  },
});

/** Starts the flow like `signIn.social()` of the client, which then redirects to the returned URL */
async function login() {
  const { headers, response } = await auth.api.signInSocial({
    body: { provider: 'gw2me', callbackURL: '/' },
    returnHeaders: true,
  });
  return new Response(null, { status: 302, headers: [['location', response.url!], ...getCookies(headers)] });
}

async function callback(request: Request) {
  result = undefined;
  tokenError = undefined;

  // the library always responds with a redirect, either to `callbackURL` or to an error page
  const { headers } = await auth.handler(request);
  const location = new URL(headers.get('location')!, REDIRECT_URI);
  const error = location.searchParams.get('error');

  if(error) {
    return Response.json({ error: tokenError?.error ?? error, detail: location.search }, { status: 400 });
  }
  if(!result) {
    throw new Error('Login failed');
  }
  return Response.json(result, { headers: getCookies(headers) });
}

async function refresh(request: Request) {
  const { headers, response } = await auth.api.refreshToken({
    // selects the account stored in the cookie, there is no database
    body: { useAccountCookie: true },
    headers: request.headers,
    returnHeaders: true,
  });
  // the library does not return the `token_type`
  return Response.json(
    { access_token: response.accessToken, refresh_token: response.refreshToken, scope: response.scope },
    { headers: getCookies(headers) }
  );
}

function getCookies(headers: Headers): [string, string][] {
  return headers.getSetCookie().map((cookie) => ['set-cookie', cookie]);
}

async function handle(request: Request): Promise<Response> {
  try {
    switch(`${request.method} ${new URL(request.url).pathname}`) {
      case 'GET /health': return Response.json({ version });
      case 'GET /login': return await login();
      case 'GET /api/auth/callback/gw2me': return await callback(request);
      case 'POST /refresh': return await refresh(request);
      default: return new Response(null, { status: 404 });
    }
  } catch(error) {
    console.error(error);
    return Response.json({ error: 'adapter_error', detail: String(error) }, { status: 500 });
  }
}

createServer(async (request, response) => {
  const result = await handle(new Request(new URL(request.url!, REDIRECT_URI), {
    method: request.method,
    headers: { cookie: request.headers.cookie ?? '' },
  }));
  response.writeHead(result.status, [...result.headers].flat()).end(await result.text());
}).listen(Number(PORT));
