import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import session from 'express-session';
import passport from 'passport';
import OAuth2Strategy from 'passport-oauth2';

const { GW2ME_URL, CLIENT_ID, CLIENT_SECRET, REDIRECT_URI, PORT } = process.env as Record<string, string>;

const { version } = JSON.parse(readFileSync('node_modules/passport-oauth2/package.json', 'utf-8'));

const strategy = new OAuth2Strategy({
  authorizationURL: `${GW2ME_URL}/oauth2/authorize`,
  tokenURL: `${GW2ME_URL}/api/token`,
  clientID: CLIENT_ID,
  // The library always sends the secret in the body (client_secret_post).
  // It is not set for public clients, the library then sends an empty `client_secret`.
  clientSecret: CLIENT_SECRET,
  callbackURL: REDIRECT_URI,
  scope: 'identify',
  state: true,
  pkce: true,
}, (accessToken: string, refreshToken: string | undefined, params: object, profile: object, done: Function) => {
  // `params` is the token response without the refresh token
  done(null, { token: { ...params, access_token: accessToken, refresh_token: refreshToken }, user: profile });
});

// The library does not know how to load the user, `userProfile` is supposed to be overridden.
// By default the access token is sent as query parameter.
strategy._oauth2.useAuthorizationHeaderforGET(true);
strategy.userProfile = (accessToken: string, done: Function) => {
  strategy._oauth2.get(`${GW2ME_URL}/api/user`, accessToken, (error: unknown, body: string) => {
    if(error) {
      return done(new OAuth2Strategy.InternalOAuthError('Failed to fetch /api/user', error));
    }
    done(null, JSON.parse(body));
  });
};

passport.use('gw2me', strategy);

const app = express();
app.use(session({ secret: randomBytes(32).toString('hex'), resave: false, saveUninitialized: false }));

app.get('/health', (request, response) => {
  response.json({ version });
});

app.get('/login', passport.authenticate('gw2me', { session: false }));

app.get('/callback', (request, response, next) => {
  passport.authenticate('gw2me', { session: false }, (error: unknown, result: object | false, info?: { message?: string }) => {
    if(error) {
      return next(error);
    }
    if(!result) {
      // The library handles `access_denied` as failed login instead of an error and only passes on the description
      const code = request.query.error ?? 'adapter_error';
      return response.status(400).json({ error: code, detail: String(info?.message) });
    }
    response.json(result);
  })(request, response, next);
});

app.use((error: any, request: express.Request, response: express.Response, next: express.NextFunction) => {
  console.error(error);
  // `code` is the OAuth error code of `TokenError` and `AuthorizationError`
  response.status(400).json({ error: error.code ?? 'adapter_error', detail: String(error) });
});

app.listen(Number(PORT));
