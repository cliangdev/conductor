package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.entity.IntegrationOAuthState;
import com.conductor.exception.BusinessException;
import com.conductor.integration.AuthType;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectionEnvironment;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.DecryptedCredentials;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.OAuthReauthRequiredException;
import com.conductor.repository.IntegrationOAuthStateRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Lazy;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.UriComponentsBuilder;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

@Service
public class OAuthFlowService {

    private static final Logger log = LoggerFactory.getLogger(OAuthFlowService.class);

    /**
     * The code a stub-authorizing connector's consent URL hands straight back to the callback. It is
     * never presented to a provider — {@link #exchangeCodeForTokens} short-circuits before any POST —
     * and is spelled unmistakably so it can never be mistaken for a real grant in a log line.
     */
    private static final String STUB_AUTHORIZATION_CODE = "stub-authorization-code";

    /** Fallback scopes when a connector predates the {@link OAuth2Connector} scope declaration. */
    private static final List<String> DEFAULT_GOOGLE_SCOPES = List.of(
            "https://www.googleapis.com/auth/bigquery.readonly",
            "https://www.googleapis.com/auth/cloudplatformprojects.readonly");

    private final IntegrationOAuthStateRepository oAuthStateRepository;
    private final ConnectionService connectionService;
    private final ConnectorRegistry connectorRegistry;
    private final ConnectorAppCredentialService appCredentialService;
    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;
    private final ConnectionHealthService connectionHealthService;
    private final ConnectionDisconnectService connectionDisconnectService;

    @Value("${FRONTEND_URL:http://localhost:3000}")
    private String frontendUrl;

    @Value("${BACKEND_URL:}")
    private String backendUrl;

    /**
     * Optional branded origin for the OAuth callback, e.g. {@code https://conductor.rexipe.io}, whose
     * frontend proxies {@code /api/v1/oauth/callback} to this backend. Used only for connectors whose
     * app Conductor itself registers ({@link OAuth2Connector.AppOwnership#DEPLOYMENT_ONLY}): we control
     * those apps' allowed redirect URIs, and platform review expects the redirect on the product's own
     * domain. Every other connector keeps the backend's own callback, because its app is registered
     * against that URL, and for a workspace-owned app by the customer rather than by us. Blank means no
     * branded callback at all.
     */
    @Value("${OAUTH_CALLBACK_BASE_URL:}")
    private String oauthCallbackBaseUrl;

    public OAuthFlowService(IntegrationOAuthStateRepository oAuthStateRepository,
                            ConnectionService connectionService,
                            ConnectorRegistry connectorRegistry,
                            ConnectorAppCredentialService appCredentialService,
                            ObjectMapper objectMapper,
                            ConnectionHealthService connectionHealthService,
                            // Lazy: removing a connection reaches publish destinations, whose dispatch path
                            // depends back on this service (via ActionInvocationService), and the merge
                            // is only needed at the end of a callback, never while the context builds.
                            @Lazy ConnectionDisconnectService connectionDisconnectService) {
        this.oAuthStateRepository = oAuthStateRepository;
        this.connectionService = connectionService;
        this.connectorRegistry = connectorRegistry;
        this.appCredentialService = appCredentialService;
        this.objectMapper = objectMapper;
        this.connectionHealthService = connectionHealthService;
        this.connectionDisconnectService = connectionDisconnectService;
        this.restTemplate = com.conductor.integration.ConnectorHttp.restTemplate();
    }

    /** Scopes for the consent URL: the connector's own declaration, else the legacy default. */
    private List<String> scopesFor(String connectorId, String environment) {
        return connectorRegistry.findOAuth2(connectorId)
                .map(c -> c.oauthScopes(environment))
                .filter(scopes -> !scopes.isEmpty())
                .orElse(DEFAULT_GOOGLE_SCOPES);
    }

    private OAuth2Connector requireOAuth2Connector(String connectorId) {
        return connectorRegistry.findOAuth2(connectorId)
                .orElseThrow(() -> new IllegalStateException(
                        "Connector does not support OAuth2: " + connectorId));
    }

    private record OAuthCredentials(String clientId, String clientSecret) {}

    /**
     * The app credentials this project's flow runs as: its own stored pair if it has one, else the
     * deployment env vars where the connector accepts them.
     *
     * <p>The two ways this fails need different messages, because they name different fixes, and
     * {@link ConnectorAppCredentialService}'s {@code missingProperties} is what tells them apart
     * rather than the connector's ownership directly. A connector whose deployment resolve can
     * succeed with the right env vars set ({@link OAuth2Connector.AppOwnership#DEPLOYMENT_ONLY}
     * (Meta, TikTok, YouTube: Conductor's own app) and {@link OAuth2Connector.AppOwnership#WORKSPACE_OR_DEPLOYMENT}
     * (the Google family) alike) comes back with the missing property named, which is an operator
     * problem: the deployment is missing an env var. {@link OAuth2Connector.AppOwnership#WORKSPACE_ONLY}
     * has no env var that would ever resolve it, so {@code missingProperties} is empty and
     * the fix named instead is an admin entering the workspace's own app under Settings ->
     * Integrations.
     */
    private OAuthCredentials requireOAuthConfig(String projectId, OAuth2Connector connector) {
        return toCredentials(appCredentialService.resolve(projectId, connector), connector);
    }

