require "json"
require "omniauth-oauth2"
require "securerandom"
require "sinatra"

AUTH_SCHEME = {
  "client_secret_basic" => :basic_auth,
  "client_secret_post" => :request_body,
  # there is no explicit scheme for public clients, but without a secret this only sends the client_id
  "none" => :request_body,
}.fetch(ENV.fetch("AUTH_METHOD"))

# The library is abstract, every provider is supposed to be a subclass
class Gw2me < OmniAuth::Strategies::OAuth2
  option :name, "gw2me"
  option :client_options, {
    site: ENV.fetch("GW2ME_URL"),
    authorize_url: "/oauth2/authorize",
    token_url: "/api/token",
    auth_scheme: AUTH_SCHEME,
  }
  option :pkce, true

  uid { raw_info["sub"] }
  info { { name: raw_info["user"]["name"] } }
  extra { { raw_info: raw_info } }

  def raw_info
    @raw_info ||= access_token.get("/api/user").parsed
  end
end

set :bind, "0.0.0.0"
set :port, ENV.fetch("PORT")
set :show_exceptions, false
set :raise_errors, false
# Sinatra blocks JSON responses if the previous page was a different origin, which is always the case for /callback
set :protection, except: :json_csrf

# the library stores the state and the PKCE verifier in the session
enable :sessions
set :session_secret, SecureRandom.hex(64)

REDIRECT_URI = URI(ENV.fetch("REDIRECT_URI"))

# otherwise the redirect URI is based on the `Host` header, which is not recommended
OmniAuth.config.full_host = REDIRECT_URI.origin

# By default the login has to be started with a POST request to prevent CSRF, but the runner opens /login in the browser
OmniAuth.config.allowed_request_methods = [:get]
OmniAuth.config.silence_get_warning = true

# By default this redirects to /auth/failure with a generic message, the OAuth error is only available here
OmniAuth.config.on_failure = proc do |env|
  error = env["omniauth.error"]
  code = case error
    when OAuth2::Error then error.code # token endpoint
    when OmniAuth::Strategies::OAuth2::CallbackError then error.error # authorization response
  end

  [400, { "content-type" => "application/json" }, [{ error: code || "adapter_error", detail: error&.message }.to_json]]
end

use OmniAuth::Builder do
  provider Gw2me, ENV.fetch("CLIENT_ID"), ENV["CLIENT_SECRET"],
    scope: "identify",
    # the defaults are /auth/gw2me and /auth/gw2me/callback
    request_path: "/login",
    callback_path: REDIRECT_URI.path
end

before { content_type :json }

get "/health" do
  { version: OmniAuth::OAuth2::VERSION }.to_json
end

# only called after a successful login
get "/callback" do
  # `omniauth.auth` contains the tokens too, but not the `token_type`
  token = env["omniauth.strategy"].access_token

  { token: token.to_hash, user: env["omniauth.auth"].extra.raw_info }.to_json
end

error do |error|
  logger.error(error)
  halt 500, { error: "adapter_error", detail: error.message }.to_json
end
