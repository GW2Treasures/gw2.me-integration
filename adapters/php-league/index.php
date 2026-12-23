<?php

declare(strict_types=1);

use Composer\InstalledVersions;
use League\OAuth2\Client\OptionProvider\HttpBasicAuthOptionProvider;
use League\OAuth2\Client\OptionProvider\PostAuthOptionProvider;
use League\OAuth2\Client\Provider\Exception\IdentityProviderException;
use League\OAuth2\Client\Provider\GenericProvider;
use League\OAuth2\Client\Token\AccessTokenInterface;

require __DIR__ . '/vendor/autoload.php';

function provider(): GenericProvider
{
    $gw2me = getenv('GW2ME_URL');

    return new GenericProvider([
        'clientId' => getenv('CLIENT_ID'),
        // null for public clients, the parameter is then not sent
        'clientSecret' => getenv('CLIENT_SECRET') ?: null,
        'redirectUri' => getenv('REDIRECT_URI'),
        'urlAuthorize' => "$gw2me/oauth2/authorize",
        'urlAccessToken' => "$gw2me/api/token",
        'urlResourceOwnerDetails' => "$gw2me/api/user",
        'scopes' => ['identify'],
        'pkceMethod' => GenericProvider::PKCE_METHOD_S256,
    ], [
        'optionProvider' => match (getenv('AUTH_METHOD')) {
            'client_secret_basic' => new HttpBasicAuthOptionProvider(),
            'client_secret_post', 'none' => new PostAuthOptionProvider(),
        },
    ]);
}

function respond(int $status, mixed $body): void
{
    http_response_code($status);
    header('Content-Type: application/json');
    echo json_encode($body, JSON_THROW_ON_ERROR);
}

function login(): void
{
    $provider = provider();
    $url = $provider->getAuthorizationUrl();

    $_SESSION = ['state' => $provider->getState(), 'pkce' => $provider->getPkceCode()];
    header("Location: $url", true, 302);
}

function callback(): void
{
    // the library does not handle the authorization response, this is up to the application
    ['state' => $state, 'pkce' => $pkce] = $_SESSION;
    $_SESSION = [];

    if (!is_string($_GET['state'] ?? null) || !hash_equals($state, $_GET['state'])) {
        throw new RuntimeException('state mismatch');
    }

    if (isset($_GET['error'])) {
        respond(400, ['error' => $_GET['error'], 'detail' => $_GET['error_description'] ?? '']);
        return;
    }

    $provider = provider();
    $provider->setPkceCode($pkce);

    $token = $provider->getAccessToken('authorization_code', ['code' => $_GET['code']]);
    $_SESSION['token'] = $token;

    respond(200, ['token' => $token, 'user' => $provider->getResourceOwner($token)->toArray()]);
}

function refresh(): void
{
    /** @var AccessTokenInterface $previous */
    $previous = $_SESSION['token'];
    $token = provider()->getAccessToken('refresh_token', ['refresh_token' => $previous->getRefreshToken()]);

    $_SESSION['token'] = $token;
    respond(200, $token);
}

// PHP does not keep any state between requests, so this uses a session instead of a variable
session_start();

try {
    match ($_SERVER['REQUEST_METHOD'] . ' ' . parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH)) {
        'GET /health' => respond(200, ['version' => InstalledVersions::getPrettyVersion('league/oauth2-client')]),
        'GET /login' => login(),
        'GET /callback' => callback(),
        'POST /refresh' => refresh(),
        default => http_response_code(404),
    };
} catch (IdentityProviderException $exception) {
    error_log((string) $exception);
    respond(400, ['error' => $exception->getResponseBody()['error'] ?? 'adapter_error', 'detail' => $exception->getMessage()]);
} catch (Throwable $exception) {
    error_log((string) $exception);
    respond(500, ['error' => 'adapter_error', 'detail' => $exception->getMessage()]);
}
