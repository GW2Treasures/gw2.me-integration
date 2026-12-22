using System.Net.Http.Headers;
using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Diagnostics;
using OpenIddict.Client;
using OpenIddict.Client.AspNetCore;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;
using static OpenIddict.Abstractions.OpenIddictExceptions;
using static OpenIddict.Client.OpenIddictClientModels;

var gw2meUrl = Env("GW2ME_URL");
var authMethod = Env("AUTH_METHOD");

// this adapter only handles one flow at a time
string? accessToken = null;
string? refreshToken = null;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls($"http://0.0.0.0:{Env("PORT")}");
builder.Services.AddHttpClient();

builder.Services.AddOpenIddict().AddClient(options =>
{
    options.AllowAuthorizationCodeFlow().AllowRefreshTokenFlow();

    // used to protect the state
    options.AddEphemeralEncryptionKey().AddEphemeralSigningKey();
    // would require a database
    options.DisableTokenStorage();

    options.UseSystemNetHttp();
    options.UseAspNetCore()
        .EnableRedirectionEndpointPassthrough()
        .EnableErrorPassthrough()
        // this adapter uses http
        .DisableTransportSecurityRequirement();

    options.AddRegistration(new OpenIddictClientRegistration
    {
        Issuer = new Uri(gw2meUrl),
        // Discovery only works with OpenID Connect servers: the library requires `jwks_uri`, which gw2.me doesn't have
        Configuration = new OpenIddictConfiguration
        {
            AuthorizationEndpoint = new Uri($"{gw2meUrl}/oauth2/authorize"),
            PushedAuthorizationEndpoint = new Uri($"{gw2meUrl}/oauth2/par"),
            TokenEndpoint = new Uri($"{gw2meUrl}/api/token"),
            RevocationEndpoint = new Uri($"{gw2meUrl}/api/token/revoke"),
            IntrospectionEndpoint = new Uri($"{gw2meUrl}/api/token/introspect"),
            GrantTypesSupported = { GrantTypes.AuthorizationCode, GrantTypes.RefreshToken },
            ResponseTypesSupported = { ResponseTypes.Code },
            ResponseModesSupported = { ResponseModes.Query },
            PushedAuthorizationEndpointAuthMethodsSupported = { authMethod },
            TokenEndpointAuthMethodsSupported = { authMethod },
            RevocationEndpointAuthMethodsSupported = { authMethod },
            IntrospectionEndpointAuthMethodsSupported = { authMethod },
            CodeChallengeMethodsSupported = { CodeChallengeMethods.Sha256 },
            AuthorizationResponseIssParameterSupported = true,
        },
        ClientId = Env("CLIENT_ID"),
        ClientSecret = Environment.GetEnvironmentVariable("CLIENT_SECRET"),
        ClientAuthenticationMethods = { authMethod },
        RedirectUri = new Uri(Env("REDIRECT_URI")),
        Scopes = { "identify" },
        // by default the library uses PAR if the server supports it
        DisablePushedAuthorizationRequests = Environment.GetEnvironmentVariable("USE_PAR") != "true",
    });
});

var app = builder.Build();

app.UseExceptionHandler(handler => handler.Run(async context =>
{
    var exception = context.Features.Get<IExceptionHandlerFeature>()?.Error;
    var code = (exception as ProtocolException)?.Error;
    await Failure(code, exception?.Message).ExecuteAsync(context);
}));
app.UseAuthentication();

app.MapGet("/health", () => new
{
    // the version is followed by the commit
    version = typeof(OpenIddictClientService).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0],
});

app.MapGet("/login", () =>
{
    accessToken = refreshToken = null;
    return Results.Challenge(authenticationSchemes: [OpenIddictClientAspNetCoreDefaults.AuthenticationScheme]);
});

app.MapGet("/callback", async (HttpContext context, IHttpClientFactory http) =>
{
    // the library already handled the callback, including the token request
    if (context.GetOpenIddictClientResponse() is { Error: not null } response)
    {
        return Failure(response.Error, response.ErrorDescription);
    }

    var result = await context.AuthenticateAsync(OpenIddictClientAspNetCoreDefaults.AuthenticationScheme);
    if (!result.Succeeded)
    {
        return Failure(result.Properties?.GetString(OpenIddictClientAspNetCoreConstants.Properties.Error), result.Failure?.Message);
    }

    accessToken = result.Properties.GetTokenValue(OpenIddictClientAspNetCoreConstants.Tokens.BackchannelAccessToken);
    refreshToken = result.Properties.GetTokenValue(OpenIddictClientAspNetCoreConstants.Tokens.RefreshToken);

    using var request = new HttpRequestMessage(HttpMethod.Get, $"{gw2meUrl}/api/user");
    request.Headers.Authorization = new AuthenticationHeaderValue(Schemes.Bearer, accessToken);
    using var user = await http.CreateClient().SendAsync(request);
    user.EnsureSuccessStatusCode();

    return Results.Json(new
    {
        // the library doesn't expose the token type
        token = new { access_token = accessToken, token_type = TokenTypes.Bearer, refresh_token = refreshToken },
        user = await user.Content.ReadFromJsonAsync<JsonElement>(),
    });
});

app.MapPost("/refresh", async (OpenIddictClientService client) =>
{
    var result = await client.AuthenticateWithRefreshTokenAsync(new RefreshTokenAuthenticationRequest { RefreshToken = refreshToken! });

    accessToken = result.AccessToken;
    // the authorization server can omit the refresh token if it was not rotated
    refreshToken = result.RefreshToken ?? refreshToken;
    return Results.Json(result.TokenResponse);
});

app.MapPost("/revoke", async (OpenIddictClientService client) =>
{
    await client.RevokeTokenAsync(new RevocationRequest { Token = accessToken!, TokenTypeHint = TokenTypeHints.AccessToken });
    return new { };
});

app.MapPost("/introspect", async (OpenIddictClientService client) =>
{
    try
    {
        var result = await client.IntrospectTokenAsync(new IntrospectionRequest { Token = accessToken!, TokenTypeHint = TokenTypeHints.AccessToken });
        return Results.Json(result.IntrospectionResponse);
    }
    catch (ProtocolException exception) when (exception.Error is Errors.InvalidToken)
    {
        // this is how the library reports the response `{ "active": false }`
        return Results.Json(new { active = false });
    }
});

app.Run();

static string Env(string name) =>
    Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException($"{name} is not set");

static IResult Failure(string? error, string? detail) =>
    Results.Json(new { error = error ?? "adapter_error", detail }, statusCode: StatusCodes.Status400BadRequest);
