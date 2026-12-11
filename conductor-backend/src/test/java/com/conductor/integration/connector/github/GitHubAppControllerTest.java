package com.conductor.integration.connector.github;

import com.conductor.entity.Connection;
import com.conductor.entity.IntegrationOAuthState;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.generated.model.BindGithubPatRequest;
import com.conductor.generated.model.ConnectionResponse;
import com.conductor.generated.model.GithubRepositoriesResponse;
import com.conductor.integration.AuthType;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.IntegrationOAuthStateRepository;
import com.conductor.service.ConnectionService;
import com.conductor.service.ProjectSecurityService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.lenient;

@ExtendWith(MockitoExtension.class)
class GitHubAppControllerTest {

    private static final String PROJECT_ID = "proj-1";
    private static final String FRONTEND = "https://app.example.com";

    @Mock private GitHubAppService gitHubAppService;
    @Mock private ConnectionService connectionService;
    @Mock private ConnectionRepository connectionRepository;
    @Mock private IntegrationOAuthStateRepository stateRepository;
    @Mock private ProjectSecurityService projectSecurityService;

    private GitHubAppController controller;

    @BeforeEach
    void setUp() {
        controller = new GitHubAppController(gitHubAppService, connectionService, connectionRepository,
                stateRepository, projectSecurityService, new ObjectMapper());
        ReflectionTestUtils.setField(controller, "frontendUrl", FRONTEND);
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private void authenticateAs(String userId) {
        User user = new User();
        user.setId(userId);
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(user, null, List.of()));
    }

    // ---- #13 / #17: listRepositories is ADMIN/CREATOR only ----

    @Test
    void listRepositories_rejectsReviewer_withAccessDenied() {
        authenticateAs("reviewer-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "reviewer-1")).thenReturn(false);

        assertThatThrownBy(() -> controller.listGithubRepositories(PROJECT_ID, "conn-1"))
                .isInstanceOf(AccessDeniedException.class);

        verify(gitHubAppService, never()).listInstallationRepositories(anyString());
    }

    @Test
    void listRepositories_allowsAdminOrCreator_andReturnsRepos() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);

        Connection conn = new Connection();
        conn.setProjectId(PROJECT_ID);
        conn.setConfigJson("{\"installationId\":\"42\",\"accountLogin\":\"acme\","
                + "\"installationHtmlUrl\":\"https://github.com/x\",\"repositorySelection\":\"all\"}");
        when(connectionService.getById("conn-1", "github")).thenReturn(Optional.of(conn));
        when(gitHubAppService.listInstallationRepositories("42"))
                .thenReturn(List.of(new GitHubAppService.Repo("acme/secret", true)));

