package com.conductor.integration;

import com.conductor.entity.Connection;
import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class ConnectionEnvironmentTest {

    private static ConnectionEnvironment of(Object value) {
        Map<String, Object> config = new HashMap<>();
        config.put("appEnvironment", value);
        return ConnectionEnvironment.of(config);
    }

    @Test
    void nullAbsentAndBlankAreProduction() {
        assertThat(of(null)).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(ConnectionEnvironment.of(Map.<String, Object>of())).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(ConnectionEnvironment.of((Map<String, Object>) null)).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(of("")).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(of("  ")).isEqualTo(ConnectionEnvironment.PRODUCTION);
    }

    @Test
    void exactProductionAndSandboxAreRecognised() {
        assertThat(of("production")).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(of("sandbox")).isEqualTo(ConnectionEnvironment.SANDBOX);
    }

    @Test
    void otherSpellingsAndNonStringsAreUnknown() {
        assertThat(of("Sandbox")).isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(of("sandbox ")).isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(of("staging")).isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(of(5)).isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(of(true)).isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(ConnectionEnvironment.UNKNOWN.wire()).isNull();
    }

    @Test
    void connectionReaderUsesTheSameRules() {
        assertThat(ConnectionEnvironment.of(connection(null))).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(ConnectionEnvironment.of(connection(" "))).isEqualTo(ConnectionEnvironment.PRODUCTION);
        assertThat(ConnectionEnvironment.of(connection("{\"appEnvironment\":\"sandbox\"}")))
                .isEqualTo(ConnectionEnvironment.SANDBOX);
        assertThat(ConnectionEnvironment.of(connection("{\"appEnvironment\":\"Sandbox\"}")))
                .isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(ConnectionEnvironment.of(connection("{\"appEnvironment\":5}")))
                .isEqualTo(ConnectionEnvironment.UNKNOWN);
        assertThat(ConnectionEnvironment.of(connection("{not json")))
                .isEqualTo(ConnectionEnvironment.UNKNOWN);
    }

    private static Connection connection(String configJson) {
        Connection c = new Connection();
        if (configJson != null) {
            c.setConfigJson(configJson);
        }
        return c;
    }
}
