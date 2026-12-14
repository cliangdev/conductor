package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.integration.AuthType;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.Connector;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.DecryptedCredentials;
import com.conductor.integration.IntegrationToolSpec;
import com.conductor.integration.OAuthReauthRequiredException;
import com.conductor.integration.ingest.ConnectorFeedProvisioner;
import com.conductor.repository.ConnectionDataCacheRepository;
import com.conductor.repository.ConnectionRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.HttpClientErrorException;

import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Owns Connection persistence + crypto orchestration. The single source of truth for a connector's
 * connected instances. Crypto is delegated to {@link CredentialService}; this service decides
 * single- vs multi-instance based on the connector's {@code ConnectorSpec.singleInstance()}.
 */
@Service
public class ConnectionService {

    private static final Logger log = LoggerFactory.getLogger(ConnectionService.class);

    /** Longest a refresh may wait on another instance's refresh of the same connection. */
    static final String TOKEN_REFRESH_LOCK_TIMEOUT = "15s";

    private final ConnectionRepository connectionRepository;
    private final ConnectionDataCacheRepository cacheRepository;
    private final CredentialService credentialService;
    private final ConnectorRegistry connectorRegistry;
    private final ObjectMapper objectMapper;
    private final ConnectorFeedProvisioner connectorFeedProvisioner;

    /**
     * Self-reference (via the Spring proxy) so {@link #createSingleInNewTx} actually runs in a
     * {@code REQUIRES_NEW} transaction. Calling {@code this.createSingleInNewTx(...)} directly would
     * be a self-invocation that bypasses the proxy and the propagation advice.
     */
    @Autowired
    @Lazy
    private ConnectionService self;

    /** Field-injected (not a constructor arg) so tests that build this service by hand are unaffected. */
    @jakarta.persistence.PersistenceContext
    private jakarta.persistence.EntityManager entityManager;

    public ConnectionService(ConnectionRepository connectionRepository,
                             ConnectionDataCacheRepository cacheRepository,
                             CredentialService credentialService,
                             @Lazy ConnectorRegistry connectorRegistry,
                             ObjectMapper objectMapper,
                             @Lazy ConnectorFeedProvisioner connectorFeedProvisioner) {
        this.connectionRepository = connectionRepository;
        this.cacheRepository = cacheRepository;
        this.credentialService = credentialService;
        this.connectorRegistry = connectorRegistry;
        this.objectMapper = objectMapper;
        this.connectorFeedProvisioner = connectorFeedProvisioner;
    }

    public List<Connection> list(String projectId, String connectorId) {
        return connectionRepository.findByProjectIdAndConnectorId(projectId, connectorId);
    }

    public List<Connection> listForProject(String projectId) {
        return connectionRepository.findByProjectId(projectId);
    }

    public Optional<Connection> getById(String connectionId) {
        return connectionRepository.findById(connectionId);
    }

    public Optional<Connection> getById(String connectionId, String connectorId) {
        return connectionRepository.findByIdAndConnectorId(connectionId, connectorId);
    }

    /** Single-instance connectors: the one connection for (project, connector), if connected. */
    public Optional<Connection> findSingle(String projectId, String connectorId) {
        return list(projectId, connectorId).stream().findFirst();
    }

    public boolean isSingleInstance(String connectorId) {
        return connectorRegistry.getById(connectorId)
                .map(c -> c.getSpec().singleInstance())
                .orElse(true);
    }

    /**
     * Get the existing single connection or create a fresh one (single-instance connect flow).
     *
     * <p>Race-safe: the real guarantee is the partial unique index
     * {@code uq_connection_single_instance}. The fast-path read avoids the insert in the common
     * case; if two requests race past it, exactly one INSERT wins and the loser's
     * {@link DataIntegrityViolationException} is caught and resolved by re-reading the winning row.
     *
     * <p>Intentionally NOT {@code @Transactional}: the insert runs in its own
     * {@code REQUIRES_NEW} transaction ({@link #createSingleInNewTx}) so that a constraint
     * violation rolls back only that inner tx, leaving this method free to re-read. A catch inside
     * the same transaction would see a rollback-only tx and could not recover.
     */
    public Connection getOrCreateSingle(String projectId, String connectorId, AuthType authType) {
        return findSingle(projectId, connectorId).orElseGet(() -> {
            try {
                return self.createSingleInNewTx(projectId, connectorId, authType);
            } catch (DataIntegrityViolationException e) {
                // Lost the insert race against a concurrent caller — the winning row now exists.
                return findSingle(projectId, connectorId).orElseThrow(() -> e);
            }
        });
    }

