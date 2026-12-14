package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.entity.IntegrationOAuthState;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.connector.tiktok.TikTokConnector;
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
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestTemplate;

import java.time.OffsetDateTime;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@SuppressWarnings({"unchecked", "rawtypes"})
class OAuthFlowServiceTikTokEnvironmentTest {

    @Mock private IntegrationOAuthStateRepository oAuthStateRepository;
    @Mock private ConnectionService connectionService;
    @Mock private RestTemplate restTemplate;
    @Mock private ConnectorRegistry connectorRegistry;
    @Mock private Environment environment;
    @Mock private ConnectorAppCredentialRepository appCredentialRepository;
    @Mock private ProjectSecurityService projectSecurityService;
    @Mock private ConnectionHealthService connectionHealthService;

    private OAuthFlowService service;
    private final TikTokConnector connector = new TikTokConnector();

    @BeforeEach
    void setUp() {
        ConnectorAppCredentialService creds = new ConnectorAppCredentialService(
                appCredentialRepository, mock(CredentialService.class), environment, projectSecurityService);
        service = new OAuthFlowService(oAuthStateRepository, connectionService, connectorRegistry,
                creds, new ObjectMapper(), connectionHealthService, mock(ConnectionDisconnectService.class));
        ReflectionTestUtils.setField(service, "restTemplate", restTemplate);
        when(connectorRegistry.findOAuth2("tiktok")).thenReturn(Optional.of(connector));
        FakeTokenStore.expired("rt").install(connectionService);
    }

    private Connection connection(String configJson) {
        Connection conn = new Connection();
        conn.setId("conn-1");
        conn.setProjectId("proj-1");
        conn.setConnectorId("tiktok");
        if (configJson != null) {
            conn.setConfigJson(configJson);
        }
        return conn;
    }

    private ArgumentCaptor<HttpEntity> stubTokenEndpoint() {
        ArgumentCaptor<HttpEntity> captor = ArgumentCaptor.forClass(HttpEntity.class);
        when(restTemplate.exchange(anyString(), eq(HttpMethod.POST), captor.capture(), eq(Map.class)))
                .thenReturn((ResponseEntity) ResponseEntity.ok(Map.of("access_token", "new-access", "expires_in", 86400)));
        return captor;
    }

    private static String posted(ArgumentCaptor<HttpEntity> captor, String key) {
        return ((MultiValueMap<String, String>) captor.getValue().getBody()).getFirst(key);
    }

    @Test
    void refreshWithNoAppEnvironmentPostsTheProductionClientKey() {
        when(environment.getProperty("TIKTOK_CLIENT_KEY", "")).thenReturn("prod-key");
        when(environment.getProperty("TIKTOK_CLIENT_SECRET", "")).thenReturn("prod-secret");
        ArgumentCaptor<HttpEntity> captor = stubTokenEndpoint();

        service.refreshAccessToken(connection(null), "rt");

        assertThat(posted(captor, "client_key")).isEqualTo("prod-key");
        assertThat(posted(captor, "client_secret")).isEqualTo("prod-secret");
    }

    @Test
    void refreshOfASandboxConnectionPostsTheSandboxPairAndStoresTheToken() {
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("sbx-key");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("sbx-secret");
        ArgumentCaptor<HttpEntity> captor = stubTokenEndpoint();
        Connection conn = connection("{\"appEnvironment\":\"sandbox\"}");

        String token = service.refreshAccessToken(conn, "rt");

        assertThat(token).isEqualTo("new-access");
        assertThat(posted(captor, "client_key")).isEqualTo("sbx-key");
        assertThat(posted(captor, "client_secret")).isEqualTo("sbx-secret");
        verify(connectionService).updateTokens(any(Connection.class), eq("new-access"), org.mockito.ArgumentMatchers.isNull(), any(OffsetDateTime.class));
    }

    @Test
    void sandboxRefreshWithSandboxPairUnsetFailsInsteadOfFallingBackToProduction() {
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("");

        assertThatThrownBy(() -> service.refreshAccessToken(connection("{\"appEnvironment\":\"sandbox\"}"), "rt"))
                .hasMessageContaining("TIKTOK_SANDBOX_CLIENT_KEY");
    }