    private OAuthCredentials requireOAuthConfig(String projectId, OAuth2Connector connector,
                                                String appEnvironment) {
        if (!OAuth2Connector.ENVIRONMENT_SANDBOX.equals(appEnvironment)) {
            return requireOAuthConfig(projectId, connector);
        }
        return toCredentials(appCredentialService.resolve(projectId, connector, appEnvironment), connector);
    }

    private OAuthCredentials toCredentials(ConnectorAppCredentialService.ResolvedAppCredentials resolved,
                                           OAuth2Connector connector) {
        if (!resolved.configured()) {
            if (resolved.missingProperties().isEmpty()) {
                throw new IllegalStateException("No app credentials are configured for connector '"
                        + connector.getId() + "' in this workspace. A project admin must enter the "
                        + "platform app's client id and secret under Settings -> Integrations.");
            }
            throw new IllegalStateException(
                    "OAuth client credentials not configured: " + resolved.missingProperties().get(0));
        }
        return new OAuthCredentials(resolved.clientId(), resolved.clientSecret());
    }

    private static final String CALLBACK_PATH = "/api/v1/oauth/callback";

    /** The backend's own callback URL. Every connector's app accepts this one. */
    public String oauthCallbackUri() {
        return backendUrl + CALLBACK_PATH;
    }

    /**
     * The callback URL a new authorization for this connector should use. Both addresses reach the
     * same handler, and whichever is chosen here is recorded on the state row and replayed at the
     * exchange, so the two can coexist in a platform's allowed-redirect list.
     */
    public String oauthCallbackUri(String connectorId) {
        OAuth2Connector connector = requireOAuth2Connector(connectorId);
        boolean branded = connector.appOwnership() == OAuth2Connector.AppOwnership.DEPLOYMENT_ONLY
                && oauthCallbackBaseUrl != null && !oauthCallbackBaseUrl.isBlank();
        return branded ? oauthCallbackBaseUrl + CALLBACK_PATH : oauthCallbackUri();
    }

    public String buildAuthorizationUrl(String projectId, String connectorId, String redirectUri) {
        return buildAuthorizationUrl(projectId, connectorId, redirectUri, OAuth2Connector.ENVIRONMENT_PRODUCTION);
    }

    /**
     * @param environment the app the consent runs as: {@code production} (null reads as this) or
     *        {@code sandbox}. Recorded on the state row and replayed by {@link #handleCallback}, which
     *        never reads it from the callback request. Anything else, or a sandbox the connector or the
     *        deployment does not have, is a 400 before any state row is written. Who may ask for
     *        sandbox is the caller's rule, not this method's.
     */
    @Transactional
    public String buildAuthorizationUrl(String projectId, String connectorId, String redirectUri,
                                        String environment) {
        OAuth2Connector connector = requireOAuth2Connector(connectorId);
        String appEnvironment = environment == null ? OAuth2Connector.ENVIRONMENT_PRODUCTION : environment;
        boolean sandbox = OAuth2Connector.ENVIRONMENT_SANDBOX.equals(appEnvironment);
        if (!sandbox && !OAuth2Connector.ENVIRONMENT_PRODUCTION.equals(appEnvironment)) {
            throw new BusinessException("Unknown app environment; expected 'production' or 'sandbox'");
        }
        if (sandbox && !appCredentialService.sandboxAvailable(connector)) {
            throw new BusinessException("A Sandbox app is not configured for connector '" + connectorId + "'");
        }
        // A stub-authorizing connector has no provider to present credentials to, so it must not be
        // held to having any. Every real connector still resolves its app credentials first, and
        // still fails here — before a state row is written — when they are missing.
        boolean stubAuthorization = connector.usesStubAuthorization();
        OAuthCredentials creds = stubAuthorization ? null : requireOAuthConfig(projectId, connector, appEnvironment);
        oAuthStateRepository.deleteByExpiresAtBefore(OffsetDateTime.now());

        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        String state = HexFormat.of().formatHex(bytes);

        IntegrationOAuthState oauthState = new IntegrationOAuthState();
        oauthState.setState(state);
        oauthState.setProjectId(projectId);
        oauthState.setConnectorId(connectorId);
        oauthState.setExpiresAt(OffsetDateTime.now().plusMinutes(10));
        oauthState.setConfigJson(Map.of(OAuth2Connector.APP_ENVIRONMENT_KEY, appEnvironment));
        oauthState.setRedirectUri(redirectUri);
        oAuthStateRepository.save(oauthState);

        if (stubAuthorization) {
            // Straight back to our own callback, so the browser round trip completes without leaving
            // the machine — carrying the same state parameter a provider would echo, which is what
            // keeps the CSRF check and the project/connector round trip genuinely exercised.
            return UriComponentsBuilder.fromUriString(redirectUri)
                    .queryParam("code", STUB_AUTHORIZATION_CODE)
                    .queryParam("state", state)
                    .build().toUriString();
        }

        String scopes = String.join(connector.scopeDelimiter(), scopesFor(connectorId, appEnvironment));
        UriComponentsBuilder builder = UriComponentsBuilder.fromUriString(connector.authorizationUrl())
                .queryParam(connector.clientIdParamName(), creds.clientId())
                .queryParam("redirect_uri", redirectUri)
                .queryParam("response_type", "code")
                .queryParam("scope", scopes);
        connector.extraAuthorizationParams().forEach(builder::queryParam);
        builder.queryParam("state", state);
        return builder.build().toUriString();
    }

