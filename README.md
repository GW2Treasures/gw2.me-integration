# gw2.me-integration

Tests [gw2.me](https://github.com/GW2Treasures/gw2.me) with common OAuth 2.0 client libraries, to catch

- changes in gw2.me that break a library, and
- releases of a library that stop working with gw2.me.

Every library is used by a small web server, called *adapter*. The runner starts gw2.me locally, opens every adapter in a
browser and goes through the real login (using a passkey) and consent screen.

| Adapter | Library | Auth methods | Also tested |
|---|---|---|---|
| `dotnet-aspnetcore` | [ASP.NET Core OAuth](https://learn.microsoft.com/dotnet/api/microsoft.aspnetcore.authentication.oauth) | post | |
| `dotnet-openiddict` | [OpenIddict Client](https://documentation.openiddict.com/) (ASP.NET Core) | basic, post, none | refresh, revoke, introspect, PAR, `iss` |
| `go-oauth2` | [golang.org/x/oauth2](https://pkg.go.dev/golang.org/x/oauth2) | basic, post, none | refresh |
| `java-spring-security` | [Spring Security OAuth2 Client](https://docs.spring.io/spring-security/reference/servlet/oauth2/client/index.html) | basic, post, none | discovery, refresh |
| `js-authjs` | [Auth.js](https://authjs.dev/) (`@auth/core`, used by NextAuth.js 5) | basic, post, none | |
| `js-better-auth` | [Better Auth](https://better-auth.com/) (Generic OAuth plugin) | basic, post, none | discovery, refresh |
| `js-oauth4webapi` | [oauth4webapi](https://github.com/panva/oauth4webapi) | basic, post, none | discovery, refresh, revoke, introspect, PAR, DPoP, `iss` |
| `js-openid-client` | [openid-client](https://github.com/panva/openid-client) | basic, post, none | discovery, refresh, revoke, introspect, PAR, DPoP, `iss` |
| `js-passport` | [passport-oauth2](https://www.passportjs.org/packages/passport-oauth2/) (Express) | post, none | |
| `php-league` | [league/oauth2-client](https://oauth2-client.thephpleague.com/) | basic, post, none | refresh |
| `python-authlib` | [Authlib](https://authlib.org/) (Flask) | basic, post, none | discovery, refresh, revoke, introspect |
| `python-requests-oauthlib` | [Requests-OAuthlib](https://requests-oauthlib.readthedocs.io/) (Flask) | basic, post, none | refresh |
| `ruby-oauth2` | [oauth2](https://github.com/ruby-oauth/oauth2) (Sinatra) | basic, post, none | refresh, revoke |
| `ruby-omniauth-oauth2` | [omniauth-oauth2](https://github.com/omniauth/omniauth-oauth2) (Sinatra) | basic, post, none | |
| `rust-oauth2` | [oauth2](https://docs.rs/oauth2) (axum) | basic, post, none | refresh, introspect |

All adapters use PKCE and test the error cases (canceled by the user, reused code, wrong client secret).

## Running the tests

Requires Docker, Node.js 26 and pnpm. Nothing else has to be installed, the browser and all adapters run in containers.

```sh
pnpm install
pnpm test
```

The results are summarized per adapter at the end. To find out why a test failed:

- `pnpm report` opens the report of the last run at http://localhost:9323. Failed tests include a screenshot and a trace
  with every step, request and response of the browser.
- `runner/test-results/logs/` contains the logs of every adapter instance and gw2.me (`web.log`). Requests from an adapter
  to gw2.me are not part of the trace, so look there for errors of the library or the token endpoint.

| Environment variable | Default | |
|---|---|---|
| `ADAPTERS` | all | Comma separated names of the adapters to test, e.g. `ADAPTERS=go-oauth2,python-authlib` |
| `IMAGE_VERSION` | `latest` | Tag of the gw2.me images |
| `IMAGE_PULL_POLICY` | `always` | Use `never` to test locally built gw2.me images |
| `WORKERS` | `2` | Number of adapter instances tested in parallel. Every worker needs about 1 GB of memory |
| `KEEP_STACK` | | Set to `1` for debugging: gw2.me (http://localhost:4100) and the adapters (4102 and up, see `.generated/env/`) are available on the host and keep running afterwards. Stop them with `pnpm stack:down` |

Arguments are passed to Playwright, e.g. `pnpm --filter runner exec playwright test --grep refresh`.

## How it works

1. `stack/compose.yml` starts Postgres, the migrations and gw2.me with an empty database.
2. The adapters are built, one after another.
3. The matrix is created from the `capabilities.json` of all adapters. Every combination of adapter and auth method is an
   *instance* with its own container, port, and application and client in gw2.me. There are additional instances for PAR,
   DPoP and an invalid client secret.
4. The seed step (`runner/src/seed.ts`) writes the applications to the database and the credentials to `.generated/env/<instance>.env`.
5. The tests in `runner/tests/` start one instance at a time per worker. Every test registers a new gw2.me user, so the
   consent screen is always shown and tests don't depend on each other.

### Networking

All containers share the network namespace of gw2.me (`network_mode: service:web`). `http://localhost:4100` is therefore
gw2.me for the browser and all adapters. This is required because gw2.me derives the issuer, all endpoints and
the WebAuthn origin from `BASE_URL`, and passkeys only work on `localhost` or with HTTPS.

A shared hostname like `gw2me.localhost` doesn't work everywhere: libcurl (used by PHP) always resolves `*.localhost` to
the loopback address and ignores the DNS of Docker.

Because of this, ports have to be unique across all containers. They are not published, so the tests can't conflict with
anything running on the host. The runner only connects to the browser and Postgres, using random ports, and sends its own
requests to gw2.me and the adapters from the browser container (`page.request`).

## Adding an adapter

Create `adapters/<language>-<library>/` with the source, a lockfile, a `Dockerfile` and a `capabilities.json`.
There is nothing to register: the runner, the seed step and CI use every directory that contains a `capabilities.json`.

```sh
ADAPTERS=<language>-<library> pnpm test
```

- Add it to the table at the top of this file, which is sorted by name.
- Use the library the way its documentation recommends, and keep everything else as simple as possible.
- Don't work around incompatibilities silently, finding them is the purpose of this repository.
- Pin exact versions, so Renovate creates one PR per library update.
- Store the state in memory, one instance only handles one flow at a time.

### Environment variables

The adapter is configured only with environment variables:

| Variable | |
|---|---|
| `GW2ME_URL` | Base URL and issuer of gw2.me |
| `CLIENT_ID` | |
| `CLIENT_SECRET` | Not set if `AUTH_METHOD` is `none` |
| `AUTH_METHOD` | `client_secret_basic`, `client_secret_post` or `none` |
| `REDIRECT_URI` | URL of `/callback`, or `callback_path` if it is set |
| `PORT` | Port to listen on, on all interfaces (`0.0.0.0`) |
| `USE_PAR` | `true` if the authorization request has to be pushed. Only if `par` is supported |
| `USE_DPOP` | `true` if DPoP has to be used. Only if `dpop` is supported |

### Routes

| Route | |
|---|---|
| `GET /health` | Responds with `{ "version": "<version of the library>" }`. Read the version at runtime, so it is always correct |
| `GET /login` | Starts the flow with the scope `identify` and redirects to gw2.me |
| `GET /callback` | Lets the library handle the callback. Responds with `{ "token": <token response>, "user": <response of /api/user> }` |
| `POST /refresh` | Refreshes the token and responds with the new token response. Only if `refresh` is supported |
| `POST /revoke` | Revokes the access token, responds with any JSON. Only if `revoke` is supported |
| `POST /introspect` | Introspects the access token and responds with the result. Only if `introspect` is supported |
| `GET /user` | Requests `/api/user` with the current token and responds with `{ "status": <HTTP status of gw2.me> }`. Only if `dpop` is supported, because the runner can't use DPoP bound tokens itself |

`token` needs at least `access_token`, `token_type` and, if there is one, `refresh_token`.

Errors are returned with a status of 400 or higher as `{ "error": "<code>", "detail": "<message>" }`. `error` has to be the
OAuth error code, such as `access_denied`, `invalid_grant` or `invalid_client`.

### `capabilities.json`

```json
{
  "library": "authlib",
  "language": "python",
  "auth_methods": ["client_secret_basic", "client_secret_post", "none"],
  "pkce": true,
  "discovery": true,
  "refresh": true,
  "revoke": true,
  "introspect": true,
  "par": false,
  "dpop": false,
  "iss_check": false
}
```

All keys are required, except `callback_path`. Only set a feature to `true` if the library itself supports it.

- `callback_path`: replaces `/callback`. Only use this if the library doesn't support a custom path for the redirect URI.
- `pkce` is required for the auth method `none`.
- `discovery`: the library reads `/.well-known/oauth-authorization-server`. This is informational, there is no separate test.
- `iss_check`: the library rejects a callback with a wrong or missing `iss` parameter (RFC 9207).

## CI

The [workflow](.github/workflows/integration.yml) runs every night, for every push to `main` and for every PR using the
`latest` images. Every adapter is a separate job. Traces and logs are uploaded as artifacts if a job fails.

### Triggering from gw2.me

To test other images, start the workflow manually with the input `image_version`, or send a `repository_dispatch` event:

```http
POST https://api.github.com/repos/GW2Treasures/gw2.me-integration/dispatches

{
  "event_type": "gw2me-image",
  "client_payload": { "image_version": "ci-run-<run id>" }
}
```

`image_version` has to be a tag that exists for both `ghcr.io/gw2treasures/gw2.me/web` and `.../database-migration`.
gw2.me's CI already pushes `ci-run-${{ github.run_id }}` in its `docker` job, so a job with `needs: docker` can send:

```sh
gh api repos/GW2Treasures/gw2.me-integration/dispatches \
  -f event_type=gw2me-image \
  -f "client_payload[image_version]=ci-run-$GITHUB_RUN_ID"
```

The `GITHUB_TOKEN` of gw2.me can't access this repository. This needs the token of a GitHub App or a fine-grained personal
access token with the permission "Contents: write" for `gw2.me-integration`.
The event always uses the workflow on `main` and doesn't report the result back to gw2.me.

## License

[MIT](LICENSE)
