package com.conductor.controller;

import com.conductor.config.SecurityConfig;
import com.conductor.entity.MemberRole;
import com.conductor.entity.ProjectMember;
import com.conductor.entity.Connection;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectApiKey;
import com.conductor.entity.User;
import com.conductor.exception.GlobalExceptionHandler;
import com.conductor.exception.BusinessException;
import com.conductor.integration.AuthType;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.connector.tiktok.TikTokConnector;
import com.conductor.service.ConnectorAppCredentialService;
import com.conductor.integration.Capability;
import com.conductor.integration.Connector;
import com.conductor.integration.ConnectorCategory;
import com.conductor.integration.ConnectorConfigField;
import com.conductor.integration.ConnectorMetadata;
import com.conductor.integration.ConnectorSpec;
import com.conductor.integration.DecryptedCredentials;
import com.conductor.integration.FieldType;
import com.conductor.integration.IngestSpec;
import com.conductor.integration.IntegrationToolSpec;
import com.conductor.integration.connector.GcpBillingConnector;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.ingest.ConnectorFeed;
import com.conductor.integration.ingest.ConnectorFeedRepository;
import com.conductor.integration.ingest.ConnectorFeedStatus;
import com.conductor.repository.ConnectionDataCacheRepository;
import com.conductor.repository.ProjectApiKeyRepository;
import com.conductor.repository.UserApiKeyRepository;
import com.conductor.workflow.RunTokenService;
import com.conductor.repository.UserRepository;
import com.conductor.repository.WebhookEventRepository;
import com.conductor.service.ConnectionService;
import com.conductor.service.IntegrationFetchService;
import com.conductor.service.JwtService;
import com.conductor.service.OAuthFlowService;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.service.ProjectSecurityService;
import com.fasterxml.jackson.core.type.TypeReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(IntegrationController.class)
@Import({SecurityConfig.class, GlobalExceptionHandler.class, ProjectSecurityService.class})
class IntegrationControllerTikTokSandboxTest {

    private static final String PROJECT_ID = "proj-1";
    private static final String AUTHORIZE = "/api/v1/projects/" + PROJECT_ID + "/integrations/tiktok/oauth/authorize";
    private static final String SANDBOX_SECRET = "sbx-secret-value";

    @Autowired private MockMvc mockMvc;

    @MockitoBean private ConnectorRegistry connectorRegistry;
    @MockitoBean private ConnectionService connectionService;
    @MockitoBean private com.conductor.service.ConnectionHealthService connectionHealthService;
    @MockitoBean private IntegrationFetchService fetchService;
    @MockitoBean private OAuthFlowService oAuthFlowService;
    @MockitoBean private com.conductor.service.ConnectionDisconnectService connectionDisconnectService;
    @MockitoBean private ConnectionDataCacheRepository cacheRepository;
    @MockitoBean private WebhookEventRepository webhookEventRepository;
    @MockitoBean private ProjectMemberRepository projectMemberRepository;
    @MockitoBean private ConnectorFeedRepository connectorFeedRepository;
    @MockitoBean private GcpBillingConnector gcpBillingConnector;
    @MockitoBean private com.conductor.service.ConnectorAppCredentialService appCredentialService;
    @MockitoBean private com.conductor.service.ConnectorAppCredentialVerificationService appCredentialVerificationService;
    @MockitoBean private com.fasterxml.jackson.databind.ObjectMapper objectMapper;
    @MockitoBean private com.conductor.agent.tool.RemoteMcpToolProvider remoteMcpToolProvider;

    @MockitoBean private JwtService jwtService;
    @MockitoBean private UserRepository userRepository;
    @MockitoBean private ProjectApiKeyRepository projectApiKeyRepository;
    @MockitoBean private UserApiKeyRepository userApiKeyRepository;
    @MockitoBean private RunTokenService runTokenService;

    private final TikTokConnector tiktok = new TikTokConnector();