        ResponseEntity<GithubRepositoriesResponse> resp = controller.listGithubRepositories(PROJECT_ID, "conn-1");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        GithubRepositoriesResponse body = resp.getBody();
        assertThat(body).isNotNull();
        assertThat(body.getRepositories()).singleElement()
                .satisfies(r -> {
                    assertThat(r.getFullName()).isEqualTo("acme/secret");
                    assertThat(r.getPrivate()).isTrue();
                });
        assertThat(body.getAccountLogin()).isEqualTo("acme");
        assertThat(body.getRepositorySelection()).isEqualTo("all");
    }

    // ---- the anonymous callback never binds; it only forwards to the frontend route ----

    @Test
    void anonymousCallback_neverBinds_andForwardsEveryParameterToTheFrontendRoute() {
        ResponseEntity<Void> resp = controller.handleGithubSetupCallback("42", "install", "st-1", "c0de");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.FOUND);
        assertThat(resp.getHeaders().getLocation().toString()).isEqualTo(FRONTEND
                + "/app/integrations/github/callback?installation_id=42&setup_action=install&state=st-1&code=c0de");
        org.mockito.Mockito.verifyNoInteractions(connectionService, connectionRepository, stateRepository,
                gitHubAppService);
    }

    @Test
    void anonymousCallback_omitsAbsentParameters() {
        ResponseEntity<Void> resp = controller.handleGithubSetupCallback(null, null, null, null);

        assertThat(resp.getHeaders().getLocation().toString())
                .isEqualTo(FRONTEND + "/app/integrations/github/callback");
    }

    // ---- completeGithubInstallation: who may bind, and what proves the installation is theirs ----

    private IntegrationOAuthState stateStartedBy(String state, String userId) {
        IntegrationOAuthState row = new IntegrationOAuthState();
        row.setState(state);
        row.setProjectId(PROJECT_ID);
        row.setConnectorId("github");
        row.setExpiresAt(OffsetDateTime.now().plusMinutes(5));
        row.setConfigJson(Map.of("connectedBy", userId));
        when(stateRepository.findById(state)).thenReturn(Optional.of(row));
        return row;
    }

    private static com.conductor.generated.model.CompleteGithubInstallationRequest req(
            String installationId, String state, String code) {
        return new com.conductor.generated.model.CompleteGithubInstallationRequest()
                .installationId(installationId).state(state).code(code);
    }

    private static Connection connectionIn(String projectId) {
        Connection c = new Connection();
        c.setProjectId(projectId);
        return c;
    }

    private void assertRefused(Runnable call, HttpStatus status, String code) {
        assertThatThrownBy(call::run)
                .isInstanceOfSatisfying(com.conductor.exception.CodedException.class, e -> {
                    assertThat(e.status()).isEqualTo(status);
                    assertThat(e.code()).isEqualTo(code);
                });
        verify(connectionService, never()).create(any(), any(), any(), any(), any());
        verify(connectionService, never()).updateConfig(any(), any());
    }

    private void configured() {
        when(gitHubAppService.isUserAuthorizationConfigured()).thenReturn(true);
    }

    @Test
    void complete_refusesAStateStartedByAnotherUser_andLeavesItForItsOwner() {
        authenticateAs("victim");
        stateStartedBy("st-x", "attacker");

        assertRefused(() -> controller.completeGithubInstallation(req("7", "st-x", "code")),
                HttpStatus.FORBIDDEN, "github_state_other_user");
        verify(stateRepository, never()).deleteById(any());
        verify(gitHubAppService, never()).userInstallationIds(any());
    }

    @Test
    void complete_refusesAnUnknownOrExpiredState() {
        authenticateAs("admin-1");
        when(stateRepository.findById("nope")).thenReturn(Optional.empty());
        assertRefused(() -> controller.completeGithubInstallation(req("7", "nope", "c")),
                HttpStatus.BAD_REQUEST, "github_state_expired");

        IntegrationOAuthState old = stateStartedBy("old", "admin-1");
        old.setExpiresAt(OffsetDateTime.now().minusMinutes(1));
        assertRefused(() -> controller.completeGithubInstallation(req("7", "old", "c")),
                HttpStatus.BAD_REQUEST, "github_state_expired");
    }

    @Test
    void complete_refusesAUserWhoIsNoLongerAnEditorOfTheStatesProject() {
        authenticateAs("admin-1");
        stateStartedBy("st-1", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(false);

        assertRefused(() -> controller.completeGithubInstallation(req("7", "st-1", "c")),
                HttpStatus.FORBIDDEN, "github_not_editor");
    }

    @Test
    void complete_whenTheAppsOAuthClientIsNotConfigured_refusesANewInstallation() {
        authenticateAs("admin-1");
        stateStartedBy("st-2", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        when(gitHubAppService.isUserAuthorizationConfigured()).thenReturn(false);
        when(connectionRepository.findByConnectorIdAndConfigValue("github", "installationId", "7"))
                .thenReturn(List.of());

        assertRefused(() -> controller.completeGithubInstallation(req("7", "st-2", "code")),
                HttpStatus.SERVICE_UNAVAILABLE, "github_app_not_configured");
        verify(gitHubAppService, never()).getInstallation(anyString());
    }

    @Test
    void complete_whenNotConfigured_stillRefreshesAnInstallationThisProjectAlreadyHas() {
        authenticateAs("admin-1");
        stateStartedBy("st-3", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        Connection mine = connectionIn(PROJECT_ID);
        when(connectionRepository.findByConnectorIdAndConfigValue("github", "installationId", "7"))
                .thenReturn(List.of(mine));
        when(gitHubAppService.getInstallation("7"))
                .thenReturn(new GitHubAppService.InstallationInfo("acme", "https://github.com/x", "all"));

        controller.completeGithubInstallation(req("7", "st-3", null));

        verify(connectionService).updateConfig(eq(mine), any());
    }

    @Test
    void complete_refusesAMissingCode_sayingUserAuthorizationIsNotEnabled() {
        authenticateAs("admin-1");
        stateStartedBy("st-4", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        configured();

        assertThatThrownBy(() -> controller.completeGithubInstallation(req("7", "st-4", null)))
                .isInstanceOfSatisfying(com.conductor.exception.CodedException.class, e -> {
                    assertThat(e.code()).isEqualTo("github_authorization_required");
                    assertThat(e.getMessage()).contains("GitHub App user authorization is not enabled");
                });
        verify(connectionService, never()).create(any(), any(), any(), any(), any());
    }

    @Test
    void complete_refusesAnInstallationTheUserDoesNotHave() {
        authenticateAs("admin-1");
        stateStartedBy("st-5", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        configured();
        when(gitHubAppService.userInstallationIds("code-1")).thenReturn(Set.of("100"));
        when(connectionRepository.findByConnectorIdAndConfigValue(any(), any(), any())).thenReturn(List.of());

        assertRefused(() -> controller.completeGithubInstallation(req("7", "st-5", "code-1")),
                HttpStatus.FORBIDDEN, "github_installation_not_yours");
    }

    @Test
    void complete_refusesWhenTheCodeExchangeFails() {
        authenticateAs("admin-1");
        stateStartedBy("st-6", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        configured();
        when(gitHubAppService.userInstallationIds("bad")).thenThrow(new RuntimeException("bad_verification_code"));
        when(connectionRepository.findByConnectorIdAndConfigValue(any(), any(), any())).thenReturn(List.of());

        assertRefused(() -> controller.completeGithubInstallation(req("7", "st-6", "bad")),
                HttpStatus.BAD_REQUEST, "github_authorization_failed");
    }

    @Test
    void complete_refusesAnInstallationAlreadyBoundToAnotherProject() {
        authenticateAs("admin-1");
        stateStartedBy("st-7", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        configured();
        when(gitHubAppService.userInstallationIds("code")).thenReturn(Set.of("7"));
        when(connectionRepository.findByConnectorIdAndConfigValue("github", "installationId", "7"))
                .thenReturn(List.of(connectionIn("someone-elses-project")));

        assertRefused(() -> controller.completeGithubInstallation(req("7", "st-7", "code")),
                HttpStatus.CONFLICT, "github_installation_in_use");
    }

    @Test
    void complete_happyPath_bindsTheInstallationToTheStatesProjectAndConsumesTheState() {
        authenticateAs("admin-1");
        stateStartedBy("st-8", "admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        configured();
        when(gitHubAppService.userInstallationIds("good")).thenReturn(Set.of("7", "8"));
        when(connectionRepository.findByConnectorIdAndConfigValue("github", "installationId", "7"))
                .thenReturn(List.of());
        when(gitHubAppService.getInstallation("7"))
                .thenReturn(new GitHubAppService.InstallationInfo("acme", "https://github.com/x", "all"));
        Connection created = new Connection();
        created.setProjectId(PROJECT_ID);
        when(connectionService.create(eq(PROJECT_ID), eq("github"), any(), eq("acme"), eq("admin-1")))
                .thenReturn(created);

        var resp = controller.completeGithubInstallation(req("7", "st-8", "good"));

        assertThat(resp.getBody().getProjectId()).isEqualTo(PROJECT_ID);
        assertThat(resp.getBody().getAccountLogin()).isEqualTo("acme");
        verify(stateRepository).deleteById("st-8");
        verify(connectionService).create(eq(PROJECT_ID), eq("github"), any(), eq("acme"), eq("admin-1"));
    }

    // ---- #17: startInstallation requires ADMIN/CREATOR ----

    @Test
    void startInstallation_rejectsNonAdminCreator() {
        authenticateAs("reviewer-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "reviewer-1")).thenReturn(false);

        assertThatThrownBy(() -> controller.startGithubInstallation(PROJECT_ID))
                .isInstanceOf(AccessDeniedException.class);

        verify(stateRepository, never()).save(any());
    }

    // ---- bindGithubPat: bind, rebind, invalid token, ADMIN/CREATOR gate ----

    @Test
    void bindGithubPat_firstBind_createsPatConnection_withGitHubSourcedExpiry() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        when(connectionRepository.findByProjectIdAndConnectorId(PROJECT_ID, "github")).thenReturn(List.of());
        Instant githubExpiry = Instant.parse("2030-01-01T00:00:00Z");
        when(gitHubAppService.validatePersonalAccessToken("ghp_abc"))
                .thenReturn(new GitHubAppService.PatValidationResult("octocat", githubExpiry));
        Connection created = new Connection();
        created.setId("conn-pat");
        created.setProjectId(PROJECT_ID);
        created.setConnectorId("github");
        when(connectionService.createInNewTx(eq(PROJECT_ID), eq("github"), eq(AuthType.PAT), eq("PAT (@octocat)"), eq("admin-1")))
                .thenReturn(created);

        ResponseEntity<ConnectionResponse> resp =
                controller.bindGithubPat(PROJECT_ID, new BindGithubPatRequest().token("ghp_abc"));

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(resp.getBody()).isNotNull();
        assertThat(resp.getBody().getId()).isEqualTo("conn-pat");
        verify(connectionService).updateLabel(created, "PAT (@octocat)");
        verify(connectionService).storeTokens(eq(created), eq("ghp_abc"), isNull(),
                eq(githubExpiry.atOffset(ZoneOffset.UTC)));
    }

    @Test
    void bindGithubPat_noExpiryHeader_fallsBackToRequestExpiresAt() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        when(connectionRepository.findByProjectIdAndConnectorId(PROJECT_ID, "github")).thenReturn(List.of());
        when(gitHubAppService.validatePersonalAccessToken("ghp_classic"))
                .thenReturn(new GitHubAppService.PatValidationResult("octocat", null));
        Connection created = new Connection();
        created.setId("conn-pat");
        when(connectionService.createInNewTx(any(), any(), any(), any(), any())).thenReturn(created);
        OffsetDateTime requestExpiry = OffsetDateTime.now().plusDays(30);

        controller.bindGithubPat(PROJECT_ID,
                new BindGithubPatRequest().token("ghp_classic").expiresAt(requestExpiry));

        verify(connectionService).storeTokens(created, "ghp_classic", null, requestExpiry);
    }

    @Test
    void bindGithubPat_rebind_updatesExistingRow_doesNotCreateSecondConnection() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        Connection existing = new Connection();
        existing.setId("conn-pat");
        existing.setProjectId(PROJECT_ID);
        existing.setConnectorId("github");
        existing.setAuthType(AuthType.PAT.name());
        existing.setStatus("ACTIVE");
        when(connectionRepository.findByProjectIdAndConnectorId(PROJECT_ID, "github")).thenReturn(List.of(existing));
        when(gitHubAppService.validatePersonalAccessToken("ghp_new"))
                .thenReturn(new GitHubAppService.PatValidationResult("octocat", null));

        ResponseEntity<ConnectionResponse> resp =
                controller.bindGithubPat(PROJECT_ID, new BindGithubPatRequest().token("ghp_new"));

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        // No second connection created — the existing ACTIVE PAT row is updated in place, so this
        // never hits uq_connection_pat_per_project_connector.
        verify(connectionService, never()).createInNewTx(any(), any(), any(), any(), any());
        verify(connectionService).updateLabel(existing, "PAT (@octocat)");
        verify(connectionService).storeTokens(existing, "ghp_new", null, null);
    }

    @Test
    void bindGithubPat_concurrentFirstBind_losesInsertRace_recoversByReReadingWinningRow() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        when(gitHubAppService.validatePersonalAccessToken("ghp_race"))
                .thenReturn(new GitHubAppService.PatValidationResult("octocat", null));

        Connection winning = new Connection();
        winning.setId("conn-pat-winner");
        winning.setProjectId(PROJECT_ID);
        winning.setConnectorId("github");
        winning.setAuthType(AuthType.PAT.name());
        winning.setStatus("ACTIVE");

        // First read: no PAT connection yet (both racers see this). The insert then loses the race
        // against a concurrent bind that committed first.
        when(connectionRepository.findByProjectIdAndConnectorId(PROJECT_ID, "github"))
                .thenReturn(List.of())
                .thenReturn(List.of(winning));
        when(connectionService.createInNewTx(eq(PROJECT_ID), eq("github"), eq(AuthType.PAT), anyString(), eq("admin-1")))
                .thenThrow(new org.springframework.dao.DataIntegrityViolationException("uq_connection_pat_per_project_connector"));

        ResponseEntity<ConnectionResponse> resp =
                controller.bindGithubPat(PROJECT_ID, new BindGithubPatRequest().token("ghp_race"));

        // No 500 — recovers onto the winning row instead of propagating the constraint violation.
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(resp.getBody()).isNotNull();
        assertThat(resp.getBody().getId()).isEqualTo("conn-pat-winner");
        verify(connectionService).storeTokens(eq(winning), eq("ghp_race"), isNull(), isNull());
    }

    @Test
    void bindGithubPat_invalidToken_bubblesActionableBusinessException() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);
        when(gitHubAppService.validatePersonalAccessToken("bad-token"))
                .thenThrow(new BusinessException("GitHub rejected this token — check it's valid and hasn't expired"));

        assertThatThrownBy(() -> controller.bindGithubPat(PROJECT_ID, new BindGithubPatRequest().token("bad-token")))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("GitHub rejected this token");

        verify(connectionRepository, never()).findByProjectIdAndConnectorId(any(), any());
        verify(connectionService, never()).storeTokens(any(), any(), any(), any());
    }

    @Test
    void bindGithubPat_blankToken_throwsBusinessException() {
        authenticateAs("admin-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "admin-1")).thenReturn(true);

        assertThatThrownBy(() -> controller.bindGithubPat(PROJECT_ID, new BindGithubPatRequest().token("  ")))
                .isInstanceOf(BusinessException.class);

        verify(gitHubAppService, never()).validatePersonalAccessToken(anyString());
    }

    @Test
    void bindGithubPat_rejectsNonAdminCreator() {
        authenticateAs("reviewer-1");
        when(projectSecurityService.isEditor(PROJECT_ID, "reviewer-1")).thenReturn(false);

        assertThatThrownBy(() -> controller.bindGithubPat(PROJECT_ID, new BindGithubPatRequest().token("ghp_abc")))
                .isInstanceOf(AccessDeniedException.class);

        verify(gitHubAppService, never()).validatePersonalAccessToken(anyString());
    }
}
