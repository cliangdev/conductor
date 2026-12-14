package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.integration.ActionConnector;
import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.OAuthReauthRequiredException;
import com.conductor.repository.ConnectionRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Re-reads a Pinterest connection's boards and replaces the list cached on it.
 *
 * <p>The boards are cached on the connection at connect time ({@code PinterestConnector#completeAuthorization})
 * so the target picker can offer a board dropdown and the approval gate can check a chosen board without a
 * network call. Boards are created, renamed and deleted on Pinterest, though, and a Pin aimed at a board
 * created after connecting would otherwise be refused until the account was reconnected. This is the
 * on-demand path that closes that gap: the picker's "refresh boards" calls it.
 *
 * <p>It goes through the connector's own {@code list_boards} action (not the client), so the real connector
 * and the {@code local} profile's stub behave the same here, and the token is refreshed first like every
 * other timed call. Only the {@code boards} key of the config is touched. A failed read leaves the existing
 * cache exactly as it was.
 */
@Service
public class PinterestBoardsService {

    private static final Logger log = LoggerFactory.getLogger(PinterestBoardsService.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String CONNECTOR_PINTEREST = "pinterest";
    private static final String ACTION_LIST_BOARDS = "list_boards";

    private final ConnectionRepository connectionRepository;
    private final ConnectionService connectionService;
    private final OAuthFlowService oAuthFlowService;
    private final ConnectorRegistry connectorRegistry;
    private final ProjectSecurityService projectSecurityService;
    private final PublishTargetService publishTargetService;

    public PinterestBoardsService(ConnectionRepository connectionRepository, ConnectionService connectionService,
                                  OAuthFlowService oAuthFlowService, ConnectorRegistry connectorRegistry,
                                  ProjectSecurityService projectSecurityService,
                                  PublishTargetService publishTargetService) {
        this.connectionRepository = connectionRepository;
        this.connectionService = connectionService;
        this.oAuthFlowService = oAuthFlowService;
        this.connectorRegistry = connectorRegistry;
        this.projectSecurityService = projectSecurityService;
        this.publishTargetService = publishTargetService;
    }

    /**
     * Refreshes the boards of one Pinterest connection and returns its publish target, with the new list.
     *
     * @throws EntityNotFoundException when the caller is not a member, or the connection is not in the project
     * @throws BusinessException       when it is not a Pinterest connection, or Pinterest cannot be read
     */
    public PublishTargetService.TargetOption refresh(String projectId, String connectionId, User caller) {
        if (caller == null || !projectSecurityService.isProjectMember(projectId, caller.getId())) {
            throw new EntityNotFoundException("Project not found");
        }
        projectSecurityService.requireEditor(projectId, caller.getId());
        Connection connection = connectionRepository.findById(connectionId)
                .filter(c -> projectId.equals(c.getProjectId()))
                .orElseThrow(() -> new EntityNotFoundException("Connection not found"));
        if (!CONNECTOR_PINTEREST.equals(connection.getConnectorId())) {
            throw new BusinessException("Only a Pinterest connection has boards to refresh");
        }

        List<Map<String, Object>> boards = readBoards(connection);
        writeBoards(connection, boards);

        return publishTargetService.listAvailableTargets(projectId, caller).stream()
                .filter(option -> connectionId.equals(option.connectionId()))
                .findFirst()
                .orElseThrow(() -> new BusinessException(
                        "This Pinterest connection is not active, so it offers no publish target"));
    }

    private List<Map<String, Object>> readBoards(Connection connection) {
        ActionConnector connector = connectorRegistry.findAction(CONNECTOR_PINTEREST)
                .orElseThrow(() -> new BusinessException("Pinterest is not available on this deployment"));
        ActionResult result;
        try {
            ConnectionContext ctx = oAuthFlowService.withFreshToken(connection, connectionService.toContext(connection));
            result = connector.invoke(ACTION_LIST_BOARDS, Map.of(), ctx);
        } catch (OAuthReauthRequiredException e) {
            throw new BusinessException("This Pinterest account needs to be reconnected");
        } catch (RuntimeException e) {
            log.warn("Pinterest board refresh failed for connection {}: {}", connection.getId(), e.getMessage());
            throw new BusinessException("Could not reach Pinterest to read the boards; try again in a minute");
        }
        if (!result.success()) {
            throw new BusinessException(result.message() == null
                    ? "Pinterest could not list the boards" : result.message());
        }
        Object boards = result.output() == null ? null : result.output().get("boards");
        if (!(boards instanceof List<?> rows)) {
            throw new BusinessException("Pinterest returned no board list");
        }
        List<Map<String, Object>> out = new java.util.ArrayList<>();
        for (Object row : rows) {
            if (row instanceof Map<?, ?> map) {
                Map<String, Object> copy = new LinkedHashMap<>();
                map.forEach((k, v) -> copy.put(String.valueOf(k), v));
                out.add(copy);
            }
        }
        return out;
    }

    /** Replaces only the {@code boards} key, preserving every other config key as it is now. */
    private void writeBoards(Connection connection, List<Map<String, Object>> boards) {
        try {
            Map<String, Object> config = new LinkedHashMap<>();
            if (connection.getConfigJson() != null && !connection.getConfigJson().isBlank()) {
                config.putAll(MAPPER.readValue(connection.getConfigJson(), new TypeReference<Map<String, Object>>() { }));
            }
            config.put(PublishOptionsValidator.CONFIG_BOARDS, boards);
            connection.setConfigJson(MAPPER.writeValueAsString(config));
            connectionRepository.save(connection);
        } catch (java.io.IOException e) {
            throw new IllegalStateException("Connection config is not readable JSON", e);
        }
    }
}
