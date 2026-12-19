package com.conductor.service;

import com.conductor.entity.User;
import com.conductor.generated.v2.model.PublishTargetOption;
import com.conductor.repository.ConnectionRepository;
import com.conductor.service.publish.PublishPlatformRegistry;
import com.conductor.v2.controller.PublishTargetController;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** COND-98 TP-11: publish-target options say which TikTok app a connection was authorized under. */
class PublishTargetSandboxTest {

    private static final String PROJECT = "project-1";

    private ConnectionRepository connectionRepository;
    private PublishTargetService service;
    private User caller;

    @BeforeEach
    void setUp() {
        connectionRepository = mock(ConnectionRepository.class);
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        caller = new User();
        caller.setId("user-1");
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(caller, null, List.of()));
        when(security.isProjectMember(PROJECT, "user-1")).thenReturn(true);
        service = new PublishTargetService(new PublishPlatformRegistry(), connectionRepository,
                mock(com.conductor.repository.PostPublishTargetRepository.class),
                mock(com.conductor.repository.PostPublishTargetAssetRepository.class),
                mock(com.conductor.repository.AssetRepository.class),
                mock(com.conductor.repository.WorkItemRepository.class), security,
                mock(PublishBundleGuard.class),
                new PublishTargetMediaResolver(mock(com.conductor.repository.AssetRepository.class),
                        mock(com.conductor.repository.PostPublishTargetAssetRepository.class)),
                new com.conductor.creative.CreativePlacementMedia(
                        mock(com.conductor.creative.CreativeRenderFrameRepository.class),
                        mock(com.conductor.creative.CreativeRepository.class)));
    }

    @AfterEach
    void clearAuth() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    void sandboxTikTokConnectionIsReportedAsSandboxAndOthersAsProductionOrNull() {
        stub(
                view("tt-sandbox", "tiktok", "{\"creatorNickname\":\"Acme\",\"appEnvironment\":\"sandbox\"}"),
                view("tt-prod", "tiktok", "{\"creatorNickname\":\"Acme\",\"appEnvironment\":\"production\"}"),
                view("tt-legacy", "tiktok", "{\"creatorNickname\":\"Acme\"}"),
                view("yt", "youtube", "{\"channelId\":\"c\",\"channelTitle\":\"Chan\"}"));

        List<PublishTargetOption> options = new PublishTargetController(service, null, null, null, null)
                .listProjectPublishTargets(PROJECT).getBody();

        assertThat(env(options, "tt-sandbox")).isEqualTo(PublishTargetOption.AppEnvironmentEnum.SANDBOX);
        assertThat(env(options, "tt-prod")).isEqualTo(PublishTargetOption.AppEnvironmentEnum.PRODUCTION);
        assertThat(env(options, "tt-legacy")).isEqualTo(PublishTargetOption.AppEnvironmentEnum.PRODUCTION);
        assertThat(env(options, "yt")).isNull();
    }

    private static PublishTargetOption.AppEnvironmentEnum env(List<PublishTargetOption> options, String connectionId) {
        return options.stream().filter(o -> connectionId.equals(o.getConnectionId())).findFirst().orElseThrow()
                .getAppEnvironment();
    }

    private void stub(ConnectionRepository.PublishableConnection... views) {
        when(connectionRepository.findPublishableByProjectIdAndConnectorIdIn(any(), any()))
                .thenReturn(List.of(views));
    }

    private static ConnectionRepository.PublishableConnection view(String id, String connector, String config) {
        return new ConnectionRepository.PublishableConnection() {
            public String getId() { return id; }
            public String getConnectorId() { return connector; }
            public String getConfigJson() { return config; }
            public String getStatus() { return "ACTIVE"; }
            public String getDisplayLabel() { return null; }
            public String getHealthStatus() { return null; }
            public String getHealthMessage() { return null; }
            public String getHealthDetail() { return null; }
        };
    }
}