    @BeforeEach
    void setUp() {
        User user = new User();
        user.setId("member-user-id");
        user.setEmail("member@example.com");
        user.setName("Member User");
        when(jwtService.validateToken("member-token")).thenReturn(true);
        when(jwtService.getUserIdFromToken("member-token")).thenReturn("member-user-id");
        when(userRepository.findById("member-user-id")).thenReturn(Optional.of(user));
        when(connectorRegistry.getById("tiktok")).thenReturn(Optional.of(tiktok));
        when(connectorRegistry.findOAuth2("tiktok")).thenReturn(Optional.of(tiktok));
        when(oAuthFlowService.oauthCallbackUri("tiktok")).thenReturn("http://localhost/cb");
        when(oAuthFlowService.buildAuthorizationUrl(anyString(), eq("tiktok"), anyString(), anyString()))
                .thenReturn("https://www.tiktok.com/v2/auth/authorize/?client_key=k");
    }

    private void role(MemberRole role) {
        ProjectMember member = new ProjectMember();
        member.setRole(role);
        when(projectMemberRepository.findByProjectIdAndUserId(PROJECT_ID, "member-user-id"))
                .thenReturn(Optional.of(member));
    }

    private org.springframework.test.web.servlet.ResultActions authorize(String body) throws Exception {
        var request = post(AUTHORIZE).header("Authorization", "Bearer member-token");
        if (body != null) {
            request = request.contentType(MediaType.APPLICATION_JSON).content(body);
        }
        return mockMvc.perform(request);
    }

    @Test
    void admin_sandboxAuthorize_startsTheSandboxFlow() throws Exception {
        role(MemberRole.ADMIN);

        authorize("{\"environment\":\"sandbox\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authorizationUrl").exists());

