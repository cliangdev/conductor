package com.conductor.integration.connector.tiktok;

import com.conductor.entity.Connection;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.integration.AuthType;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.service.ConnectionService;
import com.conductor.service.OAuthFlowService;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.util.UriComponentsBuilder;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The two-app switch against a real database, through the real authorize and callback path on the local
 * stack's stub TikTok connector (same creator username for every authorization, as a real person
 * connecting one account to both apps would have).
 */
@Transactional
class TikTokSandboxConnectionIT extends AbstractNoneWebIntegrationTest {

    private static final String REDIRECT = "http://localhost:8080/api/v1/oauth/callback";

    @Autowired private OAuthFlowService oAuthFlowService;
    @Autowired private ConnectionService connectionService;
    @Autowired private ConnectionRepository connectionRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private EntityManager entityManager;

    private String projectId;

    @BeforeEach
    void setUp() {
        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("sbx-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Sandbox IT");
        project.setKey("SB" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectRepository.save(project);
        projectId = project.getId();
    }

    private void authorize(String environment) {
        String url = environment == null
                ? oAuthFlowService.buildAuthorizationUrl(projectId, "tiktok", REDIRECT)
                : oAuthFlowService.buildAuthorizationUrl(projectId, "tiktok", REDIRECT, environment);
        var params = UriComponentsBuilder.fromUriString(url).build().getQueryParams();
        oAuthFlowService.handleCallback(params.getFirst("code"), params.getFirst("state"), REDIRECT);
        entityManager.flush();
        entityManager.clear();
    }

    private List<Connection> tiktokConnections() {
        return connectionService.list(projectId, "tiktok");
    }

    @Test
    void reauthorizingAProductionConnectionWithNoStoredEnvironmentStillMergesIntoTheSameRow() {
        // A Production connection as it exists today: no appEnvironment in its config.
        Connection legacy = connectionService.create(projectId, "tiktok", AuthType.OAUTH2, "tiktok", null);
        connectionService.updateConfig(legacy, java.util.Map.of("creatorUsername", "local.creator"));
        entityManager.flush();
        entityManager.clear();

        authorize(null);

        List<Connection> rows = tiktokConnections();
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).getId()).isEqualTo(legacy.getId());
    }

    @Test
    void sandboxAuthorizationOfTheSameAccountCreatesASecondConnectionAndLeavesProductionUntouched() {
        authorize("production");
        Connection production = tiktokConnections().get(0);
        String accessBefore = production.getEncryptedAccessToken();
        String refreshBefore = production.getEncryptedRefreshToken();
        assertThat(accessBefore).isNotBlank();

        authorize("sandbox");

        List<Connection> rows = tiktokConnections();
        assertThat(rows).hasSize(2);
        Connection prodAfter = connectionRepository.findById(production.getId()).orElseThrow();
        assertThat(prodAfter.getEncryptedAccessToken()).isEqualTo(accessBefore);
        assertThat(prodAfter.getEncryptedRefreshToken()).isEqualTo(refreshBefore);
        assertThat(prodAfter.getConfigJson()).containsPattern("\"appEnvironment\":\\s*\"production\"");
        Connection sandbox = rows.stream().filter(c -> !c.getId().equals(production.getId())).findFirst().orElseThrow();
        assertThat(sandbox.getConfigJson()).containsPattern("\"appEnvironment\":\\s*\"sandbox\"");
    }

    @Test
    void reauthorizingSandboxMergesIntoTheSandboxConnectionOnly() {
        authorize("production");
        authorize("sandbox");
        authorize("sandbox");

        assertThat(tiktokConnections()).hasSize(2);
    }
}