    @Test
    void unrecognisedAppEnvironmentFailsAndNeverPostsToTikTok() {
        for (String json : new String[] {"{\"appEnvironment\":\"Sandbox\"}", "{\"appEnvironment\":\"sandbox \"}",
                "{\"appEnvironment\":5}", "{not json"}) {
            assertThatThrownBy(() -> service.refreshAccessToken(connection(json), "rt"))
                    .isInstanceOf(com.conductor.integration.OAuthReauthRequiredException.class)
                    .hasMessageContaining("conn-1");
        }
        verifyNoInteractions(restTemplate);
    }

    @Test
    void withFreshTokenRaisesReauthForAnUnrecognisedAppEnvironmentInsteadOfReturningTheStaleToken() {
        Connection conn = connection("{\"appEnvironment\":\"Sandbox\"}");
        conn.setAuthType("OAUTH2");
        com.conductor.integration.ConnectionContext stale = new com.conductor.integration.ConnectionContext(
                "proj-1", "tiktok", "conn-1", "old", "rt", java.time.Instant.now().minusSeconds(60), Map.of(), null);

        assertThatThrownBy(() -> service.withFreshToken(conn, stale))
                .isInstanceOf(com.conductor.integration.OAuthReauthRequiredException.class)
                .hasMessageContaining("conn-1");
        verifyNoInteractions(restTemplate);
    }

    @Test
    void withFreshTokenStillReturnsTheStaleContextWhenNoAppCredentialsAreConfigured() {
        when(environment.getProperty("TIKTOK_CLIENT_KEY", "")).thenReturn("");
        when(environment.getProperty("TIKTOK_CLIENT_SECRET", "")).thenReturn("");
        Connection conn = connection(null);
        conn.setAuthType("OAUTH2");
        com.conductor.integration.ConnectionContext stale = new com.conductor.integration.ConnectionContext(
                "proj-1", "tiktok", "conn-1", "old", "rt", java.time.Instant.now().minusSeconds(60), Map.of(), null);

        assertThat(service.withFreshToken(conn, stale)).isSameAs(stale);
        verifyNoInteractions(restTemplate);
    }

    @Test
    void blankOrNullAppEnvironmentIsProduction() {
        when(environment.getProperty("TIKTOK_CLIENT_KEY", "")).thenReturn("prod-key");
        when(environment.getProperty("TIKTOK_CLIENT_SECRET", "")).thenReturn("prod-secret");
        ArgumentCaptor<HttpEntity> captor = stubTokenEndpoint();

        service.refreshAccessToken(connection("{\"appEnvironment\":null}"), "rt");
        service.refreshAccessToken(connection("{\"appEnvironment\":\" \"}"), "rt");

        assertThat(posted(captor, "client_key")).isEqualTo("prod-key");
    }

    // ---- authorize + callback: the environment rides the state row ---------------------------------

    private static final String REDIRECT = "http://localhost:8080/api/v1/oauth/callback";

    /** A TikTok whose completion hook names a creator without calling out. */
    private static class CreatorTikTok extends TikTokConnector {
        @Override
        public OAuthCompletion completeAuthorization(OAuthCompletionRequest request) {
            return new OAuthCompletion(null, null, "Rexipe",
                    Map.of("creatorUsername", "rexipe", "creatorNickname", "Rexipe"));
        }
    }

    private void sandboxPairSet() {
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("sbx-key");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("sbx-secret");
    }

    private void productionPairSet() {
        when(environment.getProperty("TIKTOK_CLIENT_KEY", "")).thenReturn("prod-key");
        when(environment.getProperty("TIKTOK_CLIENT_SECRET", "")).thenReturn("prod-secret");
    }

    private IntegrationOAuthState savedState() {
        ArgumentCaptor<IntegrationOAuthState> captor = ArgumentCaptor.forClass(IntegrationOAuthState.class);
        verify(oAuthStateRepository).save(captor.capture());
        return captor.getValue();
    }

    @Test
    void sandboxAuthorizeUsesTheSandboxClientKeyAndRecordsTheEnvironmentOnTheStateRow() {
        sandboxPairSet();

        String url = service.buildAuthorizationUrl("proj-1", "tiktok", REDIRECT, "sandbox");

        assertThat(url).contains("client_key=sbx-key").doesNotContain("prod-key").doesNotContain("sbx-secret");
        assertThat(savedState().getConfigJson()).containsEntry("appEnvironment", "sandbox");
    }

    @Test
    void authorizeWithNoEnvironmentIsProduction() {
        productionPairSet();

        String url = service.buildAuthorizationUrl("proj-1", "tiktok", REDIRECT);

        assertThat(url).contains("client_key=prod-key");
        assertThat(savedState().getConfigJson()).containsEntry("appEnvironment", "production");
    }

