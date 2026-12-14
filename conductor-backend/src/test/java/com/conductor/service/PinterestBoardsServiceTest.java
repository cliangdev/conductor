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
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The on-demand refresh of a Pinterest connection's cached boards. Pure unit test over mocks. */
class PinterestBoardsServiceTest {

    private static final String PROJECT = "proj-1";
    private static final String CONNECTION = "conn-pin";

    private ConnectionRepository connectionRepository;
    private ConnectionService connectionService;
    private OAuthFlowService oAuthFlowService;
    private ConnectorRegistry connectorRegistry;
    private ProjectSecurityService projectSecurityService;
    private PublishTargetService publishTargetService;
    private ActionConnector connector;
    private PinterestBoardsService service;
    private User caller;
    private Connection connection;
    private final ConnectionContext ctx = new ConnectionContext(PROJECT, "pinterest", CONNECTION, "tok", null, null,
            Map.of(), null);

    @BeforeEach
    void setUp() {
        connectionRepository = mock(ConnectionRepository.class);
        connectionService = mock(ConnectionService.class);
        oAuthFlowService = mock(OAuthFlowService.class);
        connectorRegistry = mock(ConnectorRegistry.class);
        projectSecurityService = mock(ProjectSecurityService.class);
        publishTargetService = mock(PublishTargetService.class);
        connector = mock(ActionConnector.class);
        service = new PinterestBoardsService(connectionRepository, connectionService, oAuthFlowService,
                connectorRegistry, projectSecurityService, publishTargetService);

        caller = new User();
        caller.setId("user-1");
        when(projectSecurityService.isProjectMember(PROJECT, "user-1")).thenReturn(true);

        connection = new Connection();
        connection.setId(CONNECTION);
        connection.setProjectId(PROJECT);
        connection.setConnectorId("pinterest");
        connection.setStatus("ACTIVE");
        connection.setConfigJson("{\"accountId\":\"u1\",\"username\":\"rexipe\",\"boards\":[{\"id\":\"old\",\"name\":\"Old\"}]}");
        when(connectionRepository.findById(CONNECTION)).thenReturn(Optional.of(connection));
        when(connectionService.toContext(connection)).thenReturn(ctx);
        when(oAuthFlowService.withFreshToken(connection, ctx)).thenReturn(ctx);
        when(connectorRegistry.findAction("pinterest")).thenReturn(Optional.of(connector));
    }

    private static PublishTargetService.TargetOption option(String connectionId) {
        return new PublishTargetService.TargetOption("pinterest", "pinterest", connectionId, "@rexipe",
                com.conductor.entity.PublishLane.APP_MANAGED, null, null, null, null, null, List.of(), List.of("feed"),
                null, null, null, null, null, List.of(new PublishTargetService.Board("b1", "Dinners", "PUBLIC")));
    }

    private void listBoardsReturns(ActionResult result) {
        when(connector.invoke(eq("list_boards"), any(), any())).thenReturn(result);
    }

    @Test
    void replacesOnlyTheBoardsKeyAndReturnsTheRefreshedTarget() throws Exception {
        listBoardsReturns(ActionResult.ok(Map.of("boards", List.of(
                Map.of("id", "b1", "name", "Dinners", "privacy", "PUBLIC")))));
        PublishTargetService.TargetOption refreshed = option(CONNECTION);
        when(publishTargetService.listAvailableTargets(PROJECT, caller))
                .thenReturn(List.of(option("someone-else"), refreshed));

        PublishTargetService.TargetOption result = service.refresh(PROJECT, CONNECTION, caller);

        assertThat(result).isSameAs(refreshed);
        ArgumentCaptor<Connection> saved = ArgumentCaptor.forClass(Connection.class);
        verify(connectionRepository).save(saved.capture());
        @SuppressWarnings("unchecked")
        Map<String, Object> config = new ObjectMapper().readValue(saved.getValue().getConfigJson(), Map.class);
        assertThat(config).containsEntry("accountId", "u1").containsEntry("username", "rexipe");
        assertThat(config.get("boards")).isEqualTo(List.of(
                Map.of("id", "b1", "name", "Dinners", "privacy", "PUBLIC")));
        verify(projectSecurityService).requireEditor(PROJECT, "user-1");
    }

    @Test
    void anEmptyBoardListIsStoredAsEmptyNotAsMissing() throws Exception {
        listBoardsReturns(ActionResult.ok(Map.of("boards", List.of())));
        when(publishTargetService.listAvailableTargets(PROJECT, caller)).thenReturn(List.of(option(CONNECTION)));

        service.refresh(PROJECT, CONNECTION, caller);

        ArgumentCaptor<Connection> saved = ArgumentCaptor.forClass(Connection.class);
        verify(connectionRepository).save(saved.capture());
        assertThat(new ObjectMapper().readValue(saved.getValue().getConfigJson(), Map.class).get("boards"))
                .isEqualTo(List.of());
    }

    @Test
    void aFailedReadLeavesTheCacheUntouched() {
        listBoardsReturns(ActionResult.error("Pinterest denied access"));

        assertThatThrownBy(() -> service.refresh(PROJECT, CONNECTION, caller))
                .isInstanceOf(BusinessException.class).hasMessageContaining("Pinterest denied access");
        verify(connectionRepository, never()).save(any());
    }

    @Test
    void aTransientPinterestFailureAndADeadTokenAreBusinessErrorsWithAdvice() {
        when(connector.invoke(eq("list_boards"), any(), any())).thenThrow(new IllegalStateException("HTTP 503"));
        assertThatThrownBy(() -> service.refresh(PROJECT, CONNECTION, caller))
                .isInstanceOf(BusinessException.class).hasMessageContaining("try again");

        doThrow(new OAuthReauthRequiredException("dead", null)).when(oAuthFlowService).withFreshToken(connection, ctx);
        assertThatThrownBy(() -> service.refresh(PROJECT, CONNECTION, caller))
                .isInstanceOf(BusinessException.class).hasMessageContaining("reconnected");
        verify(connectionRepository, never()).save(any());
    }

    @Test
    void refusesANonMemberAndAForeignOrNonPinterestConnection() {
        when(projectSecurityService.isProjectMember(PROJECT, "user-1")).thenReturn(false);
        assertThatThrownBy(() -> service.refresh(PROJECT, CONNECTION, caller)).isInstanceOf(EntityNotFoundException.class);
        when(projectSecurityService.isProjectMember(PROJECT, "user-1")).thenReturn(true);

        connection.setProjectId("another-project");
        assertThatThrownBy(() -> service.refresh(PROJECT, CONNECTION, caller)).isInstanceOf(EntityNotFoundException.class);
        connection.setProjectId(PROJECT);

        connection.setConnectorId("tiktok");
        assertThatThrownBy(() -> service.refresh(PROJECT, CONNECTION, caller))
                .isInstanceOf(BusinessException.class).hasMessageContaining("Pinterest");
        verify(connector, never()).invoke(any(), any(), any());
        verify(connectionRepository, never()).save(any());
    }
}
