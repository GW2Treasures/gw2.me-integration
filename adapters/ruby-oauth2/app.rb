require "base64"
require "digest"
require "json"
require "oauth2"
require "securerandom"
require "sinatra"

GW2ME_URL = ENV.fetch("GW2ME_URL")
REDIRECT_URI = ENV.fetch("REDIRECT_URI")

AUTH_SCHEME = {
  "client_secret_basic" => :basic_auth,
  "client_secret_post" => :request_body,
  # there is no explicit scheme for public clients, but without a secret this only sends the client_id
  "none" => :request_body,
}.fetch(ENV.fetch("AUTH_METHOD"))

CLIENT = OAuth2::Client.new(
  ENV.fetch("CLIENT_ID"),
  ENV["CLIENT_SECRET"],
  site: GW2ME_URL,
  authorize_url: "/oauth2/authorize",
  token_url: "/api/token",
  revoke_url: "/api/token/revoke",
  auth_scheme: AUTH_SCHEME,
)

# this adapter only handles one flow at a time
flow = nil
token = nil

set :bind, "0.0.0.0"
set :port, ENV.fetch("PORT")
set :show_exceptions, false
set :raise_errors, false
# Sinatra blocks JSON responses if the previous page was a different origin, which is always the case for /callback
set :protection, except: :json_csrf

before { content_type :json }

get "/health" do
  { version: OAuth2::VERSION }.to_json
end

get "/login" do
  # the library passes on the PKCE parameters, but does not generate them
  flow = { state: SecureRandom.urlsafe_base64(32), code_verifier: SecureRandom.urlsafe_base64(32) }
  token = nil

  redirect CLIENT.auth_code.authorize_url(
    redirect_uri: REDIRECT_URI,
    scope: "identify",
    state: flow[:state],
    code_challenge: Base64.urlsafe_encode64(Digest::SHA256.digest(flow[:code_verifier]), padding: false),
    code_challenge_method: "S256",
  )
end

get "/callback" do
  # the library does not handle the authorization response, this is up to the application
  current, flow = flow, nil
  raise "state mismatch" if current.nil? || params["state"] != current[:state]

  if params["error"]
    halt 400, { error: params["error"], detail: params["error_description"] }.to_json
  end

  token = CLIENT.auth_code.get_token(params["code"], redirect_uri: REDIRECT_URI, code_verifier: current[:code_verifier])
  user = token.get("/api/user").parsed

  { token: token.to_hash, user: user }.to_json
end

post "/refresh" do
  token = token.refresh
  token.to_hash.to_json
end

post "/revoke" do
  # By default the library sends the token as query parameter, but RFC 7009 §2.1 requires it to be in the body.
  # gw2.me rejects requests without a body.
  token.revoke(token_type_hint: :access_token, token_method: :post)
  {}.to_json
end

error OAuth2::Error do |error|
  logger.error(error)
  halt 400, { error: error.code, detail: error.message }.to_json
end

error do |error|
  logger.error(error)
  halt 500, { error: "adapter_error", detail: error.message }.to_json
end