    @Transactional
    /**
     * @param fallbackRedirectUri used only when the state row predates recorded redirect URIs (V138);
     *                            otherwise the exchange replays the exact URI the consent URL was built
     *                            with, which is what OAuth requires.
     */
    public String handleCallback(String code, String state, String fallbackRedirectUri) {
        IntegrationOAuthState oauthState = oAuthStateRepository.findById(state)
                .orElseThrow(() -> new BusinessException("Invalid or expired OAuth state"));

        if (oauthState.getExpiresAt().isBefore(OffsetDateTime.now())) {
            oAuthStateRepository.delete(oauthState);
            throw new BusinessException("OAuth state has expired");
        }

        String projectId = oauthState.getProjectId();
        String connectorId = oauthState.getConnectorId();
        OAuth2Connector connector = requireOAuth2Connector(connectorId);

        // Resolved once, then used for the exchange AND the completion hook. Resolving separately in
        // each place is how a workspace's own app could authenticate the consent and the deployment's
        // app the long-lived swap that follows it.
        String appEnvironment = appEnvironmentOf(oauthState);
        OAuthCredentials creds = connector.usesStubAuthorization()
                ? null
                : requireOAuthConfig(projectId, connector, appEnvironment);

        String redirectUri = oauthState.getRedirectUri() != null ? oauthState.getRedirectUri() : fallbackRedirectUri;
        Map<String, Object> tokenResponse = exchangeCodeForTokens(connector, creds, code, redirectUri);

        String accessToken = (String) tokenResponse.get("access_token");
        String refreshToken = (String) tokenResponse.get("refresh_token");
        Object expiresIn = tokenResponse.get("expires_in");
        OffsetDateTime expiresAt = expiresIn != null
                ? OffsetDateTime.now().plusSeconds(((Number) expiresIn).longValue())
                : null;

        Connection conn = resolveConnection(projectId, connectorId, connector);

        if (connector.requiresAccountSelection()) {
            // The grant covers several accounts and a human still has to pick one. Persist the grant
            // so the picker can enumerate against it, and hand the browser back to the connector page
            // with the connection to finish — the completion hook runs on that selection instead.
            connectionService.storeTokens(conn, accessToken, refreshToken, expiresAt);
            oAuthStateRepository.delete(oauthState);
            log.info("OAuth callback awaiting account selection for connector={} project={} connection={}",
                    connectorId, projectId, conn.getId());
            return frontendUrl + "/app/projects/" + projectId + "/integrations/" + connectorId
                    + "?selectAccount=" + conn.getId();
        }

        OAuth2Connector.OAuthCompletion completion = connector.completeAuthorization(
                new OAuth2Connector.OAuthCompletionRequest(accessToken, refreshToken, null,
                        creds == null ? null : creds.clientId(),
                        creds == null ? null : creds.clientSecret()));
        applyCompletion(conn, connector, withAppEnvironment(connector, completion, appEnvironment),
                accessToken, refreshToken, expiresAt);

        oAuthStateRepository.delete(oauthState);

        log.info("OAuth callback completed for connector={} project={}", connectorId, projectId);
        return frontendUrl + "/app/projects/" + projectId + "/integrations/" + connectorId;
    }

    /**
     * The environment recorded when this authorization started: the state row is the only source, so a
     * callback request can never choose its own app. A row with none (any flow begun before sandbox
     * existed, or for a connector without one) is production; an unrecognised value fails the callback.
     */
    private static String appEnvironmentOf(IntegrationOAuthState oauthState) {
        Object stored = oauthState.getConfigJson() == null ? null
                : oauthState.getConfigJson().get(OAuth2Connector.APP_ENVIRONMENT_KEY);
        if (stored == null) {
            return OAuth2Connector.ENVIRONMENT_PRODUCTION;
        }
        if (OAuth2Connector.ENVIRONMENT_PRODUCTION.equals(stored) || OAuth2Connector.ENVIRONMENT_SANDBOX.equals(stored)) {
            return (String) stored;
        }
        throw new BusinessException("Invalid or expired OAuth state");
    }

    /**
     * Stamps the environment onto the connection config for a connector that has a sandbox app, so the
     * connection records which app it belongs to and {@link OAuth2Connector#accountIdentity} can keep a
     * Sandbox authorization of an account apart from a Production one. Other connectors are untouched.
     */
    private static OAuth2Connector.OAuthCompletion withAppEnvironment(
            OAuth2Connector connector, OAuth2Connector.OAuthCompletion completion, String appEnvironment) {
        if (connector.sandboxClientIdProperty() == null) {
            return completion;
        }
        Map<String, Object> config = new java.util.HashMap<>(completion.config());
        config.put(OAuth2Connector.APP_ENVIRONMENT_KEY, appEnvironment);
        return new OAuth2Connector.OAuthCompletion(completion.accessToken(), completion.refreshToken(),
                completion.label(), config);
    }

