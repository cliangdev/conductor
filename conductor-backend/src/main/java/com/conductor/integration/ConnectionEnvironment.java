package com.conductor.integration;

import com.conductor.entity.Connection;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;

/**
 * Which platform app environment a connection was authorized under, read from its stored config. Every
 * reader goes through {@link #of}, so they cannot disagree about a bad value: null, absent or blank is
 * {@link #PRODUCTION}; exactly {@code "sandbox"} is {@link #SANDBOX}; anything else (another spelling, a
 * non-string, an unreadable config) is {@link #UNKNOWN}. Strict readers fail closed on UNKNOWN, and display
 * and benchmark readers never present it as production.
 */
public enum ConnectionEnvironment {
    PRODUCTION(OAuth2Connector.ENVIRONMENT_PRODUCTION),
    SANDBOX(OAuth2Connector.ENVIRONMENT_SANDBOX),
    UNKNOWN(null);

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final String wire;

    ConnectionEnvironment(String wire) {
        this.wire = wire;
    }

    /** The wire value ({@code production} or {@code sandbox}); null for UNKNOWN. */
    public String wire() {
        return wire;
    }

    /** Parses a raw stored value. */
    public static ConnectionEnvironment ofValue(Object raw) {
        if (raw == null) {
            return PRODUCTION;
        }
        if (!(raw instanceof String value)) {
            return UNKNOWN;
        }
        if (value.isBlank() || OAuth2Connector.ENVIRONMENT_PRODUCTION.equals(value)) {
            return PRODUCTION;
        }
        return OAuth2Connector.ENVIRONMENT_SANDBOX.equals(value) ? SANDBOX : UNKNOWN;
    }

    /** Reads a connection's config map; a null map is production. */
    public static ConnectionEnvironment of(Map<String, ?> config) {
        return config == null ? PRODUCTION : ofValue(config.get(OAuth2Connector.APP_ENVIRONMENT_KEY));
    }

    /** Reads a connection's stored config JSON; an unreadable config is UNKNOWN. */
    public static ConnectionEnvironment of(Connection connection) {
        String json = connection.getConfigJson();
        if (json == null || json.isBlank()) {
            return PRODUCTION;
        }
        try {
            return of(MAPPER.readValue(json, Map.class));
        } catch (Exception e) {
            return UNKNOWN;
        }
    }
}
