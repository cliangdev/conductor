package com.conductor.integration.connector.local;

import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

class LocalTikTokConnectorTest {

    private final LocalTikTokConnector tiktok = new LocalTikTokConnector();

    private static Map<String, Object> config(String environment) {
        Map<String, Object> config = new HashMap<>();
        config.put("creatorUsername", "maria");
        if (environment != null) {
            config.put("appEnvironment", environment);
        }
        return config;
    }

    @Test
    void accountIdentityIsTheSandboxPrefixedNameForSandbox() {
        assertThat(tiktok.accountIdentity(config("sandbox"))).contains("sandbox:maria");
    }

    @Test
    void accountIdentityIsThePlainNameForProductionOrNoEnvironment() {
        assertThat(tiktok.accountIdentity(config("production"))).contains("maria");
        assertThat(tiktok.accountIdentity(config(null))).contains("maria");
    }

    @Test
    void accountIdentityIsEmptyForAnUnrecognisedEnvironment() {
        assertThat(tiktok.accountIdentity(config("Sandbox"))).isEqualTo(Optional.empty());
    }
}
