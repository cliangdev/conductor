package com.conductor.integration.connector.github;

import com.conductor.entity.Connection;
import com.conductor.entity.IntegrationOAuthState;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.CodedException;
import com.conductor.generated.api.GithubApi;
import com.conductor.generated.model.BindGithubPatRequest;
import com.conductor.generated.model.CompleteGithubInstallationRequest;
import com.conductor.generated.model.CompleteGithubInstallationResponse;
import com.conductor.generated.model.ConnectionResponse;
import com.conductor.generated.model.GithubInstallUrlResponse;
import com.conductor.generated.model.GithubRepositoriesResponse;
import com.conductor.generated.model.GithubRepository;
import com.conductor.integration.AuthType;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.IntegrationOAuthStateRepository;
import com.conductor.service.ConnectionService;
import com.conductor.service.ProjectSecurityService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.UriComponentsBuilder;

import java.net.URI;
import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * GitHub App install lifecycle + repo listing, isolated to the github connector. Implements the generated
 * {@link GithubApi} interface (OpenAPI-first); the same URLs/verbs are declared in {@code openapi.yaml}
 * under the {@code github} tag. RESTful: an installation is created via the install redirect and confirmed
 * on the setup callback; repositories are a read-only sub-resource of a connection. Generic — works for any
 * GitHub account and any project; a connection is keyed by (projectId, installationId).
 *
 * Access control goes through {@link ProjectSecurityService} (per CLAUDE.md — always check membership/role
 * there). Connection lifecycle (create/update/delete) is ADMIN/CREATOR, and so are starting an installation
 * and listing repositories (repo listing is part of configuring the connection, and exposes the
 * installation's private-repo inventory, so it must not be open to plain members/reviewers).
 */
@RestController
public class GitHubAppController implements GithubApi {

    private static final Logger log = LoggerFactory.getLogger(GitHubAppController.class);
    private static final String CONNECTOR_ID = "github";
    static final String CALLBACK_ROUTE = "/app/integrations/github/callback";

    private final GitHubAppService gitHubAppService;
    private final ConnectionService connectionService;
    private final ConnectionRepository connectionRepository;
    private final IntegrationOAuthStateRepository stateRepository;
    private final ProjectSecurityService projectSecurityService;
    private final ObjectMapper objectMapper;

    @Value("${FRONTEND_URL:http://localhost:3000}")
    private String frontendUrl;

    public GitHubAppController(GitHubAppService gitHubAppService,
                               ConnectionService connectionService,
                               ConnectionRepository connectionRepository,
                               IntegrationOAuthStateRepository stateRepository,
                               ProjectSecurityService projectSecurityService,
                               ObjectMapper objectMapper) {
        this.gitHubAppService = gitHubAppService;
        this.connectionService = connectionService;
        this.connectionRepository = connectionRepository;
        this.stateRepository = stateRepository;
        this.projectSecurityService = projectSecurityService;
        this.objectMapper = objectMapper;
    }

    /** Begin an installation: returns the GitHub install URL (native account + repo picker). */
    @Override
    public ResponseEntity<GithubInstallUrlResponse> startGithubInstallation(String projectId) {
        User user = requireAdminOrCreator(projectId);
        if (!gitHubAppService.isConfigured()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "GitHub App is not configured on this server");
        }
        stateRepository.deleteByExpiresAtBefore(OffsetDateTime.now());

        String state = randomState();
        IntegrationOAuthState row = new IntegrationOAuthState();
        row.setState(state);
        row.setProjectId(projectId);
        row.setConnectorId(CONNECTOR_ID);
        row.setExpiresAt(OffsetDateTime.now().plusMinutes(10));
        Map<String, Object> stateConfig = new HashMap<>();
        stateConfig.put("connectedBy", user.getId());
        row.setConfigJson(stateConfig);
        stateRepository.save(row);

        return ResponseEntity.ok(new GithubInstallUrlResponse()
                .installUrl(gitHubAppService.buildInstallUrl(state)));
    }

    /**
     * Bind a project-level GitHub Personal Access Token — a second, project-owned credential
     * alongside the App connection, taking precedence over it at credential-resolution time (see
     * {@link com.conductor.service.ActiveConnectionResolver}) while ACTIVE. Validates the token
     * against GitHub before storing it (rejects a bad/revoked token immediately). Finds the single
     * ACTIVE PAT connection for this project, if any, and updates it in place (rebind/rotate);
     * otherwise creates one.
     *
     * <p>Race-safe the same way {@code ConnectionService#getOrCreateSingle} is: the real guarantee
     * is the partial unique index {@code uq_connection_pat_per_project_connector}. If two binds race
     * past the fast-path read, the loser's insert (isolated in {@code createInNewTx}'s own {@code
     * REQUIRES_NEW} tx) throws {@link DataIntegrityViolationException}; caught here and resolved by
     * re-reading the winning row instead of surfacing a raw 500.
     */
    @Override
    public ResponseEntity<ConnectionResponse> bindGithubPat(String projectId, BindGithubPatRequest request) {
        User user = requireAdminOrCreator(projectId);
        if (request == null || request.getToken() == null || request.getToken().isBlank()) {
            throw new BusinessException("token is required");
        }

        GitHubAppService.PatValidationResult validation =
                gitHubAppService.validatePersonalAccessToken(request.getToken());

        OffsetDateTime expiresAt = validation.expiresAt() != null
                ? validation.expiresAt().atOffset(ZoneOffset.UTC)
                : request.getExpiresAt();
        String label = request.getLabel() != null && !request.getLabel().isBlank()
                ? request.getLabel()
                : "PAT (@" + validation.login() + ")";

        Connection conn = findActivePat(projectId).orElseGet(() -> {
            try {
                return connectionService.createInNewTx(projectId, CONNECTOR_ID, AuthType.PAT, label, user.getId());
            } catch (DataIntegrityViolationException e) {
                // Lost the insert race against a concurrent bind — the winning row now exists.
                return findActivePat(projectId).orElseThrow(() -> e);
            }
        });

        connectionService.updateLabel(conn, label);
        connectionService.storeTokens(conn, request.getToken(), null, expiresAt);

        return ResponseEntity.status(HttpStatus.CREATED).body(toConnectionResponse(conn));
    }

    private Optional<Connection> findActivePat(String projectId) {
        return connectionRepository.findByProjectIdAndConnectorId(projectId, CONNECTOR_ID).stream()
                .filter(c -> AuthType.PAT.name().equals(c.getAuthType()) && "ACTIVE".equals(c.getStatus()))
                .findFirst();
    }

    /**
     * The legacy, anonymous Setup-URL target. It cannot tell who is completing the install, so it never binds:
     * it forwards the browser, query intact, to the frontend callback route, which POSTs to
     * {@link #completeGithubInstallation} with the signed-in user's token.
     */
    @Override
    public ResponseEntity<Void> handleGithubSetupCallback(String installationId, String setupAction, String state,
                                                          String code) {
        UriComponentsBuilder target = UriComponentsBuilder.fromUriString(frontendUrl + CALLBACK_ROUTE);
        if (installationId != null) target.queryParam("installation_id", installationId);
        if (setupAction != null) target.queryParam("setup_action", setupAction);
        if (state != null) target.queryParam("state", state);
        if (code != null) target.queryParam("code", code);
        return redirect(target.build().encode().toUriString());
    }

    /**
     * Finishes an install for the signed-in user. Trust model:
     * <ul>
     *   <li>{@code state} (random, single-use, 10 minutes) was created by {@link #startGithubInstallation} and
     *       records the Conductor user who started it. Only that same user may complete it, and they must
     *       still be an Admin or Editor of the state's project. Without this, an attacker could hand a victim
     *       a GitHub install link carrying the attacker's state and receive the victim's installation.</li>
     *   <li>{@code installationId} is only a claim. GitHub's {@code code} is exchanged for the installing
     *       user's token and the id must be in that user's {@code /user/installations}. This check is
     *       mandatory: without the app's OAuth client configured, no new installation is bound.</li>
     *   <li>An installation already connected to a different project is refused.</li>
     * </ul>
     */
    @Override
    public ResponseEntity<CompleteGithubInstallationResponse> completeGithubInstallation(
            CompleteGithubInstallationRequest request) {
        User user = currentUser();
        String installationId = request.getInstallationId();
        String state = request.getState();
        String code = request.getCode();

        IntegrationOAuthState row = stateRepository.findById(state).orElse(null);
        if (row == null || row.getExpiresAt().isBefore(OffsetDateTime.now())
                || !CONNECTOR_ID.equals(row.getConnectorId())) {
            if (row != null) stateRepository.deleteById(row.getState());
            throw new CodedException(HttpStatus.BAD_REQUEST, "github_state_expired",
                    "This GitHub connection attempt has expired. Start the connection again from Conductor.");
        }
        String projectId = row.getProjectId();
        String startedBy = row.getConfigJson() != null ? asString(row.getConfigJson().get("connectedBy")) : null;
        if (!user.getId().equals(startedBy)) {
            // The state is left alone: the person it belongs to can still finish their own attempt.
            log.warn("GitHub install: state started by another user was presented by {} (project {})",
                    user.getId(), projectId);
            throw new CodedException(HttpStatus.FORBIDDEN, "github_state_other_user",
                    "This GitHub connection was started by someone else. Start it again from Conductor.");
        }
        if (!projectSecurityService.isEditor(projectId, user.getId())) {
            throw new CodedException(HttpStatus.FORBIDDEN, "github_not_editor",
                    "You need the Editor or Admin role in this workspace to connect GitHub.");
        }
        stateRepository.deleteById(row.getState());

        List<Connection> holders = connectionRepository
                .findByConnectorIdAndConfigValue(CONNECTOR_ID, "installationId", installationId);
        boolean alreadyOurs = holders.stream().anyMatch(c -> c.getProjectId().equals(projectId));

        if (!gitHubAppService.isUserAuthorizationConfigured()) {
            if (!alreadyOurs) {
                log.warn("GitHub install: refusing new installation {} for project {}: GITHUB_APP_CLIENT_ID/SECRET "
                        + "are not configured", installationId, projectId);
                throw new CodedException(HttpStatus.SERVICE_UNAVAILABLE, "github_app_not_configured",
                        "GitHub connections are switched off on this server until its GitHub App is set up to "
                                + "verify who owns an installation. Ask the server's owner.");
            }
        } else {
            if (code == null || code.isBlank()) {
                throw new CodedException(HttpStatus.BAD_REQUEST, "github_authorization_required",
                        "GitHub App user authorization is not enabled, so GitHub did not say who you are. Turn on "
                                + "\"Request user authorization (OAuth) during installation\" in the GitHub App "
                                + "settings, then connect again.");
            }
            try {
                if (!gitHubAppService.userInstallationIds(code).contains(installationId)) {
                    log.warn("GitHub install: user {} does not own installation {} (project {})",
                            user.getId(), installationId, projectId);
                    throw new CodedException(HttpStatus.FORBIDDEN, "github_installation_not_yours",
                            "Your GitHub account does not have access to that installation.");
                }
            } catch (CodedException e) {
                throw e;
            } catch (RuntimeException e) {
                log.warn("GitHub install: authorization check failed for installation {} (project {}) - {}",
                        installationId, projectId, e.getMessage());
                throw new CodedException(HttpStatus.BAD_REQUEST, "github_authorization_failed",
                        "GitHub did not accept the authorization. Start the connection again.");
            }
        }

        if (holders.stream().anyMatch(c -> !c.getProjectId().equals(projectId))) {
            log.warn("GitHub install: installation {} already connected to another project (requested by {})",
                    installationId, projectId);
            throw new CodedException(HttpStatus.CONFLICT, "github_installation_in_use",
                    "That GitHub installation is already connected to another workspace.");
        }

        GitHubAppService.InstallationInfo info;
        try {
            info = gitHubAppService.getInstallation(installationId);
        } catch (RuntimeException e) {
            log.warn("GitHub install: getInstallation({}) failed for project {} - {}",
                    installationId, projectId, e.getMessage());
            throw new CodedException(HttpStatus.BAD_GATEWAY, "github_unavailable",
                    "GitHub could not be reached. Try again in a moment.");
        }

        Map<String, Object> config = new HashMap<>();
        config.put("installationId", installationId);
        config.put("accountLogin", info.accountLogin());
        config.put("installationHtmlUrl", info.htmlUrl());
        config.put("repositorySelection", info.repositorySelection());

        Optional<Connection> existing = holders.stream().filter(c -> c.getProjectId().equals(projectId)).findFirst();
        if (existing.isPresent()) {
            connectionService.updateLabel(existing.get(), info.accountLogin());
            connectionService.updateConfig(existing.get(), config);
        } else {
            Connection conn = connectionService.create(
                    projectId, CONNECTOR_ID, AuthType.APP, info.accountLogin(), user.getId());
            connectionService.updateConfig(conn, config);
        }
        return ResponseEntity.ok(new CompleteGithubInstallationResponse()
                .projectId(projectId).accountLogin(info.accountLogin()));
    }

    /** Repos the installation can access (read-only sub-resource; granting is done on GitHub). */
    @Override
    public ResponseEntity<GithubRepositoriesResponse> listGithubRepositories(String projectId, String connectionId) {
        // Listing repositories exposes the installation's full private-repo inventory and is part of
        // configuring the connection — gate it to ADMIN/CREATOR, consistent with connection management.
        requireAdminOrCreator(projectId);
        Connection conn = connectionService.getById(connectionId, CONNECTOR_ID)
                .filter(c -> c.getProjectId().equals(projectId))
                .orElseThrow(() -> new EntityNotFoundException("Connection not found: " + connectionId));
        Map<String, Object> config = parseConfig(conn.getConfigJson());
        String installationId = String.valueOf(config.get("installationId"));
        List<GithubRepository> repositories = gitHubAppService
                .listInstallationRepositories(installationId).stream()
                .map(r -> new GithubRepository().fullName(r.fullName())._private(r.isPrivate()))
                .toList();
        GithubRepositoriesResponse response = new GithubRepositoriesResponse()
                .repositories(repositories)
                // The GitHub-side management page for this installation — the frontend's "Add/Remove
                // repositories" buttons deep-link here (GitHub's recommended pattern).
                .installationHtmlUrl(asString(config.get("installationHtmlUrl")))
                .accountLogin(asString(config.get("accountLogin")))
                .repositorySelection(asString(config.get("repositorySelection")));
        return ResponseEntity.ok(response);
    }

    // ---- helpers ----

    /** Mirrors {@code IntegrationController#toConnectionResponse}, minus the webhook fields (never
     *  applicable to a PAT connection). */
    private ConnectionResponse toConnectionResponse(Connection conn) {
        return new ConnectionResponse()
                .id(conn.getId())
                .connectorId(conn.getConnectorId())
                .label(conn.getDisplayLabel())
                .status(conn.getStatus())
                .authType(conn.getAuthType())
                .tokenExpiresAt(conn.getTokenExpiresAt())
                .connectedAt(conn.getCreatedAt());
    }

    private ResponseEntity<Void> redirect(String url) {
        return ResponseEntity.status(HttpStatus.FOUND).location(URI.create(url)).build();
    }

    private String randomState() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        return HexFormat.of().formatHex(bytes);
    }

    private static String asString(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> parseConfig(String json) {
        if (json == null || json.isBlank() || json.equals("{}")) return new HashMap<>();
        try {
            return objectMapper.readValue(json, new TypeReference<Map<String, Object>>() {});
        } catch (Exception e) {
            return new HashMap<>();
        }
    }

    private User requireAdminOrCreator(String projectId) {
        User user = currentUser();
        if (!projectSecurityService.isEditor(projectId, user.getId())) {
            throw new AccessDeniedException("Requires the Editor role (or Admin)");
        }
        return user;
    }

    private User currentUser() {
        return (User) SecurityContextHolder.getContext().getAuthentication().getPrincipal();
    }
}