    /** Insert in an isolated tx so a unique-index violation rolls back only this insert. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Connection createSingleInNewTx(String projectId, String connectorId, AuthType authType) {
        return create(projectId, connectorId, authType, connectorId, null);
    }

    /**
     * Same isolated-tx shape as {@link #createSingleInNewTx}, but for callers with their own
     * partial-unique-index guarantee outside {@code ConnectorSpec.singleInstance()} — e.g. "at most
     * one ACTIVE row per (project, connector) for a given authType" ({@code
     * uq_connection_pat_per_project_connector}). Callers are expected to catch {@link
     * DataIntegrityViolationException} on a losing race and re-read the winning row themselves, the
     * same way {@link #getOrCreateSingle} does.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Connection createInNewTx(String projectId, String connectorId, AuthType authType,
                                    String displayLabel, String connectedBy) {
        return create(projectId, connectorId, authType, displayLabel, connectedBy);
    }

    @Transactional
    public Connection create(String projectId, String connectorId, AuthType authType,
                             String displayLabel, String connectedBy) {
        Connection c = new Connection();
        c.setProjectId(projectId);
        c.setConnectorId(connectorId);
        c.setAuthType(authType.name());
        c.setDisplayLabel(displayLabel);
        c.setConnectedBy(connectedBy);
        c.setStatus("ACTIVE");
        c.setSingleInstance(isSingleInstance(connectorId));
        computeAndStoreToolMetadata(c);
        Connection saved = connectionRepository.save(c);
        connectorFeedProvisioner.reconcile(saved);
        return saved;
    }

    @Transactional
    public void storeTokens(Connection c, String accessToken, String refreshToken, OffsetDateTime expiresAt) {
        credentialService.putTokens(c, accessToken, refreshToken, expiresAt);
        c.setStatus("ACTIVE");
        computeAndStoreToolMetadata(c);
        connectionRepository.save(c);
        connectorFeedProvisioner.reconcile(c);
    }

    @Transactional
    public void storeWebhookSecret(Connection c, String secret) {
        credentialService.putWebhookSecret(c, secret);
        c.setStatus("ACTIVE");
        connectionRepository.save(c);
    }

    /**
     * Persists a refreshed access token and expiry together with the refresh token the provider rotated
     * to. A null or blank {@code newRefreshToken} means the provider did not rotate it, so the stored one
     * is kept. Reuses the same DEK.
     */
    @Transactional
    public void updateTokens(Connection c, String newAccessToken, String newRefreshToken, OffsetDateTime newExpiresAt) {
        String refreshToken = newRefreshToken != null && !newRefreshToken.isBlank()
                ? newRefreshToken
                : credentialService.decryptTokens(c).refreshToken();
        credentialService.putTokens(c, newAccessToken, refreshToken, newExpiresAt);
        connectionRepository.save(c);
    }

