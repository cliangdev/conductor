package com.conductor.integration;

import com.conductor.entity.Connection;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/** Reads which platform app environment a connection was authorized under, from its stored config. */
public final class ConnectionEnvironment {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ConnectionEnvironment() {}

    /** Whether the connection was authorized under the platform's sandbox app; no stored value is production. */
    public static boolean isSandbox(Connection connection) {
        String json = connection.getConfigJson();
        if (json == null || json.isBlank()) {
            return false;
        }
        try {
            JsonNode value = MAPPER.readTree(json).get(OAuth2Connector.APP_ENVIRONMENT_KEY);
            return value != null && OAuth2Connector.ENVIRONMENT_SANDBOX.equals(value.asText());
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            return false;
        }
    }
}
