using System.Net.Http.Headers;
using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OAuth;

var gw2meUrl = Env("GW2ME_URL");

// The library always sends the secret in the body and requires a secret, so it does not support any other auth method
if (Env("AUTH_METHOD") != "client_secret_post")
{
    throw new InvalidOperationException("Unsupported AUTH_METHOD");
}

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls($"http://0.0.0.0:{Env("PORT")}");

builder.Services
    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie()
    .AddOAuth("gw2me", options =>
    {
        options.ClientId = Env("CLIENT_ID");
        options.ClientSecret = Env("CLIENT_SECRET");
        options.AuthorizationEndpoint = $"{gw2meUrl}/oauth2/authorize";
        options.TokenEndpoint = $"{gw2meUrl}/api/token";
        options.UserInformationEndpoint = $"{gw2meUrl}/api/user";
        // the library handles this route and creates the redirect_uri from the URL of the request
        options.CallbackPath = new Uri(Env("REDIRECT_URI")).AbsolutePath;
        options.Scope.Add("identify");
        options.UsePkce = true;

        options.Events.OnCreatingTicket = FetchUser;
        options.Events.OnTicketReceived = OnSuccess;
        options.Events.OnRemoteFailure = OnFailure;
    });

var app = builder.Build();

app.UseAuthentication();
app.MapGet("/health", () => new { version = LibraryVersion() });
app.MapGet("/login", () => Results.Challenge(authenticationSchemes: ["gw2me"]));
app.Run();

static string Env(string name) =>
    Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException($"{name} is not set");

static string LibraryVersion() =>
    // the version is followed by the commit
    typeof(OAuthOptions).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

// The library does not know how to load the user, this is up to the application
static async Task FetchUser(OAuthCreatingTicketContext context)
{
    using var request = new HttpRequestMessage(HttpMethod.Get, context.Options.UserInformationEndpoint);
    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", context.AccessToken);

    using var response = await context.Backchannel.SendAsync(request, context.HttpContext.RequestAborted);
    response.EnsureSuccessStatusCode();

    // passed on to OnSuccess
    context.HttpContext.Items["token"] = context.TokenResponse.Response!.RootElement.Clone();
    context.HttpContext.Items["user"] = await response.Content.ReadFromJsonAsync<JsonElement>();
}

static async Task OnSuccess(TicketReceivedContext context)
{
    // respond with the result instead of signing in and redirecting
    context.HandleResponse();
    await context.Response.WriteAsJsonAsync(new { token = context.HttpContext.Items["token"], user = context.HttpContext.Items["user"] });
}

static async Task OnFailure(RemoteFailureContext context)
{
    var logger = context.HttpContext.RequestServices.GetRequiredService<ILogger<Program>>();
    logger.LogError(context.Failure, "Login failed");

    context.HandleResponse();
    context.Response.StatusCode = StatusCodes.Status400BadRequest;
    await context.Response.WriteAsJsonAsync(new
    {
        error = context.Failure?.Data["error"] ?? "adapter_error",
        detail = context.Failure?.Message,
    });
}
