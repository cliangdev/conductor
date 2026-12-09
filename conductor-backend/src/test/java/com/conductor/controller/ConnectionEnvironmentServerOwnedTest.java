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
class ConnectionEnvironmentServerOwnedTest {

    private static final String PROJECT_ID = "proj-1";
    private static final String CONNECTIONS = "/api/v1/projects/" + PROJECT_ID + "/integrations/tiktok/connections";
    private static final String STORED = "{\"appEnvironment\":\"production\"}";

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
    private Connection stored;

    @BeforeEach
    void setUp() throws Exception {
        User user = new User();
        user.setId("member-user-id");
        user.setEmail("member@example.com");
        user.setName("Member User");
        when(jwtService.validateToken("member-token")).thenReturn(true);
        when(jwtService.getUserIdFromToken("member-token")).thenReturn("member-user-id");
        when(userRepository.findById("member-user-id")).thenReturn(Optional.of(user));
        when(connectorRegistry.getById("tiktok")).thenReturn(Optional.of(tiktok));
        when(connectorRegistry.findOAuth2("tiktok")).thenReturn(Optional.of(tiktok));
        stored = new Connection();
        stored.setId("conn-1");
        stored.setProjectId(PROJECT_ID);
        stored.setConnectorId("tiktok");
        stored.setStatus("ACTIVE");
        stored.setConfigJson(STORED);
        when(connectionService.getById("conn-1", "tiktok")).thenReturn(Optional.of(stored));
        when(objectMapper.readValue(eq(STORED), any(com.fasterxml.jackson.core.type.TypeReference.class)))
                .thenReturn(Map.of("appEnvironment", "production"));
    }

    private void role(MemberRole role) {
        ProjectMember member = new ProjectMember();
        member.setRole(role);
        when(projectMemberRepository.findByProjectIdAndUserId(PROJECT_ID, "member-user-id"))
                .thenReturn(Optional.of(member));
    }

    private org.springframework.test.web.servlet.ResultActions patchConfig(String configJson) throws Exception {
        return mockMvc.perform(patch(CONNECTIONS + "/conn-1").header("Authorization", "Bearer member-token")
                .contentType(MediaType.APPLICATION_JSON).content("{\"config\":" + configJson + "}"));
    }

    @Test
    void creatorAndAdminCannotChangeTheEnvironmentThroughPatch() throws Exception {
        for (MemberRole role : new MemberRole[] {MemberRole.CREATOR, MemberRole.ADMIN}) {
            role(role);
            patchConfig("{\"appEnvironment\":\"sandbox\"}")
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString("appEnvironment")));
            patchConfig("{\"appEnvironment\":null}").andExpect(status().isBadRequest());
        }
        verify(connectionService, never()).updateConfig(any(), any());
    }

    @Test
    void patchRepeatingTheStoredValueIsAccepted() throws Exception {
        role(MemberRole.CREATOR);

        patchConfig("{\"appEnvironment\":\"production\"}").andExpect(status().isOk());

        verify(connectionService).updateConfig(eq(stored), eq(Map.of("appEnvironment", "production")));
    }

    @Test
    void patchOmittingTheEnvironmentLeavesItIntact() throws Exception {
        role(MemberRole.CREATOR);

        patchConfig("{\"note\":\"x\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.appEnvironment").value("production"));

        verify(connectionService).updateConfig(eq(stored), eq(Map.of("note", "x")));
        assertThat(stored.getConfigJson()).isEqualTo(STORED);
    }

    @Test
    void createCannotSetTheEnvironment() throws Exception {
        for (MemberRole role : new MemberRole[] {MemberRole.CREATOR, MemberRole.ADMIN}) {
            role(role);
            mockMvc.perform(post("/api/v1/projects/" + PROJECT_ID + "/integrations/tiktok/connections")
                            .header("Authorization", "Bearer member-token")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"configJson\":{\"appEnvironment\":\"sandbox\"}}"))
                    .andExpect(status().isBadRequest());
        }
        verify(connectionService, never()).updateConfig(any(), any());
        verify(connectionService, never()).create(any(), any(), any(), any(), any());
    }
}
