package com.conductor.integration.connector.github;

import com.conductor.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.jsonwebtoken.Jwts;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestTemplate;

import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.Set;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * GitHub App authentication + API helper, isolated to the github connector. Mints an app JWT (RS256,
 * signed with the app private key), exchanges it for short-lived per-installation tokens (cached), and
 * calls the GitHub REST API to validate installations and list their repositories. App-level secrets
 * (id/slug/private key) are env-injected — never stored per connection.
 */
@Service
public class GitHubAppService {

    private static final Logger log = LoggerFactory.getLogger(GitHubAppService.class);
    private static final String API_BASE = "https://api.github.com";
    private static final String API_VERSION = "2022-11-28";
    private static final int MAX_USER_INSTALLATION_PAGES = 10;
    /** GitHub's documented format for the {@code github-authentication-token-expiration} response
     *  header, e.g. {@code "2023-04-27 00:38:52 UTC"}. */
    private static final DateTimeFormatter TOKEN_EXPIRATION_FORMAT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss zzz", Locale.US);

    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;
    private final String appId;
    private final String appSlug;
    private final String privateKeyPem;
    private final String clientId;
    private final String clientSecret;

    private final Map<String, CachedToken> tokenCache = new ConcurrentHashMap<>();

    /** Without the app's OAuth client credentials: installation ownership cannot be proven (see {@link #isUserAuthorizationConfigured}). */
    public GitHubAppService(RestTemplate restTemplate, ObjectMapper objectMapper,
                            String appId, String appSlug, String privateKeyPem) {
        this(restTemplate, objectMapper, appId, appSlug, privateKeyPem, "", "");
    }

    @Autowired
    public GitHubAppService(RestTemplate restTemplate,
                            ObjectMapper objectMapper,
                            @Value("${GITHUB_APP_ID:}") String appId,
                            @Value("${GITHUB_APP_SLUG:}") String appSlug,
                            @Value("${GITHUB_APP_PRIVATE_KEY:}") String privateKeyPem,
                            @Value("${GITHUB_APP_CLIENT_ID:}") String clientId,
                            @Value("${GITHUB_APP_CLIENT_SECRET:}") String clientSecret) {
        this.restTemplate = restTemplate;
        this.objectMapper = objectMapper;
        this.appId = appId;
        this.appSlug = appSlug;
        this.privateKeyPem = privateKeyPem;
        this.clientId = clientId;
        this.clientSecret = clientSecret;
    }

    @PostConstruct
    void warnWhenInstallationOwnershipIsNotVerified() {
        if (isConfigured() && !isUserAuthorizationConfigured()) {
            log.warn("GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET are not set: the GitHub setup callback cannot "
                    + "prove the installer owns the installation_id, so it only refuses ids already bound to another "
                    + "project. Set both and enable \"Request user authorization (OAuth) during installation\" on "
                    + "the GitHub App to close the installation-hijack hole.");
        }
    }

    /**
     * True when the app's OAuth client id and secret are set, which lets the setup callback exchange GitHub's
     * {@code code} for a user token and check the installer's own installation list.
     */
    public boolean isUserAuthorizationConfigured() {
        return clientId != null && !clientId.isBlank() && clientSecret != null && !clientSecret.isBlank();
    }

    /**
     * Exchange the {@code code} GitHub appends to the setup redirect for the installing user's token and
     * return the ids of every installation that user can access ({@code GET /user/installations}). The
     * callback accepts an {@code installation_id} only if it is in this set, which is what proves the person
     * completing the flow really has access to that installation.
     *
     * @throws RuntimeException when GitHub rejects the code (expired, reused, wrong client) or the call fails
     */
    public Set<String> userInstallationIds(String code) {
        String body = writeJson(Map.of("client_id", clientId, "client_secret", clientSecret, "code", code));
        HttpHeaders tokenHeaders = new HttpHeaders();
        tokenHeaders.setContentType(MediaType.APPLICATION_JSON);
        tokenHeaders.setAccept(List.of(MediaType.APPLICATION_JSON));
        JsonNode tokenResponse = exchangeJson(HttpMethod.POST, "https://github.com/login/oauth/access_token",
                tokenHeaders, body);
        String userToken = tokenResponse.path("access_token").asText(null);
        if (userToken == null || userToken.isBlank()) {
            throw new IllegalStateException("GitHub did not accept the authorization code: "
                    + tokenResponse.path("error").asText("no access_token returned"));
        }
        Set<String> ids = new HashSet<>();
        for (int page = 1; page <= MAX_USER_INSTALLATION_PAGES; page++) {
            JsonNode root = exchangeJson(HttpMethod.GET,
                    API_BASE + "/user/installations?per_page=100&page=" + page, bearer(userToken), null);
            JsonNode items = root.path("installations");
            if (!items.isArray() || items.isEmpty()) break;
            for (JsonNode i : items) ids.add(i.path("id").asText());
            if (items.size() < 100) break;
        }
        return ids;
    }

