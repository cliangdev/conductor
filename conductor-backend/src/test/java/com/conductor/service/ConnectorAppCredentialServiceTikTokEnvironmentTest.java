package com.conductor.service;

import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.connector.tiktok.TikTokConnector;
import com.conductor.repository.ConnectorAppCredentialRepository;
import org.junit.jupiter.api.Test;
import org.springframework.core.env.Environment;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ConnectorAppCredentialServiceTikTokEnvironmentTest {

    private final Environment environment = mock(Environment.class);
    private final ConnectorAppCredentialService service = new ConnectorAppCredentialService(
            mock(ConnectorAppCredentialRepository.class), mock(CredentialService.class), environment,
            mock(ProjectSecurityService.class));
    private final TikTokConnector connector = new TikTokConnector();

    @Test
    void unsetSandboxPairReportsNotConfiguredNamingTheEnvVarAndProductionIsUnaffected() {
        when(environment.getProperty("TIKTOK_CLIENT_KEY", "")).thenReturn("prod-key");
        when(environment.getProperty("TIKTOK_CLIENT_SECRET", "")).thenReturn("prod-secret");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("");

        var sandbox = service.resolve("p", connector, OAuth2Connector.ENVIRONMENT_SANDBOX);
        var production = service.resolve("p", connector, OAuth2Connector.ENVIRONMENT_PRODUCTION);

        assertThat(sandbox.configured()).isFalse();
        assertThat(sandbox.missingProperties())
                .containsExactly("TIKTOK_SANDBOX_CLIENT_KEY", "TIKTOK_SANDBOX_CLIENT_SECRET");
        assertThat(production.configured()).isTrue();
        assertThat(production.clientId()).isEqualTo("prod-key");
        assertThat(service.resolve("p", connector).clientId()).isEqualTo("prod-key");
    }

    @Test
    void setSandboxPairResolvesSandboxCredentials() {
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("sbx-key");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("sbx-secret");

        var sandbox = service.resolve("p", connector, OAuth2Connector.ENVIRONMENT_SANDBOX);

        assertThat(sandbox.clientId()).isEqualTo("sbx-key");
        assertThat(sandbox.clientSecret()).isEqualTo("sbx-secret");
    }

    @Test
    void unknownEnvironmentIsRejectedNotTreatedAsProduction() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.resolve("p", connector, "Sandbox"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void statusReportsSandboxAvailableOnlyWhenTheWholePairIsSet() {
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("");
        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("");
        assertThat(service.status("p", connector).sandboxAvailable()).isFalse();

        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_KEY", "")).thenReturn("sbx-key");
        assertThat(service.status("p", connector).sandboxAvailable()).isFalse();

        when(environment.getProperty("TIKTOK_SANDBOX_CLIENT_SECRET", "")).thenReturn("sbx-secret");
        assertThat(service.status("p", connector).sandboxAvailable()).isTrue();
        assertThat(service.statuses("p", java.util.List.of(connector)).get(0).sandboxAvailable()).isTrue();
    }
}
