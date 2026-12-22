package me.gw2.integration;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.http.HttpClient;
import java.util.HashMap;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.http.converter.FormHttpMessageConverter;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClient;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClientService;
import org.springframework.security.oauth2.client.endpoint.OAuth2AccessTokenResponseClient;
import org.springframework.security.oauth2.client.endpoint.OAuth2AuthorizationCodeGrantRequest;
import org.springframework.security.oauth2.client.endpoint.OAuth2RefreshTokenGrantRequest;
import org.springframework.security.oauth2.client.endpoint.RestClientAuthorizationCodeTokenResponseClient;
import org.springframework.security.oauth2.client.endpoint.RestClientRefreshTokenTokenResponseClient;
import org.springframework.security.oauth2.client.http.OAuth2ErrorResponseErrorHandler;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2AuthorizationException;
import org.springframework.security.oauth2.core.OAuth2RefreshToken;
import org.springframework.security.oauth2.core.http.converter.OAuth2AccessTokenResponseHttpMessageConverter;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.servlet.view.RedirectView;
import tools.jackson.databind.json.JsonMapper;

@SpringBootApplication
@RestController
public class Adapter {
    private static final Logger log = LoggerFactory.getLogger(Adapter.class);

    private final OAuth2AuthorizedClientService clients;
    private final JsonMapper json;

    // this adapter only handles one flow at a time
    private OAuth2AuthorizedClient client;

    Adapter(OAuth2AuthorizedClientService clients, JsonMapper json) {
        this.clients = clients;
        this.json = json;
    }

    public static void main(String[] args) {
        SpringApplication.run(Adapter.class, args);
    }

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        return http
            .authorizeHttpRequests(requests -> requests.anyRequest().permitAll())
            .csrf(csrf -> csrf.disable())
            .oauth2Login(login -> login
                .loginPage("/login")
                .loginProcessingUrl("/callback")
                .successHandler(this::onSuccess)
                .failureHandler(this::onFailure))
            .build();
    }

    /**
     * The default RestClient of Spring Security, but limited to HTTP/1.1. By default the Java HttpClient tries to upgrade
     * unencrypted connections to HTTP/2 (h2c), but gw2.me (Next.js) closes the connection when receiving an unknown upgrade.
     * This only affects http:// URLs, so it is not needed when using https://gw2.me.
     */
    private static RestClient restClient() {
        var http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();

        return RestClient.builder()
            .requestFactory(new JdkClientHttpRequestFactory(http))
            .configureMessageConverters(converters -> converters
                .addCustomConverter(new FormHttpMessageConverter())
                .addCustomConverter(new OAuth2AccessTokenResponseHttpMessageConverter()))
            .defaultStatusHandler(new OAuth2ErrorResponseErrorHandler())
            .build();
    }

    /** Used by oauth2Login for the code exchange */
    @Bean
    OAuth2AccessTokenResponseClient<OAuth2AuthorizationCodeGrantRequest> codeClient() {
        var codeClient = new RestClientAuthorizationCodeTokenResponseClient();
        codeClient.setRestClient(restClient());
        return codeClient;
    }

    @GetMapping("/health")
    Map<String, String> health() {
        return Map.of("version", SpringSecurityCoreVersion.getVersion());
    }

    @GetMapping("/login")
    RedirectView login() {
        client = null;
        return new RedirectView("/oauth2/authorization/gw2me");
    }

    private void onSuccess(HttpServletRequest request, HttpServletResponse response, Authentication authentication) throws IOException {
        client = clients.loadAuthorizedClient("gw2me", authentication.getName());
        var user = ((OAuth2User) authentication.getPrincipal()).getAttributes();
        write(response, 200, Map.of("token", token(client.getAccessToken(), client.getRefreshToken()), "user", user));
    }

    private void onFailure(HttpServletRequest request, HttpServletResponse response, AuthenticationException exception) throws IOException {
        log.error("Login failed", exception);
        write(response, 400, Map.of("error", errorCode(exception), "detail", String.valueOf(exception.getMessage())));
    }

    @PostMapping("/refresh")
    Map<String, Object> refresh() {
        var refreshClient = new RestClientRefreshTokenTokenResponseClient();
        refreshClient.setRestClient(restClient());

        var response = refreshClient.getTokenResponse(
            new OAuth2RefreshTokenGrantRequest(client.getClientRegistration(), client.getAccessToken(), client.getRefreshToken()));

        client = new OAuth2AuthorizedClient(client.getClientRegistration(), client.getPrincipalName(), response.getAccessToken(), response.getRefreshToken());
        return token(response.getAccessToken(), response.getRefreshToken());
    }

    @ExceptionHandler
    ResponseEntity<Map<String, String>> handle(Exception exception) {
        log.error("Request failed", exception);
        return ResponseEntity.badRequest().body(Map.of("error", errorCode(exception), "detail", String.valueOf(exception.getMessage())));
    }

    private String errorCode(Exception exception) {
        // Spring Security only parses error responses with status 400. gw2.me responds with 401 to `invalid_client` when using
        // client_secret_basic (RFC 6749 §5.2), this is only available as the cause of a generic `invalid_token_response`.
        for (Throwable cause = exception; cause != null; cause = cause.getCause()) {
            if (cause instanceof HttpClientErrorException.Unauthorized unauthorized) {
                return json.readTree(unauthorized.getResponseBodyAsString()).path("error").asString("adapter_error");
            }
        }

        return switch (exception) {
            case OAuth2AuthenticationException oauth -> oauth.getError().getErrorCode();
            case OAuth2AuthorizationException oauth -> oauth.getError().getErrorCode();
            default -> "adapter_error";
        };
    }

    private static Map<String, Object> token(OAuth2AccessToken accessToken, OAuth2RefreshToken refreshToken) {
        var token = new HashMap<String, Object>();
        token.put("access_token", accessToken.getTokenValue());
        token.put("token_type", accessToken.getTokenType().getValue());
        token.put("scope", String.join(" ", accessToken.getScopes()));
        token.put("expires_at", String.valueOf(accessToken.getExpiresAt()));
        if (refreshToken != null) {
            token.put("refresh_token", refreshToken.getTokenValue());
        }
        return token;
    }

    private void write(HttpServletResponse response, int status, Object body) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.getWriter().write(json.writeValueAsString(body));
    }
}
