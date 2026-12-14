package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.entity.IntegrationOAuthState;
import com.conductor.exception.BusinessException;
import com.conductor.integration.AuthType;
import com.conductor.integration.ConnectorMetadata;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.ConnectorSpec;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.OAuthReauthRequiredException;
import com.conductor.integration.connector.gsc.GscConnector;
import com.conductor.repository.ConnectorAppCredentialRepository;
import com.conductor.repository.IntegrationOAuthStateRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestTemplate;

import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class OAuthFlowServiceTest {

    @Mock
    private IntegrationOAuthStateRepository oAuthStateRepository;

    @Mock
    private ConnectionService connectionService;

    @Mock
    private RestTemplate restTemplate;

    @Mock
    private ConnectorRegistry connectorRegistry;

    @Mock
    private Environment environment;

    @Mock
    private ConnectorAppCredentialRepository appCredentialRepository;

    @Mock
    private ProjectSecurityService projectSecurityService;

    @Mock
    private ConnectionHealthService connectionHealthService;

    private OAuthFlowService service;

    private static final String PROJECT_ID = "proj-1";
    private static final String CONNECTOR_ID = "gcp-billing";
    private static final String REDIRECT_URI = "http://localhost:8080/api/v1/oauth/callback";

    @BeforeEach
    void setUp() {
        // No project ever stores its own app credentials here, so every resolve falls through to the
        // mocked Environment — i.e. exactly the deployment-env behaviour these tests have always pinned.
        ConnectorAppCredentialService appCredentialService = new ConnectorAppCredentialService(
                appCredentialRepository, mock(CredentialService.class), environment, projectSecurityService);
        service = new OAuthFlowService(oAuthStateRepository, connectionService, connectorRegistry,
                appCredentialService, new ObjectMapper(), connectionHealthService,
                mock(ConnectionDisconnectService.class));
        ReflectionTestUtils.setField(service, "restTemplate", restTemplate);
        ReflectionTestUtils.setField(service, "frontendUrl", "http://localhost:3000");
        tokenStore = FakeTokenStore.expired("refresh-456");
        tokenStore.install(connectionService);
    }

    private FakeTokenStore tokenStore;

    /** A non-Google OAuth2 connector overriding every default, to prove the flow is connector-driven. */
    private static class FakeOAuth2Connector implements OAuth2Connector {
        @Override
        public String getId() { return "acme"; }

        @Override
        public List<String> oauthScopes() { return List.of("acme.read"); }

        @Override
        public String authorizationUrl() { return "https://acme.example.com/oauth/authorize"; }

        @Override
        public String tokenUrl() { return "https://acme.example.com/oauth/token"; }

        @Override
        public String clientIdProperty() { return "ACME_OAUTH_CLIENT_ID"; }

        @Override
        public String clientSecretProperty() { return "ACME_OAUTH_CLIENT_SECRET"; }

        @Override
        public Map<String, String> extraAuthorizationParams() {
            Map<String, String> params = new LinkedHashMap<>();
            params.put("audience", "acme-api");
            return params;
        }

        @Override
        public ConnectorMetadata getMetadata() {
            return new ConnectorMetadata("acme", "Acme", com.conductor.integration.ConnectorCategory.ANALYTICS, "Acme", "AC");
        }

        @Override
        public ConnectorSpec getSpec() {
            return ConnectorSpec.oauth2(true, List.of());
        }
    }

    @Test
    void buildAuthorizationUrlComposesFromConnectorForNonGoogleProvider() {
        FakeOAuth2Connector connector = new FakeOAuth2Connector();
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(connector));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");

        String url = service.buildAuthorizationUrl(PROJECT_ID, "acme", REDIRECT_URI);

        ArgumentCaptor<IntegrationOAuthState> captor = ArgumentCaptor.forClass(IntegrationOAuthState.class);
        verify(oAuthStateRepository).save(captor.capture());
        String state = captor.getValue().getState();

        assertThat(url).startsWith("https://acme.example.com/oauth/authorize?");
        assertThat(url).contains("client_id=acme-client-id");
        assertThat(url).contains("redirect_uri=" + REDIRECT_URI);
        assertThat(url).contains("scope=acme.read");
        assertThat(url).contains("audience=acme-api");
        assertThat(url).contains("state=" + state);
        assertThat(url).doesNotContain("access_type");
        assertThat(url).doesNotContain("prompt=consent");
    }

    @Test
    void buildAuthorizationUrlMissingClientIdNamesTheProperty() {
        FakeOAuth2Connector connector = new FakeOAuth2Connector();
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(connector));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("");

        assertThatThrownBy(() -> service.buildAuthorizationUrl(PROJECT_ID, "acme", REDIRECT_URI))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("ACME_OAUTH_CLIENT_ID");

        verify(oAuthStateRepository, never()).save(any());
    }

    @Test
    void buildAuthorizationUrlUnknownConnectorThrows() {
        when(connectorRegistry.findOAuth2("nope")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.buildAuthorizationUrl(PROJECT_ID, "nope", REDIRECT_URI))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("nope");
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void handleCallbackExchangesCodeAgainstTheConnectorsTokenUrlAndCreds() {
        FakeOAuth2Connector connector = new FakeOAuth2Connector();
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(connector));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");

        String state = "validstate";
        IntegrationOAuthState oauthState = new IntegrationOAuthState();
        oauthState.setState(state);
        oauthState.setProjectId(PROJECT_ID);
        oauthState.setConnectorId("acme");
        oauthState.setExpiresAt(OffsetDateTime.now().plusMinutes(5));
        when(oAuthStateRepository.findById(state)).thenReturn(Optional.of(oauthState));

        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setProjectId(PROJECT_ID);
        conn.setConnectorId("acme");
        when(connectionService.getOrCreateSingle(PROJECT_ID, "acme", AuthType.OAUTH2)).thenReturn(conn);

        Map<String, Object> tokenResponse = Map.of(
                "access_token", "access-123",
                "refresh_token", "refresh-456",
                "expires_in", 3600);
        ArgumentCaptor<HttpEntity> requestCaptor = ArgumentCaptor.forClass(HttpEntity.class);
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                requestCaptor.capture(), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(tokenResponse));

        String redirect = service.handleCallback("auth-code", state, REDIRECT_URI);

        MultiValueMapAssertHelper.assertContains(requestCaptor.getValue(), "client_id", "acme-client-id");
        MultiValueMapAssertHelper.assertContains(requestCaptor.getValue(), "client_secret", "acme-client-secret");

        verify(oAuthStateRepository).delete(oauthState);
        verify(connectionService).storeTokens(
                eq(conn), eq("access-123"), eq("refresh-456"), any(OffsetDateTime.class));
        assertThat(redirect).isEqualTo(
                "http://localhost:3000/app/projects/proj-1/integrations/acme");
    }

    @Test
    void handleCallbackErrorWithKnownStateDeletesItAndReturnsConnectorPageWithOauthError() {
        IntegrationOAuthState oauthState = new IntegrationOAuthState();
        oauthState.setState("deniedstate");
        oauthState.setProjectId(PROJECT_ID);
        oauthState.setConnectorId("acme");
        oauthState.setExpiresAt(OffsetDateTime.now().plusMinutes(5));
        when(oAuthStateRepository.findById("deniedstate")).thenReturn(Optional.of(oauthState));

        String redirect = service.handleCallbackError("deniedstate", "access_denied", "x".repeat(500));

        verify(oAuthStateRepository).delete(oauthState);
        assertThat(redirect).isEqualTo(
                "http://localhost:3000/app/projects/proj-1/integrations/acme?oauthError=access_denied");
    }

    @Test
    void handleCallbackErrorWithUnknownStateReturnsAppRoot() {
        when(oAuthStateRepository.findById("missing")).thenReturn(Optional.empty());

        assertThat(service.handleCallbackError("missing", "access_denied", null))
                .isEqualTo("http://localhost:3000/app");
        assertThat(service.handleCallbackError(null, null, null))
                .isEqualTo("http://localhost:3000/app");
        verify(oAuthStateRepository, never()).delete(any());
    }

    @Test
    void handleCallbackWithUnknownStateThrowsBadRequest() {
        when(oAuthStateRepository.findById("missing")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.handleCallback("auth-code", "missing", REDIRECT_URI))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Invalid or expired OAuth state");

        verify(connectionService, never()).storeTokens(any(), anyString(), anyString(), any());
    }

    @Test
    void handleCallbackWithExpiredStateThrowsBadRequestAndDeletesState() {
        String state = "expiredstate";
        IntegrationOAuthState oauthState = new IntegrationOAuthState();
        oauthState.setState(state);
        oauthState.setProjectId(PROJECT_ID);
        oauthState.setConnectorId(CONNECTOR_ID);
        oauthState.setExpiresAt(OffsetDateTime.now().minusMinutes(1));
        when(oAuthStateRepository.findById(state)).thenReturn(Optional.of(oauthState));

        assertThatThrownBy(() -> service.handleCallback("auth-code", state, REDIRECT_URI))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("expired");

        verify(oAuthStateRepository).delete(oauthState);
        verify(connectionService, never()).storeTokens(any(), anyString(), anyString(), any());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void refreshAccessTokenUsesTheConnectorsTokenUrlAndCreds() {
        FakeOAuth2Connector connector = new FakeOAuth2Connector();
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setConnectorId("acme");
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(connector));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");

        Map<String, Object> tokenResponse = Map.of("access_token", "new-access", "expires_in", 3600);
        ArgumentCaptor<HttpEntity> requestCaptor = ArgumentCaptor.forClass(HttpEntity.class);
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                requestCaptor.capture(), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(tokenResponse));

        String newToken = service.refreshAccessToken(conn, "refresh-456");

        assertThat(newToken).isEqualTo("new-access");
        MultiValueMapAssertHelper.assertContains(requestCaptor.getValue(), "client_id", "acme-client-id");
        MultiValueMapAssertHelper.assertContains(requestCaptor.getValue(), "client_secret", "acme-client-secret");
        MultiValueMapAssertHelper.assertContains(requestCaptor.getValue(), "refresh_token", "refresh-456");
        verify(connectionService).updateTokens(any(Connection.class), eq("new-access"), isNull(), any(OffsetDateTime.class));
    }

    @Test
    void refreshAccessTokenOnInvalidGrantThrowsReauthRequired() {
        FakeOAuth2Connector connector = new FakeOAuth2Connector();
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setConnectorId("acme");
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(connector));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");

        HttpClientErrorException invalidGrant = HttpClientErrorException.create(
                HttpStatus.BAD_REQUEST, "Bad Request", new HttpHeaders(),
                "{\"error\": \"invalid_grant\", \"error_description\": \"Token has been expired or revoked.\"}"
                        .getBytes(), null);
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                any(HttpEntity.class), eq(Map.class)))
                .thenThrow(invalidGrant);

        assertThatThrownBy(() -> service.refreshAccessToken(conn, "refresh-456"))
                .isInstanceOf(OAuthReauthRequiredException.class)
                .hasMessageContaining("conn-1");
        verify(connectionService, never()).updateTokens(any(), any(), any(), any());
    }

    @Test
    void refreshAccessTokenOnOtherClientErrorRethrowsAsIs() {
        FakeOAuth2Connector connector = new FakeOAuth2Connector();
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setConnectorId("acme");
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(connector));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");

        HttpClientErrorException rateLimited = HttpClientErrorException.create(
                HttpStatus.TOO_MANY_REQUESTS, "Too Many Requests", new HttpHeaders(),
                "{\"error\": \"rate_limit_exceeded\"}".getBytes(), null);
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                any(HttpEntity.class), eq(Map.class)))
                .thenThrow(rateLimited);

        // A transient failure must NOT be reclassified as a permanent reauth requirement — the
        // caller (IntegrationFetchService) treats these very differently.
        assertThatThrownBy(() -> service.refreshAccessToken(conn, "refresh-456"))
                .isInstanceOf(HttpClientErrorException.class)
                .isNotInstanceOf(OAuthReauthRequiredException.class);
    }

    @Test
    void refreshAccessTokenForConnectorWithoutOAuth2SupportThrows() {
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setConnectorId("webhook-only");
        when(connectorRegistry.findOAuth2("webhook-only")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.refreshAccessToken(conn, "refresh-456"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("webhook-only");
    }

    // ---- Regression lock: GscConnector (a real Google connector) still drives the Google endpoints ----

    @Test
    void buildAuthorizationUrlForGscConnectorHitsGoogleEndpointsWithGoogleParams() {
        GscConnector gsc = new GscConnector();
        when(connectorRegistry.findOAuth2("gsc")).thenReturn(Optional.of(gsc));
        when(environment.getProperty("GOOGLE_OAUTH_CLIENT_ID", "")).thenReturn("google-client-id");
        when(environment.getProperty("GOOGLE_OAUTH_CLIENT_SECRET", "")).thenReturn("google-client-secret");

        String url = service.buildAuthorizationUrl(PROJECT_ID, "gsc", REDIRECT_URI);

        assertThat(url).startsWith("https://accounts.google.com/o/oauth2/v2/auth?");
        assertThat(url).contains("client_id=google-client-id");
        assertThat(url).contains("scope=https://www.googleapis.com/auth/webmasters.readonly");
        assertThat(url).contains("access_type=offline");
        assertThat(url).contains("prompt=consent");
        // access_type must precede prompt — matches the pre-generalization param order exactly.
        assertThat(url.indexOf("access_type")).isLessThan(url.indexOf("prompt=consent"));
        assertThat(gsc.tokenUrl()).isEqualTo("https://oauth2.googleapis.com/token");
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void refreshAccessTokenForGscConnectorHitsGoogleTokenUrl() {
        GscConnector gsc = new GscConnector();
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setConnectorId("gsc");
        when(connectorRegistry.findOAuth2("gsc")).thenReturn(Optional.of(gsc));
        when(environment.getProperty("GOOGLE_OAUTH_CLIENT_ID", "")).thenReturn("google-client-id");
        when(environment.getProperty("GOOGLE_OAUTH_CLIENT_SECRET", "")).thenReturn("google-client-secret");

        Map<String, Object> tokenResponse = Map.of("access_token", "new-access", "expires_in", 3600);
        when(restTemplate.exchange(eq("https://oauth2.googleapis.com/token"), eq(HttpMethod.POST),
                any(HttpEntity.class), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(tokenResponse));

        String newToken = service.refreshAccessToken(conn, "refresh-456");

        assertThat(newToken).isEqualTo("new-access");
    }

    /** Small helper to assert on a captured form-encoded HttpEntity without repeating the cast everywhere. */
    private static final class MultiValueMapAssertHelper {
        @SuppressWarnings("unchecked")
        static void assertContains(HttpEntity<?> entity, String key, String expectedValue) {
            org.springframework.util.MultiValueMap<String, String> body =
                    (org.springframework.util.MultiValueMap<String, String>) entity.getBody();
            assertThat(body).isNotNull();
            assertThat(body.getFirst(key)).isEqualTo(expectedValue);
        }
    }

    // ---- awaitingAccountSelection ----

    /** Meta-shaped: the grant covers several accounts and selection writes a "pageId". */
    private static class SelectingConnector extends FakeOAuth2Connector {
        @Override
        public boolean requiresAccountSelection() { return true; }

        @Override
        public boolean accountSelected(Map<String, Object> config) { return config.get("pageId") != null; }
    }

    private static Connection oauthConnection(String connectorId, String configJson) {
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setProjectId("proj-1");
        conn.setConnectorId(connectorId);
        conn.setAuthType("OAUTH2");
        conn.setStatus("ACTIVE");
        conn.setConfigJson(configJson);
        return conn;
    }

    @Test
    void awaitingAccountSelection_parkedGrantWithoutASelection_isReported() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new SelectingConnector()));

        // The callback stores the grant and leaves the row ACTIVE before the picker runs, so a
        // selection that never happened is visible only through the missing config.
        assertThat(service.awaitingAccountSelection(oauthConnection("acme", null))).isTrue();
        assertThat(service.awaitingAccountSelection(oauthConnection("acme", "{}"))).isTrue();
        assertThat(service.awaitingAccountSelection(oauthConnection("acme", "not json"))).isTrue();
        assertThat(service.awaitingAccountSelection(oauthConnection("acme", "{\"pageId\":\"page-1\"}"))).isFalse();
    }

    @Test
    void awaitingAccountSelection_neverForSingleAccountConnectorsOrNonOAuthRows() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));

        assertThat(service.awaitingAccountSelection(oauthConnection("acme", null))).isFalse();

        Connection apiKey = oauthConnection("acme", null);
        apiKey.setAuthType("API_KEY");
        assertThat(service.awaitingAccountSelection(apiKey)).isFalse();
        verify(connectorRegistry, never()).findOAuth2("other");
    }

    // ---- withFreshToken ----

    private static com.conductor.integration.ConnectionContext context(String token, java.time.Instant expiresAt) {
        return new com.conductor.integration.ConnectionContext("proj-1", "acme", "conn-1", token, "refresh-456",
                expiresAt, Map.of(), null);
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void withFreshToken_refreshesATokenThatIsExpiredOrAboutTo() {
        Connection conn = oauthConnection("acme", null);
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                any(HttpEntity.class), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(Map.of("access_token", "new-access", "expires_in", 3600)));

        com.conductor.integration.ConnectionContext fresh = service.withFreshToken(
                conn, context("stale", java.time.Instant.now().minusSeconds(60)));

        assertThat(fresh.accessToken()).isEqualTo("new-access");
        assertThat(fresh.expiresAt()).isNull();
        assertThat(fresh.refreshToken()).isEqualTo("refresh-456");
        verify(connectionService).updateTokens(any(Connection.class), eq("new-access"), isNull(), any(OffsetDateTime.class));
    }

    @Test
    void withFreshToken_leavesAStillValidTokenAndNonOAuthConnectionsAlone() {
        com.conductor.integration.ConnectionContext valid = context("ok", java.time.Instant.now().plusSeconds(3600));
        assertThat(service.withFreshToken(oauthConnection("acme", null), valid)).isSameAs(valid);

        Connection apiKey = oauthConnection("acme", null);
        apiKey.setAuthType("API_KEY");
        com.conductor.integration.ConnectionContext expired = context("k", java.time.Instant.now().minusSeconds(60));
        assertThat(service.withFreshToken(apiKey, expired)).isSameAs(expired);

        assertThat(service.withFreshToken(oauthConnection("acme", null), context("t", null)).accessToken()).isEqualTo("t");
        verify(connectorRegistry, never()).findOAuth2(any());
    }

    @Test
    void withFreshToken_withNoRefreshTokenDemandsReauthorization() {
        com.conductor.integration.ConnectionContext orphan = new com.conductor.integration.ConnectionContext(
                "proj-1", "acme", "conn-1", "stale", null, java.time.Instant.now().minusSeconds(60), Map.of(), null);
        assertThatThrownBy(() -> service.withFreshToken(oauthConnection("acme", null), orphan))
                .isInstanceOf(OAuthReauthRequiredException.class)
                .hasMessageContaining("reconnect");
    }


    // ---- redirect_uri: two callback addresses, one recorded per flow -------------------------------

    private static final String BACKEND = "https://backend.example.run.app";
    private static final String BRANDED = "https://conductor.rexipe.io";

    /** Same fake, but an app Conductor itself registers, the way TikTok and Meta are. */
    private static class ConductorOwnedConnector extends FakeOAuth2Connector {
        @Override
        public AppOwnership appOwnership() { return AppOwnership.DEPLOYMENT_ONLY; }
    }

    /** Same fake, but an app a workspace must bring (a workspace-only connector). */
    private static class WorkspaceOwnedConnector extends FakeOAuth2Connector {
        @Override
        public AppOwnership appOwnership() { return AppOwnership.WORKSPACE_ONLY; }
    }

    private void useCallbackBases(String backend, String branded) {
        ReflectionTestUtils.setField(service, "backendUrl", backend);
        ReflectionTestUtils.setField(service, "oauthCallbackBaseUrl", branded);
    }

    @Test
    void oauthCallbackUri_isBrandedOnlyForAnAppConductorOwns() {
        useCallbackBases(BACKEND, BRANDED);

        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new ConductorOwnedConnector()));
        assertThat(service.oauthCallbackUri("acme")).isEqualTo(BRANDED + "/api/v1/oauth/callback");

        // A workspace's own app, and the Google-family default, were registered against the backend's
        // URL, by the customer in the workspace case, so they must keep it.
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new WorkspaceOwnedConnector()));
        assertThat(service.oauthCallbackUri("acme")).isEqualTo(BACKEND + "/api/v1/oauth/callback");

        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        assertThat(service.oauthCallbackUri("acme")).isEqualTo(BACKEND + "/api/v1/oauth/callback");
    }

    @Test
    void oauthCallbackUri_forYouTube_isTheBrandedCallback() {
        useCallbackBases(BACKEND, BRANDED);
        // Real class, real appOwnership(): the constructor is package-private and wires clients this
        // test does not need, so a real-methods mock stands in for the instance.
        when(connectorRegistry.findOAuth2("youtube")).thenReturn(Optional.of(
                mock(com.conductor.integration.connector.youtube.YouTubeConnector.class,
                        org.mockito.Mockito.CALLS_REAL_METHODS)));

        assertThat(service.oauthCallbackUri("youtube")).isEqualTo(BRANDED + "/api/v1/oauth/callback");
    }

    @Test
    void oauthCallbackUri_withNoBrandedBaseConfigured_everyConnectorUsesTheBackend() {
        useCallbackBases(BACKEND, "");
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new ConductorOwnedConnector()));

        assertThat(service.oauthCallbackUri("acme")).isEqualTo(BACKEND + "/api/v1/oauth/callback");
    }

    @Test
    void buildAuthorizationUrl_recordsTheRedirectUriItWasBuiltWith() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");

        String branded = BRANDED + "/api/v1/oauth/callback";
        String url = service.buildAuthorizationUrl(PROJECT_ID, "acme", branded);

        ArgumentCaptor<IntegrationOAuthState> captor = ArgumentCaptor.forClass(IntegrationOAuthState.class);
        verify(oAuthStateRepository).save(captor.capture());
        assertThat(captor.getValue().getRedirectUri()).isEqualTo(branded);
        assertThat(url).contains("redirect_uri=" + branded);
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private ArgumentCaptor<HttpEntity> stubAcmeExchange(IntegrationOAuthState oauthState) {
        return stubAcmeExchange(oauthState, new FakeOAuth2Connector());
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private ArgumentCaptor<HttpEntity> stubAcmeExchange(IntegrationOAuthState oauthState, OAuth2Connector acme) {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(acme));
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");
        when(oAuthStateRepository.findById(oauthState.getState())).thenReturn(Optional.of(oauthState));

        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setProjectId(PROJECT_ID);
        conn.setConnectorId("acme");
        when(connectionService.getOrCreateSingle(PROJECT_ID, "acme", AuthType.OAUTH2)).thenReturn(conn);

        ArgumentCaptor<HttpEntity> requestCaptor = ArgumentCaptor.forClass(HttpEntity.class);
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                requestCaptor.capture(), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(Map.of("access_token", "a", "expires_in", 3600)));
        return requestCaptor;
    }

    private static IntegrationOAuthState acmeState(String redirectUri) {
        IntegrationOAuthState s = new IntegrationOAuthState();
        s.setState("s-" + (redirectUri == null ? "legacy" : "recorded"));
        s.setProjectId(PROJECT_ID);
        s.setConnectorId("acme");
        s.setExpiresAt(OffsetDateTime.now().plusMinutes(5));
        s.setRedirectUri(redirectUri);
        return s;
    }

    @Test
    @SuppressWarnings("rawtypes")
    void handleCallback_replaysTheRecordedRedirectUri_evenWhenArrivingThroughTheOtherAddress() {
        // Consent was built with the branded URL; the callback handler's own default is the backend's.
        // OAuth rejects an exchange whose redirect_uri differs from the consent's, so the recorded one wins.
        IntegrationOAuthState state = acmeState(BRANDED + "/api/v1/oauth/callback");
        ArgumentCaptor<HttpEntity> body = stubAcmeExchange(state);

        service.handleCallback("code", state.getState(), BACKEND + "/api/v1/oauth/callback");

        MultiValueMapAssertHelper.assertContains(body.getValue(), "redirect_uri", BRANDED + "/api/v1/oauth/callback");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void handleCallback_aFlowStartedBeforeRedirectUrisWereRecordedUsesTheFallback() {
        IntegrationOAuthState state = acmeState(null);
        ArgumentCaptor<HttpEntity> body = stubAcmeExchange(state);

        service.handleCallback("code", state.getState(), BACKEND + "/api/v1/oauth/callback");

        MultiValueMapAssertHelper.assertContains(body.getValue(), "redirect_uri", BACKEND + "/api/v1/oauth/callback");
    }

    // ---- token endpoint client authentication ----

    /** Same fake, but a provider that wants HTTP Basic client authentication at its token endpoint. */
    private static class BasicAuthConnector extends FakeOAuth2Connector {
        @Override
        public TokenEndpointAuth tokenEndpointAuth() { return TokenEndpointAuth.CLIENT_SECRET_BASIC; }
    }

    private static final String ACME_BASIC =
            "Basic " + java.util.Base64.getEncoder().encodeToString("acme-client-id:acme-client-secret".getBytes());

    @SuppressWarnings("rawtypes")
    private static void assertNoClientCredentialsInBody(HttpEntity entity) {
        org.springframework.util.MultiValueMap<?, ?> body = (org.springframework.util.MultiValueMap<?, ?>) entity.getBody();
        assertThat(body).isNotNull();
        assertThat(body.containsKey("client_id")).isFalse();
        assertThat(body.containsKey("client_secret")).isFalse();
    }

    @Test
    @SuppressWarnings("rawtypes")
    void codeExchange_withBasicClientAuth_sendsTheHeaderAndKeepsCredentialsOutOfTheBody() {
        IntegrationOAuthState state = acmeState(BACKEND + "/api/v1/oauth/callback");
        ArgumentCaptor<HttpEntity> request = stubAcmeExchange(state, new BasicAuthConnector());

        service.handleCallback("code", state.getState(), BACKEND + "/api/v1/oauth/callback");

        assertThat(request.getValue().getHeaders().getFirst(HttpHeaders.AUTHORIZATION)).isEqualTo(ACME_BASIC);
        assertNoClientCredentialsInBody(request.getValue());
        MultiValueMapAssertHelper.assertContains(request.getValue(), "grant_type", "authorization_code");
        MultiValueMapAssertHelper.assertContains(request.getValue(), "code", "code");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void codeExchange_withDefaultClientAuth_isUnchanged() {
        IntegrationOAuthState state = acmeState(BACKEND + "/api/v1/oauth/callback");
        ArgumentCaptor<HttpEntity> request = stubAcmeExchange(state);

        service.handleCallback("code", state.getState(), BACKEND + "/api/v1/oauth/callback");

        assertThat(request.getValue().getHeaders().getFirst(HttpHeaders.AUTHORIZATION)).isNull();
        MultiValueMapAssertHelper.assertContains(request.getValue(), "client_id", "acme-client-id");
        MultiValueMapAssertHelper.assertContains(request.getValue(), "client_secret", "acme-client-secret");
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void refresh_withBasicClientAuth_sendsTheHeaderAndKeepsCredentialsOutOfTheBody() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new BasicAuthConnector()));
        stubAcmeCredentials();
        ArgumentCaptor<HttpEntity> request = stubTokenResponses(Map.of("access_token", "a2", "expires_in", 3600));

        service.refreshAccessToken(oauthConnection("acme", null), "refresh-456");

        assertThat(request.getValue().getHeaders().getFirst(HttpHeaders.AUTHORIZATION)).isEqualTo(ACME_BASIC);
        assertNoClientCredentialsInBody(request.getValue());
        MultiValueMapAssertHelper.assertContains(request.getValue(), "grant_type", "refresh_token");
        MultiValueMapAssertHelper.assertContains(request.getValue(), "refresh_token", "refresh-456");
    }

    // ---- rotating refresh tokens ----

    private void stubAcmeCredentials() {
        when(environment.getProperty("ACME_OAUTH_CLIENT_ID", "")).thenReturn("acme-client-id");
        when(environment.getProperty("ACME_OAUTH_CLIENT_SECRET", "")).thenReturn("acme-client-secret");
    }

    /** Answers each token-endpoint call with the next response, capturing every request made. */
    @SuppressWarnings({"unchecked", "rawtypes"})
    private ArgumentCaptor<HttpEntity> stubTokenResponses(Map<String, Object> first, Map<String, Object>... rest) {
        ArgumentCaptor<HttpEntity> captor = ArgumentCaptor.forClass(HttpEntity.class);
        ResponseEntity[] following = new ResponseEntity[rest.length];
        for (int i = 0; i < rest.length; i++) {
            following[i] = ResponseEntity.ok(rest[i]);
        }
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                captor.capture(), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(first), following);
        return captor;
    }

    @Test
    @SuppressWarnings("rawtypes")
    void refresh_persistsARotatedRefreshToken_andTheNextRefreshPresentsIt() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        // Both responses are already expired on arrival so the second refresh is not short-circuited.
        ArgumentCaptor<HttpEntity> requests = stubTokenResponses(
                Map.of("access_token", "a1", "refresh_token", "rotated-1", "expires_in", 1),
                Map.of("access_token", "a2", "refresh_token", "rotated-2", "expires_in", 1));
        Connection conn = oauthConnection("acme", null);

        // The caller holds the token it read at the start; the second caller reads the store afresh, as
        // a real caller would by decrypting the connection.
        service.refreshAccessToken(conn, tokenStore.refreshToken);
        assertThat(tokenStore.refreshToken).isEqualTo("rotated-1");
        service.refreshAccessToken(conn, tokenStore.refreshToken);

        assertThat(requests.getAllValues()).hasSize(2);
        MultiValueMapAssertHelper.assertContains(requests.getAllValues().get(0), "refresh_token", "refresh-456");
        MultiValueMapAssertHelper.assertContains(requests.getAllValues().get(1), "refresh_token", "rotated-1");
        assertThat(tokenStore.refreshToken).isEqualTo("rotated-2");
        verify(connectionService).updateTokens(any(Connection.class), eq("a1"), eq("rotated-1"), any(OffsetDateTime.class));
        verify(connectionService).updateTokens(any(Connection.class), eq("a2"), eq("rotated-2"), any(OffsetDateTime.class));
    }

    @Test
    void refresh_withoutARefreshTokenInTheResponse_keepsTheStoredOne() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        stubTokenResponses(Map.of("access_token", "a1", "expires_in", 3600));

        service.refreshAccessToken(oauthConnection("acme", null), "refresh-456");

        assertThat(tokenStore.accessToken).isEqualTo("a1");
        assertThat(tokenStore.refreshToken).isEqualTo("refresh-456");
        verify(connectionService).updateTokens(any(Connection.class), eq("a1"), isNull(), any(OffsetDateTime.class));
    }

    @Test
    void withFreshToken_returnsAContextCarryingTheRotatedRefreshToken() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        stubTokenResponses(Map.of("access_token", "a1", "refresh_token", "rotated-1", "expires_in", 3600));

        com.conductor.integration.ConnectionContext fresh = service.withFreshToken(
                oauthConnection("acme", null), context("stale", java.time.Instant.now().minusSeconds(60)));

        assertThat(fresh.accessToken()).isEqualTo("a1");
        assertThat(fresh.refreshToken()).isEqualTo("rotated-1");
    }

    @Test
    void refresh_byACallerHoldingAStaleRefreshToken_returnsTheStoredAccessTokenWithoutCallingTheProvider() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        // Another caller already refreshed: the store holds the rotated token and a fresh access token.
        tokenStore.accessToken = "winner-access";
        tokenStore.refreshToken = "rotated-by-winner";
        tokenStore.expiresAt = java.time.Instant.now().plusSeconds(3600);

        com.conductor.integration.ConnectionContext fresh = service.withFreshToken(
                oauthConnection("acme", null), context("stale", java.time.Instant.now().minusSeconds(60)));

        assertThat(fresh.accessToken()).isEqualTo("winner-access");
        assertThat(fresh.refreshToken()).isEqualTo("rotated-by-winner");
        verify(restTemplate, never()).exchange(anyString(), any(HttpMethod.class), any(HttpEntity.class), eq(Map.class));
        verify(connectionService, never()).updateTokens(any(), any(), any(), any());
    }

    @Test
    void refresh_takesTheRefreshLockForTheConnection() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        stubTokenResponses(Map.of("access_token", "a1", "expires_in", 3600));

        service.refreshAccessToken(oauthConnection("acme", null), "refresh-456");

        verify(connectionService).withTokenRefreshLock(eq("conn-1"), any());
    }

    @Test
    void refresh_copiesTheRotatedCredentialsOntoTheCallersOwnConnection() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        stubTokenResponses(Map.of("access_token", "a1", "refresh_token", "rotated-1", "expires_in", 3600));
        Connection callersCopy = oauthConnection("acme", null);
        callersCopy.setEncryptedRefreshToken("enc:refresh-456");

        service.refreshAccessToken(callersCopy, tokenStore.refreshToken);

        // The refresh persisted on the instance re-read under the lock; the caller's detached copy must now
        // carry the same tokens, so saving it later cannot write the dead refresh token back.
        assertThat(callersCopy.getEncryptedRefreshToken()).isEqualTo("enc:rotated-1");
        assertThat(callersCopy.getEncryptedAccessToken()).isEqualTo("enc:a1");
        assertThat(callersCopy.getTokenExpiresAt()).isNotNull();
    }

    @Test
    void refresh_afterAnotherCallerRotatedTheTokenButLeftItStale_refreshesWithTheStoredRefreshToken() {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        ArgumentCaptor<HttpEntity> requests = stubTokenResponses(
                Map.of("access_token", "a2", "refresh_token", "rotated-3", "expires_in", 3600));
        // Another caller rotated the refresh token, but the access token stored with it is already expired.
        tokenStore.accessToken = "stale-access";
        tokenStore.refreshToken = "rotated-by-other";
        tokenStore.expiresAt = java.time.Instant.now().minusSeconds(30);

        service.refreshAccessToken(oauthConnection("acme", null), "dead-presented-token");

        assertThat(requests.getAllValues()).hasSize(1);
        MultiValueMapAssertHelper.assertContains(requests.getValue(), "refresh_token", "rotated-by-other");
        assertThat(tokenStore.accessToken).isEqualTo("a2");
    }

    @Test
    void refresh_serialisesSameInstanceCallersBeforeTheyTakeTheDatabaseLock() throws Exception {
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(new FakeOAuth2Connector()));
        stubAcmeCredentials();
        java.util.concurrent.CountDownLatch firstInProvider = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch releaseProvider = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicInteger providerCalls = new java.util.concurrent.atomic.AtomicInteger();
        java.util.concurrent.atomic.AtomicInteger lockEntries = new java.util.concurrent.atomic.AtomicInteger();
        org.mockito.Mockito.lenient().when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"),
                eq(HttpMethod.POST), any(HttpEntity.class), eq(Map.class))).thenAnswer(inv -> {
            providerCalls.incrementAndGet();
            firstInProvider.countDown();
            releaseProvider.await(10, java.util.concurrent.TimeUnit.SECONDS);
            return ResponseEntity.ok(Map.of("access_token", "a1", "refresh_token", "rotated-1", "expires_in", 3600));
        });
        // Count how many callers have reached the (database) refresh lock.
        org.mockito.Mockito.lenient().doAnswer(inv -> {
            lockEntries.incrementAndGet();
            Connection locked = new Connection();
            locked.setId(inv.getArgument(0));
            @SuppressWarnings("unchecked")
            java.util.function.Function<Connection, Object> action = inv.getArgument(1);
            return action.apply(locked);
        }).when(connectionService).withTokenRefreshLock(anyString(), any());

        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> service.refreshAccessToken(oauthConnection("acme", null), "refresh-456"));
            assertThat(firstInProvider.await(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            var second = pool.submit(() -> service.refreshAccessToken(oauthConnection("acme", null), "refresh-456"));

            Thread.sleep(300);
            // The second caller is queued on the in-JVM gate: it has not entered the transactional lock, so
            // it holds no database connection while it waits.
            assertThat(lockEntries.get()).isEqualTo(1);
            assertThat(second.isDone()).isFalse();

            // The first refresh stores a long-lived token; the second then finds it and calls no provider.
            releaseProvider.countDown();
            assertThat(first.get(10, java.util.concurrent.TimeUnit.SECONDS)).isEqualTo("a1");
            assertThat(second.get(10, java.util.concurrent.TimeUnit.SECONDS)).isEqualTo("a1");

            assertThat(providerCalls.get()).as("one provider call for two callers").isEqualTo(1);
            assertThat(service.refreshGateCount()).as("gates are cleaned up").isZero();
        } finally {
            releaseProvider.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void aDifferentConnectorsRefreshRejectionRulesAreItsOwn_defaultIsInvalidGrantInTheBody() {
        OAuth2Connector defaults = new FakeOAuth2Connector();
        assertThat(defaults.isRefreshTokenRejected(400, "{\"error\":\"invalid_grant\"}")).isTrue();
        assertThat(defaults.isRefreshTokenRejected(400, "{\"code\":2,\"message\":\"bad\"}")).isFalse();
        assertThat(defaults.isRefreshTokenRejected(401, null)).isFalse();
    }

    @Test
    void refreshRejectedByTheConnectorsOwnRuleIsReauthRequiredAndMarksTheConnectionUnhealthy() {
        OAuth2Connector pinterestLike = new FakeOAuth2Connector() {
            @Override
            public boolean isRefreshTokenRejected(int status, String body) { return status == 400; }
        };
        when(connectorRegistry.findOAuth2("acme")).thenReturn(Optional.of(pinterestLike));
        stubAcmeCredentials();
        when(restTemplate.exchange(eq("https://acme.example.com/oauth/token"), eq(HttpMethod.POST),
                any(HttpEntity.class), eq(Map.class)))
                .thenThrow(HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request", new HttpHeaders(),
                        "{\"code\":2,\"message\":\"Invalid refresh token\"}".getBytes(), null));

        assertThatThrownBy(() -> service.refreshAccessToken(oauthConnection("acme", null), "refresh-456"))
                .isInstanceOf(OAuthReauthRequiredException.class);
        verify(connectionHealthService).markUnhealthy(eq("conn-1"), anyString());
    }
}
