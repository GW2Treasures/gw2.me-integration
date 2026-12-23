import os
from importlib.metadata import version

from flask import Flask, jsonify, redirect, request
from oauthlib.oauth2 import OAuth2Error
from requests.auth import HTTPBasicAuth
from requests_oauthlib import OAuth2Session

GW2ME_URL = os.environ["GW2ME_URL"]
TOKEN_URL = f"{GW2ME_URL}/api/token"
CLIENT_ID = os.environ["CLIENT_ID"]
CLIENT_SECRET = os.environ.get("CLIENT_SECRET")
AUTH_METHOD = os.environ["AUTH_METHOD"]

# the local gw2.me uses http
os.environ["OAUTHLIB_INSECURE_TRANSPORT"] = "1"

app = Flask(__name__)

# this adapter only handles one flow at a time
current = {}


@app.get("/health")
def health():
    return {"version": version("requests-oauthlib")}


@app.get("/login")
def login():
    # the session also stores the state and code verifier
    gw2me = OAuth2Session(
        CLIENT_ID,
        redirect_uri=os.environ["REDIRECT_URI"],
        scope=["identify"],
        pkce="S256",
    )
    current["session"] = gw2me
    url, _ = gw2me.authorization_url(f"{GW2ME_URL}/oauth2/authorize")
    return redirect(url)


@app.get("/callback")
def callback():
    gw2me = current["session"]

    match AUTH_METHOD:
        case "client_secret_basic":
            client_auth = {"auth": HTTPBasicAuth(CLIENT_ID, CLIENT_SECRET)}
        case "client_secret_post":
            client_auth = {"include_client_id": True, "client_secret": CLIENT_SECRET}
        case "none":
            client_auth = {"include_client_id": True}

    token = gw2me.fetch_token(TOKEN_URL, authorization_response=request.url, **client_auth)
    user = gw2me.get(f"{GW2ME_URL}/api/user")
    user.raise_for_status()
    return jsonify(token=token, user=user.json())


@app.post("/refresh")
def refresh():
    # other than `fetch_token`, additional arguments are added to the body
    match AUTH_METHOD:
        case "client_secret_basic":
            client_auth = {"auth": HTTPBasicAuth(CLIENT_ID, CLIENT_SECRET)}
        case "client_secret_post":
            client_auth = {"client_id": CLIENT_ID, "client_secret": CLIENT_SECRET}
        case "none":
            client_auth = {"client_id": CLIENT_ID}

    return jsonify(current["session"].refresh_token(TOKEN_URL, **client_auth))


@app.errorhandler(OAuth2Error)
def handle_oauth_error(error):
    app.logger.exception(error)
    return {"error": error.error, "detail": error.description}, 400


@app.errorhandler(Exception)
def handle_error(error):
    app.logger.exception(error)
    return {"error": "adapter_error", "detail": repr(error)}, 500


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ["PORT"]))