    /**
     * The provider sent the user back with an error instead of a code (they cancelled, or the provider
     * refused, e.g. a Google app in Testing mode). Not a failure of ours: the state is consumed so the
     * denied authorization cannot be replayed, and the browser goes back to the connector page with
     * {@code ?oauthError=<code>} for the page to explain. A missing/expired state sends the user to the
     * app root, since there is no connector page to return to.
     */
    @Transactional
    public String handleCallbackError(String state, String error, String errorDescription) {
        String code = (error == null || error.isBlank()) ? "unknown" : error.trim();
        String description = errorDescription == null ? "" : errorDescription.trim();
        if (description.length() > 200) {
            description = description.substring(0, 200) + "...";
        }
        Optional<IntegrationOAuthState> found = (state == null || state.isBlank())
                ? Optional.empty() : oAuthStateRepository.findById(state);
        if (found.isEmpty() || found.get().getExpiresAt().isBefore(OffsetDateTime.now())) {
            found.ifPresent(oAuthStateRepository::delete);
            log.info("OAuth callback returned error={} with unknown or expired state; description={}",
                    code, description);
            return frontendUrl + "/app";
        }
        IntegrationOAuthState oauthState = found.get();
        oAuthStateRepository.delete(oauthState);
        log.info("OAuth authorization not granted for connector={} project={} error={} description={}",
                oauthState.getConnectorId(), oauthState.getProjectId(), code, description);
        return frontendUrl + "/app/projects/" + oauthState.getProjectId() + "/integrations/"
                + oauthState.getConnectorId() + "?oauthError="
                + URLEncoder.encode(code, StandardCharsets.UTF_8);
    }

    /**
     * The connection this authorization belongs to. A single-instance connector reuses its one row —
     * exactly as before this seam existed. A connector that permits several connections gets a fresh
     * row per authorization, which is what keeps two accounts on the same platform distinct instead of
     * the second silently overwriting the first's tokens and config.
     */
    private Connection resolveConnection(String projectId, String connectorId, OAuth2Connector connector) {
        if (connector.getSpec().singleInstance()) {
            return connectionService.getOrCreateSingle(projectId, connectorId, AuthType.OAUTH2);
        }
        return connectionService.create(projectId, connectorId, AuthType.OAUTH2, connectorId, null);
    }

    /**
     * Persists what the completion hook produced onto {@code conn}, then — for a multi-connection
     * connector that can name the account (see {@link OAuth2Connector#accountIdentity}) — folds it into
     * an existing connection for the same account if there is one. Returns the connection that now holds
     * the grant: {@code conn} itself, or the older row it was merged into.
     *
     * <p>Credentials go through {@code storeTokens} (the per-connection DEK envelope); the hook's config
     * is plaintext JSON on the row and so carries only non-secret identifiers. A hook that reports no
     * token keeps the exchanged one, which is the no-op default and therefore today's exact behaviour
     * for every Google connector.
     */
    private Connection applyCompletion(Connection conn, OAuth2Connector connector,
                                       OAuth2Connector.OAuthCompletion completion,
                                       String exchangedAccessToken, String exchangedRefreshToken,
                                       OffsetDateTime expiresAt) {
        String accessToken = completion.accessToken() != null ? completion.accessToken() : exchangedAccessToken;
        String refreshToken = completion.refreshToken() != null ? completion.refreshToken() : exchangedRefreshToken;

        Optional<String> identity = connector.getSpec().singleInstance()
                ? Optional.empty() : identityOf(connector, conn, completion.config());
        Connection existing = identity.map(id -> findSameAccount(conn, connector, id)).orElse(null);
        Connection target = existing != null ? existing : conn;

        connectionService.storeTokens(target, accessToken, refreshToken, expiresAt);
        if (!completion.config().isEmpty()) {
            connectionService.updateConfig(target, completion.config());
        }
        if (completion.label() != null && !completion.label().isBlank()) {
            connectionService.updateLabel(target, completion.label());
        }
        if (existing != null) {
            collapseAndDiscard(conn, existing, connector, identity.get());
        }
        return target;
    }

    /**
     * The oldest other connection in the same project and connector that acts as the same external
     * account as {@code fresh} will once {@code completion} is applied, or null. The oldest wins so its
     * id survives: publish destinations, feeds and history all reference connection ids. A row newer than
     * {@code fresh} is never chosen — {@code fresh} is the authorization that just arrived, so a survivor
     * younger than it would mean discarding the older, possibly referenced row.
     */
    private Connection findSameAccount(Connection fresh, OAuth2Connector connector, String identity) {
        return sameAccountRows(fresh, connector, identity).stream()
                .filter(c -> c.getCreatedAt() == null || fresh.getCreatedAt() == null
                        || !c.getCreatedAt().isAfter(fresh.getCreatedAt()))
                .findFirst()
                .orElse(null);
    }

