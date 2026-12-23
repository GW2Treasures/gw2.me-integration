import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Auth, type AuthConfig, raw, skipCSRFCheck } from '@auth/core';
import { OAuthCallbackError } from '@auth/core/errors';

const { GW2ME_URL, CLIENT_ID, CLIENT_SECRET, AUTH_METHOD, REDIRECT_URI, PORT } = process.env as Record<string, string>;

const { version } = JSON.parse(readFileSync('node_modules/@auth/core/package.json', 'utf-8'));

// this adapter only handles one flow at a time
let result: { token: object, user: object } | undefined;

const config: AuthConfig = {
  basePath: '/auth',
  secret: randomBytes(32).toString('hex'),
  trustHost: true,
  providers: [{
    id: 'gw2me',
    name: 'gw2.me',
    type: 'oauth',
    // Required even though all endpoints are configured: gw2.me sends `iss` (RFC 9207), which is compared to the issuer.
    // The endpoints can't be discovered, because the library only supports OpenID Connect discovery.
    issuer: GW2ME_URL,
    authorization: { url: `${GW2ME_URL}/oauth2/authorize`, params: { scope: 'identify' }},
    token: `${GW2ME_URL}/api/token`,
    userinfo: `${GW2ME_URL}/api/user`,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    client: { token_endpoint_auth_method: AUTH_METHOD },
    checks: ['pkce', 'state'],
    profile: (profile) => ({ id: profile.sub, name: profile.user.name }),
  }],
  callbacks: {
    // this is the documented way to get access to the token
    jwt({ token, account, profile }) {
      if(account && profile) {
        result = { token: account, user: profile };
      }
      return token;
    },
  },
};

/** Starts the flow like `signIn()` of the framework integrations (e.g. next-auth) */
function login(cookie: string) {
  const request = new Request(new URL('/auth/signin/gw2me', REDIRECT_URI), {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  return Auth(request, { ...config, skipCSRFCheck });
}

async function callback(url: URL, cookie: string) {
  result = undefined;

  // the library would redirect to an error page, `raw` throws the error instead
  await Auth(new Request(url, { headers: { cookie }}), { ...config, raw });

  if(!result) {
    throw new Error('Login failed');
  }
  return Response.json(result);
}

/** The errors of the library are generic, the OAuth error is only available as cause */
async function getErrorCode(error: any, url: URL): Promise<string> {
  // The library loses the error code of the authorization response, it is only part of the debug log
  if(error instanceof OAuthCallbackError) {
    return url.searchParams.get('error') ?? 'adapter_error';
  }

  // error of the token endpoint, thrown by oauth4webapi
  const cause = error.cause?.err;
  if(typeof cause?.error === 'string') {
    return cause.error;
  }
  // `invalid_client` is sent with a `WWW-Authenticate` challenge when using client_secret_basic (RFC 6749 §5.2),
  // in this case the body is not parsed
  if(cause?.response instanceof Response) {
    return (await cause.response.json()).error;
  }

  return 'adapter_error';
}

async function handle(method: string, url: URL, cookie: string): Promise<Response> {
  try {
    switch(`${method} ${url.pathname}`) {
      case 'GET /health': return Response.json({ version });
      case 'GET /login': return await login(cookie);
      case 'GET /auth/callback/gw2me': return await callback(url, cookie);
      default: return new Response(null, { status: 404 });
    }
  } catch(error) {
    console.error(error);
    return Response.json({ error: await getErrorCode(error, url), detail: String(error) }, { status: 400 });
  }
}

createServer(async (request, response) => {
  const result = await handle(request.method!, new URL(request.url!, REDIRECT_URI), request.headers.cookie ?? '');
  response.writeHead(result.status, [...result.headers].flat()).end(await result.text());
}).listen(Number(PORT));
