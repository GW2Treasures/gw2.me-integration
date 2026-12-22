import os
import secrets
from importlib.metadata import version

from authlib.integrations.base_client import OAuthError
from authlib.integrations.flask_client import OAuth
from flask import Flask, jsonify

GW2ME_URL = os.environ["GW2ME_URL"]

app = Flask(__name__)
app.secret_key = secrets.token_hex()

oauth = OAuth(app)
gw2me = oauth.register(
    name="gw2me",
    client_id=os.environ["CLIENT_ID"],
    client_secret=os.environ.get("CLIENT_SECRET"),
    server_metadata_url=f"{GW2ME_URL}/.well-known/oauth-authorization-server",
    api_base_url=GW2ME_URL,
    client_kwargs={
        "scope": "identify",
        "code_challenge_method": "S256",
        "token_endpoint_auth_method": os.environ["AUTH_METHOD"],
    },
)

# this adapter only handles one flow at a time
current = {}


def session():
    """The OAuth2Session of the registered client. The Flask integration has no API for refresh, revocation
    and introspection, these are only available on the session."""
    metadata = gw2me.load_server_metadata()
    client = gw2me._get_oauth_client()
    client.token = current["token"]
    return client, metadata


@app.get("/health")
def health():
    return {"version": version("authlib")}


@app.get("/login")
def login():
    current.clear()
    return gw2me.authorize_redirect(os.environ["REDIRECT_URI"])


@app.get("/callback")
def callback():
    token = gw2me.authorize_access_token()
    current["token"] = token
    user = gw2me.get("/api/user", token=token)
    user.raise_for_status()
    return jsonify(token=token, user=user.json())


@app.post("/refresh")
def refresh():
    client, metadata = session()
    current["token"] = client.refresh_token(metadata["token_endpoint"])
    return jsonify(current["token"])


@app.post("/revoke")
def revoke():
    client, metadata = session()
    client.revoke_token(
        metadata["revocation_endpoint"],
        token=current["token"]["access_token"],
        token_type_hint="access_token",
    ).raise_for_status()
    return {}


@app.post("/introspect")
def introspect():
    client, metadata = session()
    response = client.introspect_token(
        metadata["introspection_endpoint"],
        token=current["token"]["access_token"],
        token_type_hint="access_token",
    )
    response.raise_for_status()
    return response.json()


@app.errorhandler(OAuthError)
def handle_oauth_error(error):
    app.logger.exception(error)
    return {"error": error.error, "detail": error.description}, 400


@app.errorhandler(Exception)
def handle_error(error):
    app.logger.exception(error)
    return {"error": "adapter_error", "detail": repr(error)}, 500


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ["PORT"]))