    /** {@code row}'s stored config overlaid with {@code overlay} (the config about to be written), read for an identity. */
    private Optional<String> identityOf(OAuth2Connector connector, Connection row, Map<String, Object> overlay) {
        Map<String, Object> config = new java.util.HashMap<>(parseConfig(row.getConfigJson()));
        config.putAll(overlay);
        return connector.accountIdentity(config);
    }

    /** Other connections for the same account, oldest first. */
    private List<Connection> sameAccountRows(Connection fresh, OAuth2Connector connector, String identity) {
        return connectionService.list(fresh.getProjectId(), fresh.getConnectorId()).stream()
                .filter(c -> !c.getId().equals(fresh.getId()))
                .filter(c -> connector.accountIdentity(parseConfig(c.getConfigJson()))
                        .filter(id -> id.equalsIgnoreCase(identity)).isPresent())
                .sorted(Comparator.comparing(Connection::getCreatedAt,
                                Comparator.nullsLast(Comparator.<OffsetDateTime>naturalOrder()))
                        .thenComparing(Connection::getId))
                .toList();
    }

    /**
     * Finishes a merge: removes the row the authorization created, and every other row that already
     * duplicates the account (earlier re-authorizations before this merge existed). The fresh row is
     * seconds old, so no destination, feed run or history points at it and a plain delete is right —
     * its feeds and cached data go with it by FK cascade — whereas an older duplicate may have Posts
     * and metrics, so it goes through {@link ConnectionDisconnectService#mergeDuplicate}, which moves
     * them to the survivor and keeps any row a Post is still waiting on. Cleanup never fails the
     * authorization.
     */
    private void collapseAndDiscard(Connection fresh, Connection survivor, OAuth2Connector connector,
                                    String identity) {
        for (Connection duplicate : sameAccountRows(fresh, connector, identity)) {
            if (duplicate.getId().equals(survivor.getId())) {
                continue;
            }
            try {
                connectionDisconnectService.mergeDuplicate(duplicate.getId(), survivor.getId());
            } catch (RuntimeException e) {
                log.warn("Could not merge duplicate connection={} into connection={}: {}",
                        duplicate.getId(), survivor.getId(), e.getMessage());
            }
        }
        // Usually seconds old with nothing pointing at it, but the account picker can also finish a row
        // parked earlier, so it leaves through the same safe path as any other duplicate.
        try {
            connectionDisconnectService.mergeDuplicate(fresh.getId(), survivor.getId());
        } catch (RuntimeException e) {
            log.warn("Could not remove connection={} after merging it into connection={}: {}",
                    fresh.getId(), survivor.getId(), e.getMessage());
        }
        log.info("OAuth authorization for connector={} project={} merged into existing connection={}",
                fresh.getConnectorId(), fresh.getProjectId(), survivor.getId());
    }

    /**
     * Whether {@code conn} was parked by the callback for an account choice that never happened — the
     * picker errored, or the tab was closed on it. Such a row is ACTIVE and holds a token, so nothing
     * else about it says it is unusable; the connector is asked, because only it knows what a finished
     * selection writes. False for every connector that needs no selection, and for non-OAuth rows.
     */
    public boolean awaitingAccountSelection(Connection conn) {
        if (!AuthType.OAUTH2.name().equals(conn.getAuthType())) {
            return false;
        }
        return connectorRegistry.findOAuth2(conn.getConnectorId())
                .filter(OAuth2Connector::requiresAccountSelection)
                .map(connector -> !connector.accountSelected(parseConfig(conn.getConfigJson())))
                .orElse(false);
    }

