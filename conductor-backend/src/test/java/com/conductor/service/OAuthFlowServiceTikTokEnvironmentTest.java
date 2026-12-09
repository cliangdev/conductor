package com.conductor.service;

import com.conductor.entity.Connection;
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
        verify(connectionService).updateAccessToken(eq(conn), eq("new-access"), any(OffsetDateTime.class));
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
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("conn-1");
        }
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
}