        verify(oAuthFlowService).buildAuthorizationUrl(PROJECT_ID, "tiktok", "http://localhost/cb", "sandbox");
    }

    @Test
    void creator_sandboxAuthorize_returns403_andNothingStarts() throws Exception {
        role(MemberRole.CREATOR);

        authorize("{\"environment\":\"sandbox\"}").andExpect(status().isForbidden());

        verify(oAuthFlowService, never()).buildAuthorizationUrl(anyString(), anyString(), anyString(), anyString());
    }

    @Test
    void reviewer_sandboxAuthorize_returns403() throws Exception {
        role(MemberRole.REVIEWER);

        authorize("{\"environment\":\"sandbox\"}").andExpect(status().isForbidden());

        verify(oAuthFlowService, never()).buildAuthorizationUrl(anyString(), anyString(), anyString(), anyString());
    }

    @Test
    void creator_productionAuthorize_stillWorks_withOrWithoutABody() throws Exception {
        role(MemberRole.CREATOR);

        authorize(null).andExpect(status().isOk());
        authorize("{\"environment\":\"production\"}").andExpect(status().isOk());
        authorize("{}").andExpect(status().isOk());

        verify(oAuthFlowService, org.mockito.Mockito.times(3))
                .buildAuthorizationUrl(PROJECT_ID, "tiktok", "http://localhost/cb", "production");
    }

    @Test
    void sandboxAuthorize_withThePairUnset_returns400() throws Exception {
        role(MemberRole.ADMIN);
        when(oAuthFlowService.buildAuthorizationUrl(PROJECT_ID, "tiktok", "http://localhost/cb", "sandbox"))
                .thenThrow(new BusinessException("A Sandbox app is not configured for connector 'tiktok'"));

        authorize("{\"environment\":\"sandbox\"}").andExpect(status().isBadRequest());
    }

    @Test
    void unknownEnvironment_returns400_andNothingStarts() throws Exception {
        role(MemberRole.ADMIN);

        authorize("{\"environment\":\"staging\"}").andExpect(status().isBadRequest());

        verify(oAuthFlowService, never()).buildAuthorizationUrl(anyString(), anyString(), anyString(), anyString());
    }

    @Test
    void connectorList_reportsSandboxAvailability_andNeverTheSandboxSecret() throws Exception {
        when(projectMemberRepository.existsByProjectIdAndUserId(PROJECT_ID, "member-user-id")).thenReturn(true);
        when(connectorRegistry.getAll()).thenReturn(List.of(tiktok));
        when(connectionService.list(PROJECT_ID, "tiktok")).thenReturn(List.of());
        when(appCredentialService.statuses(eq(PROJECT_ID), any())).thenReturn(List.of(
                new ConnectorAppCredentialService.AppCredentialStatus("tiktok",
                        ConnectorAppCredentialService.CredentialSource.DEPLOYMENT, null, null, List.of(),
                        null, null, OAuth2Connector.AppOwnership.DEPLOYMENT_ONLY, false)));

        var result = mockMvc.perform(get("/api/v1/projects/" + PROJECT_ID + "/integrations/catalog")
                        .header("Authorization", "Bearer member-token"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();

        assertThat(result).contains("\"sandboxAvailable\":false").doesNotContain(SANDBOX_SECRET);
    }

    @Test
    void connectionList_exposesAppEnvironment_withNoStoredValueReadingAsProduction() throws Exception {
        when(projectMemberRepository.existsByProjectIdAndUserId(PROJECT_ID, "member-user-id")).thenReturn(true);
        Connection sandbox = new Connection();
        sandbox.setId("c-sbx");
        sandbox.setConnectorId("tiktok");
        sandbox.setStatus("ACTIVE");
        sandbox.setConfigJson("{\"appEnvironment\":\"sandbox\"}");
        Connection legacy = new Connection();
        legacy.setId("c-legacy");
        legacy.setConnectorId("tiktok");
        legacy.setStatus("ACTIVE");
        when(connectionService.list(PROJECT_ID, "tiktok")).thenReturn(List.of(sandbox, legacy));
        when(objectMapper.readValue(eq("{\"appEnvironment\":\"sandbox\"}"),
                any(com.fasterxml.jackson.core.type.TypeReference.class)))
                .thenReturn(Map.of("appEnvironment", "sandbox"));

        var result = mockMvc.perform(get("/api/v1/projects/" + PROJECT_ID + "/integrations/tiktok/connections")
                        .header("Authorization", "Bearer member-token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].appEnvironment").value("sandbox"))
                .andExpect(jsonPath("$[1].appEnvironment").value("production"))
                .andReturn().getResponse().getContentAsString();

        assertThat(result).doesNotContain(SANDBOX_SECRET);
    }

    @Test
    void connectionListAndDetail_carryAppEnvironmentForTikTokOnly_andNullForAnUnrecognisedValue() throws Exception {
        when(projectMemberRepository.existsByProjectIdAndUserId(PROJECT_ID, "member-user-id")).thenReturn(true);
        Connection odd = new Connection();
        odd.setId("c-odd");
        odd.setConnectorId("tiktok");
        odd.setStatus("ACTIVE");
        odd.setConfigJson("{\"appEnvironment\":\"Sandbox\"}");
        when(connectionService.list(PROJECT_ID, "tiktok")).thenReturn(List.of(odd));
        when(objectMapper.readValue(eq("{\"appEnvironment\":\"Sandbox\"}"),
                any(com.fasterxml.jackson.core.type.TypeReference.class)))
                .thenReturn(Map.of("appEnvironment", "Sandbox"));

        mockMvc.perform(get("/api/v1/projects/" + PROJECT_ID + "/integrations/tiktok/connections")
                        .header("Authorization", "Bearer member-token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].appEnvironment").doesNotExist());
    }

    @Test
    void nonTikTokConnections_haveNoAppEnvironmentInTheList() throws Exception {
        when(projectMemberRepository.existsByProjectIdAndUserId(PROJECT_ID, "member-user-id")).thenReturn(true);
        role(MemberRole.ADMIN);
        Connector other = mock(Connector.class);
        when(other.getSpec()).thenReturn(ConnectorSpec.none(false));
        when(connectorRegistry.getById("posthog")).thenReturn(Optional.of(other));
        when(connectorRegistry.findOAuth2("posthog")).thenReturn(Optional.empty());
        Connection c = new Connection();
        c.setId("c-ph");
        c.setProjectId(PROJECT_ID);
        c.setConnectorId("posthog");
        c.setStatus("ACTIVE");
        c.setConfigJson("{\"appEnvironment\":\"sandbox\"}");
        when(connectionService.list(PROJECT_ID, "posthog")).thenReturn(List.of(c));

        mockMvc.perform(get("/api/v1/projects/" + PROJECT_ID + "/integrations/posthog/connections")
                        .header("Authorization", "Bearer member-token"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].appEnvironment").doesNotExist());
    }
}
