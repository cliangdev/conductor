package com.conductor.integration.connector.gcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Checks a user-supplied GCP service-account key before it is handed to Google's auth library. The
 * library POSTs a signed assertion to the key's {@code token_uri}, so a key naming any other URI turns
 * "connect your GCP project" into a request to an address the user picked. Other credential types are
 * refused for the same reason: {@code external_account} keys fetch a token from a {@code credential_source}
 * URL, and {@code authorized_user} keys carry their own {@code token_uri}.
 */
public final class GcpServiceAccountKey {

    public static final String TOKEN_URI = "https://oauth2.googleapis.com/token";
    private static final ObjectMapper JSON = new ObjectMapper();

    private GcpServiceAccountKey() {}

    /** @throws IllegalArgumentException with a plain message when the key must not be used. */
    public static void requireSafe(String keyJson) {
        JsonNode node;
        try {
            node = JSON.readTree(keyJson);
        } catch (Exception e) {
            throw new IllegalArgumentException("The service-account key is not valid JSON.");
        }
        if (node == null || !node.isObject()) {
            throw new IllegalArgumentException("The service-account key is not valid JSON.");
        }
        String type = node.path("type").asText("");
        if (!type.equals("service_account")) {
            throw new IllegalArgumentException("Only service-account keys (\"type\": \"service_account\") are accepted.");
        }
        JsonNode tokenUri = node.get("token_uri");
        if (tokenUri != null && !tokenUri.isNull() && !TOKEN_URI.equals(tokenUri.asText())) {
            throw new IllegalArgumentException("The service-account key's token_uri must be " + TOKEN_URI + ".");
        }
    }
}