    @Test
    void sandboxAuthorizeWithThePairUnsetIsABusinessErrorAndWritesNoStateRow() {
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("");

        assertThatThrownBy(() -> service.buildAuthorizationUrl("proj-1", "tiktok", REDIRECT, "sandbox"))
                .isInstanceOf(com.conductor.exception.BusinessException.class);
        org.mockito.Mockito.verifyNoInteractions(oAuthStateRepository);
    }

    @Test
    void unknownEnvironmentIsABusinessErrorAndWritesNoStateRow() {
        assertThatThrownBy(() -> service.buildAuthorizationUrl("proj-1", "tiktok", REDIRECT, "Sandbox"))
                .isInstanceOf(com.conductor.exception.BusinessException.class);
        org.mockito.Mockito.verifyNoInteractions(oAuthStateRepository);
    }

    private IntegrationOAuthState stateRow(Map<String, Object> config) {
        IntegrationOAuthState st = new IntegrationOAuthState();
        st.setState("state-1");
        st.setProjectId("proj-1");
        st.setConnectorId("tiktok");
        st.setExpiresAt(OffsetDateTime.now().plusMinutes(5));
        st.setConfigJson(config);
        st.setRedirectUri(REDIRECT);
        when(oAuthStateRepository.findById("state-1")).thenReturn(Optional.of(st));
        return st;
    }

    private Connection freshConnection() {
        Connection fresh = connection(null);
        when(connectionService.create(eq("proj-1"), eq("tiktok"), any(), anyString(), any())).thenReturn(fresh);
        when(connectionService.list("proj-1", "tiktok")).thenReturn(java.util.List.of(fresh));
        return fresh;
    }

    @Test
    void callbackExchangesWithTheSandboxAppAndWritesAppEnvironmentOnTheConnection() {
        when(connectorRegistry.findOAuth2("tiktok")).thenReturn(Optional.of(new CreatorTikTok()));
        ReflectionTestUtils.setField(service, "frontendUrl", "http://localhost:3000");
        sandboxPairSet();
        ArgumentCaptor<HttpEntity> captor = stubTokenEndpoint();
        stateRow(Map.of("appEnvironment", "sandbox"));
        Connection fresh = freshConnection();

        service.handleCallback("code", "state-1", REDIRECT);

        assertThat(posted(captor, "client_key")).isEqualTo("sbx-key");
        assertThat(posted(captor, "client_secret")).isEqualTo("sbx-secret");
        ArgumentCaptor<Map<String, Object>> config = ArgumentCaptor.forClass(Map.class);
        verify(connectionService).updateConfig(eq(fresh), config.capture());
        assertThat(config.getValue()).containsEntry("appEnvironment", "sandbox")
                .containsEntry("creatorUsername", "rexipe");
    }

    @Test
    void callbackTakesTheEnvironmentFromTheStateRowNotFromAnEnvironmentParameter() {
        when(connectorRegistry.findOAuth2("tiktok")).thenReturn(Optional.of(new CreatorTikTok()));
        ReflectionTestUtils.setField(service, "frontendUrl", "http://localhost:3000");
        productionPairSet();
        ArgumentCaptor<HttpEntity> captor = stubTokenEndpoint();
        stateRow(Map.of("appEnvironment", "production"));
        Connection fresh = freshConnection();

        // A tampered callback URL carries environment=sandbox; the service API has no way to accept it,
        // and the state row (production) alone decides the app.
        service.handleCallback("code", "state-1", REDIRECT + "?environment=sandbox");

        assertThat(posted(captor, "client_key")).isEqualTo("prod-key");
        ArgumentCaptor<Map<String, Object>> config = ArgumentCaptor.forClass(Map.class);
        verify(connectionService).updateConfig(eq(fresh), config.capture());
        assertThat(config.getValue()).containsEntry("appEnvironment", "production");
    }

    @Test
    void callbackForAStateRowWithNoEnvironmentIsProduction() {
        when(connectorRegistry.findOAuth2("tiktok")).thenReturn(Optional.of(new CreatorTikTok()));
        ReflectionTestUtils.setField(service, "frontendUrl", "http://localhost:3000");
        productionPairSet();
        ArgumentCaptor<HttpEntity> captor = stubTokenEndpoint();
        stateRow(Map.of());
        freshConnection();

        service.handleCallback("code", "state-1", REDIRECT);

        assertThat(posted(captor, "client_key")).isEqualTo("prod-key");
    }
}