    private Map<String, Object> parseConfig(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(json, new com.fasterxml.jackson.core.type.TypeReference<Map<String, Object>>() {});
        } catch (Exception e) {
            // Unreadable config cannot name an account; treat it as no selection rather than fail the list.
            return Map.of();
        }
    }

    /**
     * Accounts the connection's stored grant covers, for the post-consent picker. Returns an empty
     * list for a connector that needs no selection, so a caller never has to know which is which.
     */
    public List<OAuth2Connector.OAuthAccount> listAuthorizableAccounts(Connection conn) {
        OAuth2Connector connector = requireOAuth2Connector(conn.getConnectorId());
        String accessToken = connectionService.decrypt(conn).accessToken();
        if (accessToken == null || accessToken.isBlank()) {
            throw new BusinessException("Connection " + conn.getId() + " has no stored OAuth token");
        }
        return connector.listAuthorizableAccounts(accessToken);
    }

    /**
     * Finalizes a connection that was parked awaiting an account choice: runs the completion hook
     * with the admin's selection, so the connector can mint the per-account credential and hand back
     * the non-secret identifiers that make the connection publishable.
     */
    @Transactional
    public Connection completeAccountSelection(Connection conn, String accountId) {
        OAuth2Connector connector = requireOAuth2Connector(conn.getConnectorId());
        var creds = connectionService.decrypt(conn);
        if (creds.accessToken() == null || creds.accessToken().isBlank()) {
            throw new BusinessException("Connection " + conn.getId() + " has no stored OAuth token");
        }
        // The connection's own project, so the hook runs as the same app the authorization ran as.
        OAuthCredentials appCreds = connector.usesStubAuthorization()
                ? null
                : requireOAuthConfig(conn.getProjectId(), connector);
        OAuth2Connector.OAuthCompletion completion = connector.completeAuthorization(
                new OAuth2Connector.OAuthCompletionRequest(creds.accessToken(), creds.refreshToken(), accountId,
                        appCreds == null ? null : appCreds.clientId(),
                        appCreds == null ? null : appCreds.clientSecret()));
        Connection result = applyCompletion(conn, connector, completion, creds.accessToken(),
                creds.refreshToken(), conn.getTokenExpiresAt());
        log.info("OAuth account selection completed for connection={} account={}", result.getId(), accountId);
        return result;
    }

    /** A token this close to expiry is refreshed rather than used — an in-flight upload must outlive it. */
    public static final int TOKEN_REFRESH_BUFFER_MINUTES = 5;

    /**
     * {@code ctx} carrying an access token that is good for at least the next few minutes: the stored
     * token when it still is, a freshly refreshed one (persisted to the connection) when it is expired or
     * about to be. Non-OAuth connections and tokens with no known expiry pass through untouched.
     *
     * <p>This is what every timed publish must go through. A TikTok access token lives 24 hours and a
     * Post is routinely scheduled further out than that, so the token a connection was authorized with
     * is expired by the time the Post fires; without this the platform answers 401 and the row fails
     * permanently for a reason the account owner cannot see. A refresh the platform refuses outright
     * ({@link OAuthReauthRequiredException}) propagates, because the token is dead and the human has to
     * reconnect; any other refresh failure logs and falls back to the stored token, which may still work.
     */
    public ConnectionContext withFreshToken(Connection conn, ConnectionContext ctx) {
        if (ctx == null || conn == null || !AuthType.OAUTH2.name().equals(conn.getAuthType())
                || ctx.expiresAt() == null) {
            return ctx;
        }
        OffsetDateTime expiresAt = OffsetDateTime.ofInstant(ctx.expiresAt(), ZoneOffset.UTC);
        if (!OffsetDateTime.now().plusMinutes(TOKEN_REFRESH_BUFFER_MINUTES).isAfter(expiresAt)) {
            return ctx;
        }
        if (ctx.refreshToken() == null || ctx.refreshToken().isBlank()) {
            throw new OAuthReauthRequiredException("Connection " + conn.getId()
                    + " has an expired access token and no refresh token — reconnect the account", null);
        }
        try {
            RefreshedTokens refreshed = refreshTokens(conn, ctx.refreshToken());
            // The real expiry is on the connection now; null here so nobody treats the new token as stale.
            // The refresh token is the one now stored: a provider that rotates it has killed ctx's copy.
            return new ConnectionContext(ctx.projectId(), ctx.connectorId(), ctx.connectionId(),
                    refreshed.accessToken(), refreshed.refreshToken(), null, ctx.config(), ctx.webhookSecret());
        } catch (OAuthReauthRequiredException e) {
            throw e;
        } catch (Exception e) {
            log.warn("Token refresh failed for connection={}: {}", conn.getId(), e.getMessage());
            return ctx;
        }
    }

    /** The access and refresh token a connection holds once a refresh has settled. */
    private record RefreshedTokens(String accessToken, String refreshToken) {}

    /**
     * Refreshes the access token for an existing connection. Resolves the connector from the
     * connection's connectorId — a connection whose connector doesn't support OAuth2 attempting a
     * refresh indicates a bug elsewhere, so this fails loudly rather than silently.
     *
     * <p>Refreshes of one connection are serialised across instances (see
     * {@link ConnectionService#withTokenRefreshLock}), and a provider-rotated refresh token is persisted,
     * so the second caller in a burst finds the first caller's result instead of presenting a dead token.
     */
    public String refreshAccessToken(Connection conn, String refreshToken) {
        return refreshTokens(conn, refreshToken).accessToken();
    }

    /**
     * One in-JVM gate per connection being refreshed, so callers on this instance queue here, holding no
     * database connection, instead of each pinning a pooled connection while it waits on the advisory lock
     * the holder keeps across its provider call. Entries live only while someone holds or awaits them.
     */
    private final java.util.concurrent.ConcurrentHashMap<String, RefreshGate> refreshGates =
            new java.util.concurrent.ConcurrentHashMap<>();

    /** How long a caller waits behind other refreshers of the same connection on this instance. */
    private static final long REFRESH_GATE_WAIT_SECONDS = 30;

    private static final class RefreshGate {
        final java.util.concurrent.locks.ReentrantLock lock = new java.util.concurrent.locks.ReentrantLock();
        int users; // guarded by ConcurrentHashMap.compute on refreshGates
    }

    /** Runs {@code work} as the only refresher of {@code connectionId} on this instance. */
    private <T> T withRefreshGate(String connectionId, java.util.function.Supplier<T> work) {
        RefreshGate gate = refreshGates.compute(connectionId, (id, existing) -> {
            RefreshGate g = existing != null ? existing : new RefreshGate();
            g.users++;
            return g;
        });
        boolean locked = false;
        try {
            try {
                locked = gate.lock.tryLock(REFRESH_GATE_WAIT_SECONDS, java.util.concurrent.TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted waiting to refresh the token of connection " + connectionId, e);
            }
            if (!locked) {
                // Transient by design: callers fall back to the stored token and the next call tries again.
                throw new IllegalStateException("Timed out waiting for another refresh of connection "
                        + connectionId + " to finish");
            }
            return work.get();
        } finally {
            if (locked) {
                gate.lock.unlock();
            }
            refreshGates.compute(connectionId, (id, existing) -> existing == null || --existing.users <= 0 ? null : existing);
        }
    }

    /** Number of connections with a refresh in flight or queued on this instance; for tests. */
    int refreshGateCount() {
        return refreshGates.size();
    }

    private RefreshedTokens refreshTokens(Connection conn, String presentedRefreshToken) {
        OAuth2Connector connector = connectorRegistry.findOAuth2(conn.getConnectorId())
                .orElseThrow(() -> new IllegalStateException(
                        "Connector does not support OAuth2 refresh: " + conn.getConnectorId()));
        // The connection's own project, so a refresh uses the same app the authorization ran as.
        // And that app's own environment: a Sandbox token is never refreshed with the production pair.
        OAuthCredentials creds = requireOAuthConfig(conn.getProjectId(), connector, appEnvironmentOf(conn));

        // In-JVM gate first (no database connection held while queued), then the cross-instance advisory lock.
        return withRefreshGate(conn.getId(), () -> {
            Connection[] lockedRow = new Connection[1];
            RefreshedTokens tokens = connectionService.withTokenRefreshLock(conn.getId(), locked -> {
                lockedRow[0] = locked;
                DecryptedCredentials stored = connectionService.decrypt(locked);
                if (storedAccessTokenIsFresh(stored)) {
                    log.info("Token refresh for connection={} skipped: another caller already refreshed it", conn.getId());
                    return new RefreshedTokens(stored.accessToken(), stored.refreshToken());
                }
                // The stored refresh token is authoritative: a rotating provider has killed the one the
                // caller presented if another refresh landed, and it may have landed with a token that
                // is itself already stale.
                String refreshToken = stored != null && stored.refreshToken() != null && !stored.refreshToken().isBlank()
                        ? stored.refreshToken()
                        : presentedRefreshToken;
                return requestRefresh(locked, connector, creds, refreshToken);
            });
            // The refresh persisted on the instance re-read under the lock. Bring the caller's own copy in
            // line, so anyone who saves it later does not write the rotated-away tokens back.
            conn.copyCredentialsFrom(lockedRow[0]);
            return tokens;
        });
    }

    /** Whether the stored access token is good beyond the refresh buffer, so nobody needs to refresh. */
    private static boolean storedAccessTokenIsFresh(DecryptedCredentials stored) {
        return stored != null && stored.accessToken() != null && !stored.accessToken().isBlank()
                && stored.expiresAt() != null && stored.expiresAt()
                .isAfter(OffsetDateTime.now().plusMinutes(TOKEN_REFRESH_BUFFER_MINUTES).toInstant());
    }

    private RefreshedTokens requestRefresh(Connection conn, OAuth2Connector connector, OAuthCredentials creds,
                                           String refreshToken) {
        MultiValueMap<String, String> grant = new LinkedMultiValueMap<>();
        grant.add("grant_type", "refresh_token");
        grant.add("refresh_token", refreshToken);

        ResponseEntity<Map> response;
        try {
            response = postToTokenEndpoint(connector, creds, grant);
        } catch (HttpClientErrorException e) {
            // Only a permanent auth rejection costs the connection its health. A rate limit, a 5xx,
            // or a network blip (which never reaches this catch at all) is transient: retrying the
            // same credentials can still succeed, so the connection stays as healthy as it was.
            if (isAuthFailure(connector, e)) {
                connectionHealthService.markUnhealthy(conn.getId(), providerMessage(e));
            }
            if (isInvalidGrant(connector, e)) {
                throw new OAuthReauthRequiredException(
                        "Refresh token for connection " + conn.getId() + " is no longer valid ("
                                + e.getStatusCode() + ") — the user must reconnect via OAuth", e);
            }
            throw e;
        }

        @SuppressWarnings("unchecked")
        Map<String, Object> body = response.getBody();
        if (body == null || !body.containsKey("access_token")) {
            throw new BusinessException("Token refresh failed: no access_token in response");
        }

        String newAccessToken = (String) body.get("access_token");
        Object expiresIn = body.get("expires_in");
        OffsetDateTime newExpiresAt = expiresIn != null
                ? OffsetDateTime.now().plusSeconds(((Number) expiresIn).longValue())
                : null;
        // A rotating provider (Pinterest, TikTok) returns a new refresh token and kills the old one;
        // one that does not rotate omits it, and the stored one stays.
        String rotated = body.get("refresh_token") instanceof String s && !s.isBlank() ? s : null;

        connectionService.updateTokens(conn, newAccessToken, rotated, newExpiresAt);
        // The provider just honoured these credentials, which is the strongest health signal there
        // is — so a connection previously marked unhealthy clears itself without human intervention.
        connectionHealthService.markHealthy(conn.getId());
        log.info("Access token refreshed for connection={}{}", conn.getId(),
                rotated != null ? " (refresh token rotated)" : "");
        return new RefreshedTokens(newAccessToken, rotated != null ? rotated : refreshToken);
    }

    /**
     * The one place OAuthFlowService POSTs to a connector's token endpoint, so the code exchange and the
     * refresh grant authenticate the client identically.
     */
    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> postToTokenEndpoint(OAuth2Connector connector, OAuthCredentials creds,
                                                    MultiValueMap<String, String> grantParams) {
        HttpEntity<MultiValueMap<String, String>> request = TokenEndpointRequests.build(
                connector, creds.clientId(), creds.clientSecret(), grantParams);
        return restTemplate.exchange(connector.tokenUrl(), HttpMethod.POST, request, Map.class);
    }

    /**
     * The connection's {@code appEnvironment}: a missing, null or blank key is production. Anything else
     * must be exactly {@code production} or {@code sandbox}; an unreadable config or any other value
     * fails rather than guessing, because refreshing with the other app's credentials would send one
     * app's secret with the other app's token.
     */
    private String appEnvironmentOf(Connection conn) {
        ConnectionEnvironment environment = ConnectionEnvironment.of(conn);
        if (environment == ConnectionEnvironment.UNKNOWN) {
            // A bad environment cannot be refreshed or guessed at, so the connection has to be re-authorized;
            // callers already degrade on this exception, unlike a bare IllegalStateException.
            throw new OAuthReauthRequiredException("Connection " + conn.getId()
                    + " has an unreadable config or an unrecognised appEnvironment; expected 'production' or 'sandbox'"
                    + " — reconnect the account", null);
        }
        return environment.wire();
    }

    /** Google (and most providers) return 400 {@code invalid_grant} both for a genuinely
     * expired/revoked refresh token and, rarely, for a malformed request — either way, retrying the
     * same refresh token will never succeed. */
    private boolean isInvalidGrant(OAuth2Connector connector, HttpClientErrorException e) {
        return connector.isRefreshTokenRejected(e.getStatusCode().value(), e.getResponseBodyAsString());
    }

    /**
     * Whether the provider rejected who we are rather than failing for a transient reason: a 401/403
     * outright, or one of the OAuth error codes that mean the grant or the client is no longer
     * usable. Anything else (429, 5xx, a network error) is transient by default — the safe direction
     * to be wrong in, since a false UNHEALTHY tells a human to reconnect a connection that is fine.
     */
    private boolean isAuthFailure(OAuth2Connector connector, HttpClientErrorException e) {
        if (e.getStatusCode().value() == 401 || e.getStatusCode().value() == 403
                || isInvalidGrant(connector, e)) {
            return true;
        }
        String body = e.getResponseBodyAsString();
        return body != null && (body.contains("invalid_grant")
                || body.contains("invalid_client")
                || body.contains("unauthorized_client")
                || body.contains("invalid_token"));
    }

    /** The provider's own explanation if it gave one, so the UI can show a human what went wrong. */
    private String providerMessage(HttpClientErrorException e) {
        String body = e.getResponseBodyAsString();
        if (body != null && !body.isBlank()) {
            try {
                Map<?, ?> parsed = objectMapper.readValue(body, Map.class);
                Object description = parsed.get("error_description");
                Object error = parsed.get("error");
                if (description != null) {
                    return String.valueOf(description);
                }
                if (error != null) {
                    return String.valueOf(error);
                }
            } catch (Exception ignored) {
                // Not JSON, or not the shape we expect — fall through to the raw status line.
            }
        }
        return "The provider rejected this connection's credentials (" + e.getStatusCode()
                + "). Reconnect the account.";
    }

    /**
     * Swaps the authorization code for tokens, as {@code creds} — the same pair the caller will hand
     * the completion hook, so consent, exchange and completion are provably one app.
     *
     * @param creds null only for a stub-authorizing connector, which never reaches the POST
     */
    @SuppressWarnings("unchecked")
    private Map<String, Object> exchangeCodeForTokens(OAuth2Connector connector, OAuthCredentials creds,
                                                      String code, String redirectUri) {
        if (connector.usesStubAuthorization()) {
            return stubTokenResponse(connector.getId());
        }

        MultiValueMap<String, String> params = new LinkedMultiValueMap<>();
        params.add("grant_type", "authorization_code");
        params.add("code", code);
        params.add("redirect_uri", redirectUri);

        ResponseEntity<Map> response = postToTokenEndpoint(connector, creds, params);
        Map<String, Object> body = response.getBody();
        if (body == null || !body.containsKey("access_token")) {
            throw new com.conductor.exception.BusinessException("Token exchange failed: no access_token in response");
        }
        return body;
    }

    /**
     * The canned grant a stub-authorizing connector's exchange yields, shaped exactly as a provider's
     * would be so the rest of {@code handleCallback} cannot tell the difference. The tokens name
     * themselves as stubs: if one ever escaped to a real API the failure is legible rather than
     * mysterious.
     */
    private Map<String, Object> stubTokenResponse(String connectorId) {
        log.info("Stub OAuth token exchange for connector={} — no provider call made", connectorId);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("access_token", "stub-access-token-" + connectorId);
        body.put("refresh_token", "stub-refresh-token-" + connectorId);
        body.put("expires_in", 3600);
        return body;
    }
}
