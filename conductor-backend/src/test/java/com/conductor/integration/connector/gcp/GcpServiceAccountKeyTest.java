package com.conductor.integration.connector.gcp;

import com.conductor.exception.BusinessException;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorHealth;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class GcpServiceAccountKeyTest {

    private static String key(String type, String tokenUriField) {
        return "{\"type\":\"" + type + "\",\"project_id\":\"p\",\"client_email\":\"a@p.iam.gserviceaccount.com\""
                + tokenUriField + "}";
    }

    @Test
    void acceptsTheStandardTokenUriOrNone() {
        assertThatCode(() -> GcpServiceAccountKey.requireSafe(
                key("service_account", ",\"token_uri\":\"https://oauth2.googleapis.com/token\""))).doesNotThrowAnyException();
        assertThatCode(() -> GcpServiceAccountKey.requireSafe(key("service_account", ""))).doesNotThrowAnyException();
    }

    @Test
    void rejectsAnyOtherTokenUri() {
        for (String uri : new String[] {"http://metadata.google.internal/computeMetadata/v1/",
                "https://oauth2.googleapis.com.evil.example/token", "https://169.254.169.254/token",
                "https://oauth2.googleapis.com/token/../x", "http://oauth2.googleapis.com/token", ""}) {
            assertThatThrownBy(() -> GcpServiceAccountKey.requireSafe(
                    key("service_account", ",\"token_uri\":\"" + uri + "\"")))
                    .as(uri).isInstanceOf(IllegalArgumentException.class).hasMessageContaining("token_uri");
        }
    }

    @Test
    void rejectsKeyTypesThatFetchTokensFromAUserChosenUrl() {
        assertThatThrownBy(() -> GcpServiceAccountKey.requireSafe(
                "{\"type\":\"external_account\",\"credential_source\":{\"url\":\"http://169.254.169.254/\"}}"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> GcpServiceAccountKey.requireSafe(key("authorized_user", "")))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> GcpServiceAccountKey.requireSafe("not json")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void connectionCreateRefusesAHostileKeyAndHealthCheckNeverReachesTheNetwork() {
        GcpConnector connector = new GcpConnector();
        String hostile = key("service_account", ",\"token_uri\":\"http://metadata.google.internal/x\"");
        ConnectionContext ctx = new ConnectionContext("proj", "gcp", "conn", hostile, null, null, Map.of(), null);

        assertThatThrownBy(() -> connector.onConnectionCreated(null, ctx)).isInstanceOf(BusinessException.class);
        assertThat(connector.checkHealth(ctx)).isEqualTo(ConnectorHealth.SETUP_REQUIRED);
        assertThat(connector.fetchData(ctx).toString()).doesNotContain("serviceAccountEmail");
    }
}