    /**
     * Runs {@code action} while holding a cross-instance lock on this connection's token refresh, handing it
     * the connection freshly read inside the lock (so its stored tokens reflect any refresh that finished
     * while this caller waited).
     *
     * <p>The lock is a Postgres transaction-scoped advisory lock rather than a {@code FOR UPDATE} row lock:
     * the action calls a provider and records health on the same connection, and a row lock would stall every unrelated update of the connection row
     * (health checks, config edits) for the duration of the HTTP call. The advisory lock excludes only other
     * refreshers. It is released at commit/rollback, which is why this must be a real transaction.
     *
     * <p>The wait for the advisory lock is bounded by {@link #TOKEN_REFRESH_LOCK_TIMEOUT} so a pathological
     * wait fails fast (as a transient lock-timeout error) rather than pinning a pooled connection. Callers
     * on one instance should additionally queue on an in-JVM lock <em>before</em> entering here, so they
     * wait without holding a database connection.
     *
     * <p>{@code noRollbackFor}: the action records health (e.g. marks the connection unhealthy) and then
     * throws the provider's rejection; those two exceptions must reach the caller without rolling the
     * health writes back. Anything else (a SQL failure, say) rolls back and surfaces as itself.
     */
    @Transactional(noRollbackFor = {HttpClientErrorException.class, OAuthReauthRequiredException.class})
    public <T> T withTokenRefreshLock(String connectionId, java.util.function.Function<Connection, T> action) {
        connectionRepository.setLocalLockTimeout(TOKEN_REFRESH_LOCK_TIMEOUT);
        connectionRepository.lockTokenRefresh(connectionId);
        Connection fresh = connectionRepository.findById(connectionId)
                .orElseThrow(() -> new jakarta.persistence.EntityNotFoundException("Connection not found: " + connectionId));
        // findById serves the persistence context's copy when the caller already loaded this connection in
        // a transaction we joined, which would hide a refresh that finished while we waited for the lock.
        // Force the read from the database.
        entityManager.refresh(fresh);
        return action.apply(fresh);
    }

    @Transactional
    public void updateConfig(Connection c, Map<String, Object> config) {
        Map<String, Object> existing = parseConfig(c.getConfigJson());
        existing.putAll(config);
        try {
            c.setConfigJson(objectMapper.writeValueAsString(existing));
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize config", e);
        }
        computeAndStoreToolMetadata(c);
        connectionRepository.save(c);
        connectorFeedProvisioner.reconcile(c);
    }

    @Transactional
    public void updateLabel(Connection c, String label) {
        c.setDisplayLabel(label);
        connectionRepository.save(c);
    }

    @Transactional
    public void delete(String connectionId) {
        cacheRepository.deleteByConnectionId(connectionId);
        connectionRepository.deleteById(connectionId);
    }

    public ConnectionContext toContext(Connection c) {
        DecryptedCredentials creds = credentialService.decryptTokens(c);
        String webhookSecret = credentialService.decryptWebhookSecret(c);
        return ConnectionContext.of(c.getProjectId(), c.getConnectorId(), c.getId(), creds, webhookSecret);
    }

    public DecryptedCredentials decrypt(Connection c) {
        return credentialService.decryptTokens(c);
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

    /**
     * Compute tool metadata for a connection on-the-fly from the connector's static spec + non-secret
     * config. Populated for any connector with a discoverable capability — {@code findFetch} (pull,
     * contributes {@code operations}) or {@code findAction} (outbound, contributes {@code actions}); a
     * connector implementing both gets both in the same merged map.
     */
    public Optional<Map<String, Object>> computeToolMetadata(Connection c) {
        Optional<com.conductor.integration.FetchConnector> fetch = connectorRegistry.findFetch(c.getConnectorId());
        Optional<com.conductor.integration.ActionConnector> action = connectorRegistry.findAction(c.getConnectorId());
        Optional<Connector> connector = fetch.<Connector>map(f -> f).or(() -> action.map(a -> a));
        if (connector.isEmpty()) {
            return Optional.empty();
        }

        IntegrationToolSpec spec = connector.get().getToolSpec();
        Map<String, Object> merged = new java.util.LinkedHashMap<>();
        merged.put("description", spec.description());
        merged.put("operations", spec.operations());
        merged.put("actions", spec.actions());
        Set<String> secretKeys = connector.get().getSpec().fields().stream()
                .filter(com.conductor.integration.ConnectorConfigField::secret)
                .map(com.conductor.integration.ConnectorConfigField::key)
                .collect(Collectors.toSet());
        parseConfig(c.getConfigJson()).forEach((k, v) -> {
            if (v != null && !secretKeys.contains(k)) merged.put(k, v);
        });
        return Optional.of(merged);
    }

    private void computeAndStoreToolMetadata(Connection c) {
        computeToolMetadata(c).ifPresent(meta -> {
            try {
                c.setToolMetadata(objectMapper.writeValueAsString(meta));
            } catch (Exception e) {
                log.warn("Failed to store tool metadata for connection {}: {}", c.getId(), e.getMessage());
            }
        });
    }
}
