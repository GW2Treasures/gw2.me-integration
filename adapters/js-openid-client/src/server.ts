import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import * as client from 'openid-client';

const { GW2ME_URL, CLIENT_ID, CLIENT_SECRET, AUTH_METHOD, REDIRECT_URI, PORT, USE_PAR, USE_DPOP } = process.env as Record<string, string>;

const { version } = JSON.parse(readFileSync('node_modules/openid-client/package.json', 'utf-8'));

// this adapter only handles one flow at a time
let flow: { state: string, codeVerifier: string } | undefined;
let token: client.TokenEndpointResponse | undefined;

const dpopKeyPair = USE_DPOP === 'true'
  ? await client.randomDPoPKeyPair('ES256')
  : undefined;

function getClientAuth() {
  switch(AUTH_METHOD) {
    case 'client_secret_basic': return client.ClientSecretBasic(CLIENT_SECRET!);
    case 'client_secret_post': return client.ClientSecretPost(CLIENT_SECRET!);
    case 'none': return client.None();
    default: throw new Error(`Unsupported AUTH_METHOD ${AUTH_METHOD}`);
  }
}

async function discover() {
  const config = await client.discovery(new URL(GW2ME_URL!), CLIENT_ID!, undefined, getClientAuth(), {
    // use /.well-known/oauth-authorization-server
    algorithm: 'oauth2',
    // the local gw2.me uses http
    execute: [client.allowInsecureRequests],
  });

  return { config, options: { DPoP: dpopKeyPair && client.getDPoPHandle(config, dpopKeyPair) }};
}

async function login(): Promise<URL> {
  const { config, options } = await discover();

  flow = { state: client.randomState(), codeVerifier: client.randomPKCECodeVerifier() };
  token = undefined;

  const params = {
    redirect_uri: REDIRECT_URI!,
    scope: 'identify',
    state: flow.state,
    code_challenge: await client.calculatePKCECodeChallenge(flow.codeVerifier),
    code_challenge_method: 'S256',
  };

  return USE_PAR === 'true'
    ? client.buildAuthorizationUrlWithPAR(config, params, options)
    : client.buildAuthorizationUrl(config, params);
}

async function callback(url: URL) {
  if(!flow) {
    throw new Error('No flow started');
  }

  const { state, codeVerifier } = flow;
  flow = undefined;

  const { config, options } = await discover();
  token = await client.authorizationCodeGrant(config, url, { expectedState: state, pkceCodeVerifier: codeVerifier }, undefined, options);

  const user = await requestUser();
  return { token, user: await user.json() };
}

async function requestUser() {
  const { config, options } = await discover();
  return client.fetchProtectedResource(config, getToken().access_token, new URL('/api/user', GW2ME_URL), 'GET', undefined, undefined, options);
}

async function refresh() {
  const { config, options } = await discover();
  const previous = getToken();
  const refreshed = await client.refreshTokenGrant(config, previous.refresh_token!, undefined, options);

  // the authorization server can omit the refresh token if it was not rotated
  token = { ...refreshed, refresh_token: refreshed.refresh_token ?? previous.refresh_token };
  return refreshed;
}

async function revoke() {
  const { config } = await discover();
  await client.tokenRevocation(config, getToken().access_token);
  return {};
}

async function introspect() {
  const { config } = await discover();
  return client.tokenIntrospection(config, getToken().access_token);
}

/** Status of `/api/user` with the current token */
async function userStatus() {
  try {
    return { status: (await requestUser()).status };
  } catch(error) {
    if(error instanceof client.WWWAuthenticateChallengeError) {
      return { status: error.status };
    }
    throw error;
  }
}

function getToken() {
  if(!token) {
    throw new Error('No token');
  }
  return token;
}

async function getErrorCode(error: unknown): Promise<string> {
  if(error instanceof client.AuthorizationResponseError || error instanceof client.ResponseBodyError) {
    return error.error;
  }
  // `invalid_client` is sent with a `WWW-Authenticate` challenge when using client_secret_basic (RFC 6749 §5.2),
  // in this case the library doesn't parse the body, but exposes the response
  if(error instanceof client.WWWAuthenticateChallengeError) {
    return (await error.response.json()).error;
  }
  return error instanceof Error && 'code' in error ? String(error.code) : 'adapter_error';
}

const routes: Record<string, (url: URL) => Promise<unknown>> = {
  'GET /health': async () => ({ version }),
  'GET /login': login,
  'GET /callback': callback,
  'GET /user': userStatus,
  'POST /refresh': refresh,
  'POST /revoke': revoke,
  'POST /introspect': introspect,
};

createServer(async (request, response) => {
  const url = new URL(request.url!, REDIRECT_URI);
  const route = routes[`${request.method} ${url.pathname}`];

  if(!route) {
    response.writeHead(404).end();
    return;
  }

  try {
    const result = await route(url);

    if(result instanceof URL) {
      response.writeHead(302, { Location: result.toString() }).end();
    } else {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    }
  } catch(error) {
    console.error(error);
    const body = { error: await getErrorCode(error), detail: String(error) };
    response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  }
}).listen(Number(PORT));
