use std::{collections::HashMap, env, error::Error, sync::Arc};

use axum::{
    Json, Router,
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
};
use oauth2::{
    AccessToken, AuthType, AuthUrl, AuthorizationCode, ClientId, ClientSecret, CsrfToken,
    EndpointNotSet, EndpointSet, ErrorResponse, IntrospectionUrl, PkceCodeChallenge,
    PkceCodeVerifier, RedirectUrl, RequestTokenError, Scope, TokenResponse, TokenUrl,
    basic::{BasicClient, BasicTokenResponse},
    reqwest,
};
use serde_json::{Value, json};
use tokio::{net::TcpListener, sync::Mutex};

/// Client with authorization, introspection and token endpoint.
///
/// The library also supports revocation, but only if the endpoint uses https. The local gw2.me uses http.
type Client = BasicClient<EndpointSet, EndpointNotSet, EndpointSet, EndpointNotSet, EndpointSet>;

struct Adapter {
    gw2me_url: String,
    client: Client,
    http: reqwest::Client,
    // this adapter only handles one flow at a time
    flow: Mutex<Option<(CsrfToken, PkceCodeVerifier)>>,
    token: Mutex<Option<BasicTokenResponse>>,
}

struct Failure {
    code: String,
    detail: String,
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        eprintln!("{}: {}", self.code, self.detail);
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": self.code, "detail": self.detail })),
        )
            .into_response()
    }
}

impl From<Box<dyn Error>> for Failure {
    fn from(error: Box<dyn Error>) -> Self {
        Failure {
            code: "adapter_error".into(),
            detail: error.to_string(),
        }
    }
}

impl<RE: Error + 'static, T: ErrorResponse + 'static> From<RequestTokenError<RE, T>> for Failure {
    fn from(error: RequestTokenError<RE, T>) -> Self {
        let code = match &error {
            RequestTokenError::ServerResponse(response) => {
                json!(response)["error"].as_str().map(String::from)
            }
            _ => None,
        };
        Failure {
            code: code.unwrap_or("adapter_error".into()),
            detail: format!("{error:?}"),
        }
    }
}

type Result<T> = std::result::Result<T, Failure>;

fn var(name: &str) -> String {
    env::var(name).unwrap_or_else(|_| panic!("{name} is not set"))
}

fn create_client(gw2me_url: &str) -> std::result::Result<Client, Box<dyn Error>> {
    let client = BasicClient::new(ClientId::new(var("CLIENT_ID")))
        .set_auth_uri(AuthUrl::new(format!("{gw2me_url}/oauth2/authorize"))?)
        .set_token_uri(TokenUrl::new(format!("{gw2me_url}/api/token"))?)
        .set_introspection_url(IntrospectionUrl::new(format!(
            "{gw2me_url}/api/token/introspect"
        ))?)
        .set_redirect_uri(RedirectUrl::new(var("REDIRECT_URI"))?);

    Ok(match var("AUTH_METHOD").as_str() {
        "client_secret_basic" => client
            .set_client_secret(ClientSecret::new(var("CLIENT_SECRET")))
            .set_auth_type(AuthType::BasicAuth),
        "client_secret_post" => client
            .set_client_secret(ClientSecret::new(var("CLIENT_SECRET")))
            .set_auth_type(AuthType::RequestBody),
        // without a secret this only sends the client_id
        "none" => client,
        method => panic!("unsupported AUTH_METHOD {method}"),
    })
}

/// The library does not expose its version, but Cargo.lock always contains the version that was used for the build.
fn library_version() -> &'static str {
    include_str!("../Cargo.lock")
        .split("[[package]]")
        .find(|package| package.contains("name = \"oauth2\"\n"))
        .and_then(|package| package.split("version = \"").nth(1)?.split('"').next())
        .expect("Cargo.lock contains oauth2")
}

async fn health() -> Json<Value> {
    Json(json!({ "version": library_version() }))
}

async fn login(State(adapter): State<Arc<Adapter>>) -> Redirect {
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let (url, state) = adapter
        .client
        .authorize_url(CsrfToken::new_random)
        .add_scope(Scope::new("identify".into()))
        .set_pkce_challenge(challenge)
        .url();

    *adapter.flow.lock().await = Some((state, verifier));
    *adapter.token.lock().await = None;
    Redirect::to(url.as_str())
}

async fn callback(
    State(adapter): State<Arc<Adapter>>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    let param = |name: &str| query.get(name).cloned().unwrap_or_default();

    // the library does not handle the authorization response, this is up to the application
    let verifier = match adapter.flow.lock().await.take() {
        Some((state, verifier)) if *state.secret() == param("state") => verifier,
        _ => {
            return Err(Failure {
                code: "adapter_error".into(),
                detail: "state mismatch".into(),
            });
        }
    };
    if query.contains_key("error") {
        return Err(Failure {
            code: param("error"),
            detail: param("error_description"),
        });
    }

    let token = adapter
        .client
        .exchange_code(AuthorizationCode::new(param("code")))
        .set_pkce_verifier(verifier)
        .request_async(&adapter.http)
        .await?;

    let user = fetch_user(&adapter, token.access_token()).await?;
    let response = json!({ "token": token, "user": user });
    *adapter.token.lock().await = Some(token);
    Ok(Json(response))
}

async fn fetch_user(
    adapter: &Adapter,
    token: &AccessToken,
) -> std::result::Result<Value, Box<dyn Error>> {
    let response = adapter
        .http
        .get(format!("{}/api/user", adapter.gw2me_url))
        .bearer_auth(token.secret())
        .send()
        .await?;
    Ok(serde_json::from_str(
        &response.error_for_status()?.text().await?,
    )?)
}

async fn refresh(State(adapter): State<Arc<Adapter>>) -> Result<Json<Value>> {
    let mut token = adapter.token.lock().await;
    let refresh_token = token
        .as_ref()
        .and_then(|token| token.refresh_token())
        .ok_or(Failure {
            code: "adapter_error".into(),
            detail: "no refresh token".into(),
        })?;

    let refreshed = adapter
        .client
        .exchange_refresh_token(refresh_token)
        .request_async(&adapter.http)
        .await?;

    let response = json!(refreshed);
    *token = Some(refreshed);
    Ok(Json(response))
}

async fn introspect(State(adapter): State<Arc<Adapter>>) -> Result<Json<Value>> {
    let token = adapter.token.lock().await;
    let token = token.as_ref().ok_or(Failure {
        code: "adapter_error".into(),
        detail: "no token".into(),
    })?;

    let response = adapter
        .client
        .introspect(token.access_token())
        .request_async(&adapter.http)
        .await?;
    Ok(Json(json!(response)))
}

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn Error>> {
    let gw2me_url = var("GW2ME_URL");
    let adapter = Adapter {
        client: create_client(&gw2me_url)?,
        // following redirects opens the client up to SSRF vulnerabilities, see the documentation of the library
        http: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        gw2me_url,
        flow: Mutex::default(),
        token: Mutex::default(),
    };

    let app = Router::new()
        .route("/health", get(health))
        .route("/login", get(login))
        .route("/callback", get(callback))
        .route("/refresh", post(refresh))
        .route("/introspect", post(introspect))
        .with_state(Arc::new(adapter));

    axum::serve(
        TcpListener::bind(("0.0.0.0", var("PORT").parse()?)).await?,
        app,
    )
    .await?;
    Ok(())
}