    public boolean isConfigured() {
        return appId != null && !appId.isBlank()
                && appSlug != null && !appSlug.isBlank()
                && privateKeyPem != null && !privateKeyPem.isBlank();
    }

    /** The GitHub install URL; GitHub renders the native account + repo picker. */
    public String buildInstallUrl(String state) {
        return "https://github.com/apps/" + appSlug + "/installations/new?state=" + state;
    }

    /** Validate an installation id and read its account/selection (the Setup-URL id is spoofable). */
    public InstallationInfo getInstallation(String installationId) {
        JsonNode root = exchangeJson(HttpMethod.GET,
                API_BASE + "/app/installations/" + installationId, appJwtAuth(), null);
        String account = root.path("account").path("login").asText(null);
        String htmlUrl = root.path("html_url").asText(null);
        String repositorySelection = root.path("repository_selection").asText(null);
        return new InstallationInfo(account, htmlUrl, repositorySelection);
    }

    /** Repos accessible to the installation (paginated), for the UI list. */
    public List<Repo> listInstallationRepositories(String installationId) {
        String token = installationToken(installationId);
        List<Repo> repos = new ArrayList<>();
        int page = 1;
        while (true) {
            JsonNode root = exchangeJson(HttpMethod.GET,
                    API_BASE + "/installation/repositories?per_page=100&page=" + page,
                    bearer(token), null);
            JsonNode items = root.path("repositories");
            if (!items.isArray() || items.isEmpty()) {
                break;
            }
            for (JsonNode r : items) {
                repos.add(new Repo(r.path("full_name").asText(null), r.path("private").asBoolean(false)));
            }
            if (items.size() < 100) {
                break;
            }
            page++;
        }
        return repos;
    }

