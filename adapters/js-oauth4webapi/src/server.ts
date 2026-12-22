import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import * as oauth from 'oauth4webapi';

const { GW2ME_URL, CLIENT_ID, CLIENT_SECRET, AUTH_METHOD, REDIRECT_URI, PORT, USE_PAR, USE_DPOP } = process.env as Record<string, string>;

const { version } = JSON.parse(readFileSync('node_modules/oauth4webapi/package.json', 'utf-8'));

const issuer = new URL(GW2ME_URL!);
const client: oauth.Client = { client_id: CLIENT_ID! };
const clientAuth = getClientAuth();

// the local gw2.me uses http
const http = { [oauth.allowInsecureRequests]: true };

// this adapter only handles one flow at a time
let flow: { state: string, codeVerifier: string } | undefined;
let token: oauth.TokenEndpointResponse | undefined;

const DPoP = USE_DPOP === 'true'
  ? oauth.DPoP(client, await oauth.generateKeyPair('ES256'))
  : undefined;

function getClientAuth() {
  switch(AUTH_METHOD) {
    case 'client_secret_basic': return oauth.ClientSecretBasic(CLIENT_SECRET!);
    case 'client_secret_post': return oauth.ClientSecretPost(CLIENT_SECRET!);
    case 'none': return oauth.None();
    default: throw new Error(`Unsupported AUTH_METHOD ${AUTH_METHOD}`);
  }
}

async function discover() {
  const response = await oauth.discoveryRequest(issuer, { ...http, algorithm: 'oauth2' });
  return oauth.processDiscoveryResponse(issuer, response);
}

async function login(): Promise<URL> {
  const as = await discover();

  flow = { state: oauth.generateRandomState(), codeVerifier: oauth.generateRandomCodeVerifier() };
  token = undefined;

  const params = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI!,
    response_type: 'code',
    scope: 'identify',
    state: flow.state,
    code_challenge: await oauth.calculatePKCECodeChallenge(flow.codeVerifier),
    code_challenge_method: 'S256',
  });

  const url = new URL(as.authorization_endpoint!);

  if(USE_PAR === 'true') {
    const response = await oauth.pushedAuthorizationRequest(as, client, clientAuth, params, { ...http, DPoP });
    const { request_uri } = await oauth.processPushedAuthorizationResponse(as, client, response);
    url.search = new URLSearchParams({ client_id: client.client_id, request_uri }).toString();
  } else {
    url.search = params.toString();
  }

  return url;
}

async function callback(url: URL) {
  if(!flow) {
    throw new Error('No flow started');
  }

  const { state, codeVerifier } = flow;
  flow = undefined;

  const as = await discover();
  const params = oauth.validateAuthResponse(as, client, url, state);
  const response = await oauth.authorizationCodeGrantRequest(as, client, clientAuth, params, REDIRECT_URI!, codeVerifier, { ...http, DPoP });
  token = await oauth.processAuthorizationCodeResponse(as, client, response);

  const user = await requestUser();
  return { token, user: await user.json() };
}

function requestUser() {
  return oauth.protectedResourceRequest(getToken().access_token, 'GET', new URL('/api/user', issuer), undefined, undefined, { ...http, DPoP });
}

async function refresh() {
  const as = await discover();
  const previous = getToken();
  const response = await oauth.refreshTokenGrantRequest(as, client, clientAuth, previous.refresh_token!, { ...http, DPoP });
  const refreshed = await oauth.processRefreshTokenResponse(as, client, response);

  // the authorization server can omit the refresh token if it was not rotated
  token = { ...refreshed, refresh_token: refreshed.refresh_token ?? previous.refresh_token };
  return refreshed;
}

async function revoke() {
  const response = await oauth.revocationRequest(await discover(), client, clientAuth, getToken().access_token, http);
  await oauth.processRevocationResponse(response);
  return {};
}

async function introspect() {
  const as = await discover();
  const response = await oauth.introspectionRequest(as, client, clientAuth, getToken().access_token, http);
  return oauth.processIntrospectionResponse(as, client, response);
}

/** Status of `/api/user` with the current token */
async function userStatus() {
  try {
    return { status: (await requestUser()).status };
  } catch(error) {
    if(error instanceof oauth.WWWAuthenticateChallengeError) {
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
  if(error instanceof oauth.AuthorizationResponseError || error instanceof oauth.ResponseBodyError) {
    return error.error;
  }
  // `invalid_client` is sent with a `WWW-Authenticate` challenge when using client_secret_basic (RFC 6749 §5.2),
  // in this case the library doesn't parse the body, but exposes the response
  if(error instanceof oauth.WWWAuthenticateChallengeError) {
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