    /**
     * Validate a user-supplied Personal Access Token by calling {@code GET /user} with it as bearer
     * auth (same header conventions as the App flow) — rejects a bad/revoked token immediately
     * instead of failing silently on first workflow run. Uses {@code restTemplate.exchange} directly
     * (not {@link #exchangeJson}, which discards response headers) so the GitHub-reported
     * {@code github-authentication-token-expiration} header can be read; that header is only sent
     * for tokens that actually expire (fine-grained PATs, expiring classic PATs), so the returned
     * {@code expiresAt} is null for non-expiring classic PATs.
     *
     * @throws BusinessException if GitHub rejects the token (401/403)
     */
    public PatValidationResult validatePersonalAccessToken(String token) {
        ResponseEntity<String> resp;
        try {
            resp = restTemplate.exchange(API_BASE + "/user", HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
        } catch (HttpClientErrorException e) {
            if (e.getStatusCode() == HttpStatus.UNAUTHORIZED || e.getStatusCode() == HttpStatus.FORBIDDEN) {
                throw new BusinessException("GitHub rejected this token — check it's valid and hasn't expired");
            }
            throw new RuntimeException("GitHub API call failed: " + e.getMessage(), e);
        }
        JsonNode root;
        try {
            root = objectMapper.readTree(resp.getBody());
        } catch (Exception e) {
            throw new RuntimeException("GitHub API call failed: " + e.getMessage(), e);
        }
        String login = root.path("login").asText(null);
        Instant expiresAt = parseTokenExpiration(resp.getHeaders().getFirst("github-authentication-token-expiration"));
        return new PatValidationResult(login, expiresAt);
    }

    private Instant parseTokenExpiration(String header) {
        if (header == null || header.isBlank()) {
            return null;
        }
        try {
            return ZonedDateTime.parse(header.trim(), TOKEN_EXPIRATION_FORMAT).toInstant();
        } catch (Exception e) {
            log.warn("Failed to parse github-authentication-token-expiration header '{}': {}", header, e.getMessage());
            return null;
        }
    }

    /** A cached, unscoped installation access token (~1h GitHub lifetime; refreshed shortly before expiry). */
    public String installationToken(String installationId) {
        return installationToken(installationId, List.of()).token();
    }

    /**
     * A cached installation access token, optionally scoped to a subset of the installation's
     * repositories via GitHub's {@code {"repositories": [...]}} access-token request body. Scoped and
     * unscoped tokens are cached under different keys ({@code installationId} unscoped, {@code
     * installationId + "|" + sortedRepos} scoped) — sharing one cache entry across scopes would risk
     * serving a repo-scoped token for the wrong repo, or an unscoped token where a scoped one was
     * requested.
     */
    public InstallationTokenResult installationToken(String installationId, List<String> repositories) {
        List<String> repos = repositories != null ? repositories : List.of();
        String cacheKey = cacheKey(installationId, repos);
        CachedToken cached = tokenCache.get(cacheKey);
        if (cached != null && Instant.now().isBefore(cached.expiresAt().minusSeconds(300))) {
            return new InstallationTokenResult(cached.token(), cached.expiresAt());
        }

        HttpHeaders headers = appJwtAuth();
        String body = null;
        if (!repos.isEmpty()) {
            headers.setContentType(MediaType.APPLICATION_JSON);
            body = writeJson(Map.of("repositories", repos));
        }
        JsonNode root = exchangeJson(HttpMethod.POST,
                API_BASE + "/app/installations/" + installationId + "/access_tokens", headers, body);
        String token = root.path("token").asText(null);
        String expiresAt = root.path("expires_at").asText(null);
        Instant expiry = expiresAt != null ? Instant.parse(expiresAt) : Instant.now().plusSeconds(3300);
        purgeExpired();
        tokenCache.put(cacheKey, new CachedToken(token, expiry));
        return new InstallationTokenResult(token, expiry);
    }

    /** Unscoped cache key, or {@code installationId + "|" + sortedRepos} when scoped — sorted so
     *  {@code ["a","b"]} and {@code ["b","a"]} share one cache entry. */
    private static String cacheKey(String installationId, List<String> repositories) {
        if (repositories == null || repositories.isEmpty()) {
            return installationId;
        }
        List<String> sorted = new ArrayList<>(repositories);
        Collections.sort(sorted);
        return installationId + "|" + String.join(",", sorted);
    }

    private String writeJson(Object obj) {
        try {
            return objectMapper.writeValueAsString(obj);
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize GitHub API request body: " + e.getMessage(), e);
        }
    }

    /**
     * Drop every cached token (unscoped and repo-scoped) for an installation. Called when an
     * installation is uninstalled so no entry — including a repo-scoped one — lingers in the cache
     * forever.
     */
    public void evictInstallationToken(String installationId) {
        if (installationId != null) {
            tokenCache.keySet().removeIf(key -> key.equals(installationId) || key.startsWith(installationId + "|"));
        }
    }

    /** Bound cache growth: remove entries whose GitHub token has already expired. */
    private void purgeExpired() {
        Instant now = Instant.now();
        tokenCache.values().removeIf(c -> !now.isBefore(c.expiresAt()));
    }

    /** Build an app JWT (RS256): iss=App ID, iat=now-60s (clock skew), exp=now+9min. */
    String appJwt() {
        Instant now = Instant.now();
        return Jwts.builder()
                .issuer(appId)
                .issuedAt(Date.from(now.minusSeconds(60)))
                .expiration(Date.from(now.plusSeconds(540)))
                .signWith(parsePrivateKey(privateKeyPem), Jwts.SIG.RS256)
                .compact();
    }

    static PrivateKey parsePrivateKey(String pem) {
        try {
            String normalized = pem.replace("\\n", "\n");
            String body = normalized
                    .replaceAll("-----BEGIN [A-Z ]+-----", "")
                    .replaceAll("-----END [A-Z ]+-----", "")
                    .replaceAll("\\s", "");
            byte[] der = Base64.getDecoder().decode(body);
            KeyFactory kf = KeyFactory.getInstance("RSA");
            return kf.generatePrivate(new PKCS8EncodedKeySpec(der));
        } catch (Exception e) {
            throw new IllegalStateException(
                    "Failed to parse GITHUB_APP_PRIVATE_KEY — must be a PKCS#8 PEM ('BEGIN PRIVATE KEY'); "
                            + "convert with: openssl pkcs8 -topk8 -nocrypt", e);
        }
    }

    private HttpHeaders appJwtAuth() {
        return bearer(appJwt());
    }

    private HttpHeaders bearer(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setAccept(List.of(MediaType.valueOf("application/vnd.github+json")));
        headers.set("X-GitHub-Api-Version", API_VERSION);
        return headers;
    }

    private JsonNode exchangeJson(HttpMethod method, String url, HttpHeaders headers, Object body) {
        try {
            // Read as String (StringHttpMessageConverter is always present and content-type agnostic),
            // then parse with our ObjectMapper — avoids depending on a JsonNode message converter.
            ResponseEntity<String> resp = restTemplate.exchange(
                    url, method, new HttpEntity<>(body, headers), String.class);
            String payload = resp.getBody();
            return (payload == null || payload.isBlank())
                    ? com.fasterxml.jackson.databind.node.NullNode.getInstance()
                    : objectMapper.readTree(payload);
        } catch (Exception e) {
            log.warn("GitHub API call failed: {} {} — {}", method, url, e.getMessage());
            throw new RuntimeException("GitHub API call failed: " + e.getMessage(), e);
        }
    }

    public record InstallationInfo(String accountLogin, String htmlUrl, String repositorySelection) {}

    /** Result of {@link #validatePersonalAccessToken}: the token's owning login and GitHub-reported
     *  expiry ({@code null} for non-expiring classic PATs). */
    public record PatValidationResult(String login, Instant expiresAt) {}

    public record Repo(String fullName, boolean isPrivate) {}

    /** An installation access token plus its GitHub-reported expiry — needed by callers (e.g. {@link
     *  com.conductor.integration.connector.github.GitHubConnector#issueRuntimeCredential}) that must
     *  report an expiry alongside the token value. */
    public record InstallationTokenResult(String token, Instant expiresAt) {}

    private record CachedToken(String token, Instant expiresAt) {}
}
