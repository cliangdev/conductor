package com.conductor.integration.connector.tiktok;

import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.OAuth2Connector;
import com.conductor.repository.IntegrationOAuthStateRepository;
import com.conductor.service.ConnectionDisconnectService;
import com.conductor.service.ConnectionHealthService;
import com.conductor.service.ConnectionService;
import com.conductor.service.OAuthFlowService;
import com.conductor.service.ConnectorAppCredentialService;
import com.conductor.service.ConnectorAppCredentialService.ResolvedAppCredentials;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class TikTokScopesTest {

    private static final String FOUR = "user.info.basic,video.publish,video.upload,video.list";

    private static TikTokConnector connector(String approvedExtras) {
        return new TikTokConnector(mock(TikTokClient.class), null, approvedExtras);
    }

    private static String scopeParam(TikTokConnector tiktok, String environment) {
        ConnectorRegistry registry = mock(ConnectorRegistry.class);
        when(registry.findOAuth2("tiktok")).thenReturn(Optional.of(tiktok));
        ConnectorAppCredentialService credentials = mock(ConnectorAppCredentialService.class);
        when(credentials.sandboxAvailable(any(OAuth2Connector.class))).thenReturn(true);
        ResolvedAppCredentials resolved = new ResolvedAppCredentials("tiktok",
                ConnectorAppCredentialService.CredentialSource.DEPLOYMENT, "key", "secret", List.of());
        when(credentials.resolve(eq("proj"), any(OAuth2Connector.class))).thenReturn(resolved);
        when(credentials.resolve(eq("proj"), any(OAuth2Connector.class), any(String.class))).thenReturn(resolved);
        OAuthFlowService flow = new OAuthFlowService(mock(IntegrationOAuthStateRepository.class),
                mock(ConnectionService.class), registry, credentials, new ObjectMapper(),
                mock(ConnectionHealthService.class), mock(ConnectionDisconnectService.class));
        String url = flow.buildAuthorizationUrl("proj", "tiktok", "https://c.example/cb", environment);
        String query = url.substring(url.indexOf('?') + 1);
        for (String pair : query.split("&")) {
            if (pair.startsWith("scope=")) {
                return URLDecoder.decode(pair.substring(6), StandardCharsets.UTF_8);
            }
        }
        throw new AssertionError("no scope parameter in " + url);
    }

    @Test
    void productionWithStatsPending_requestsExactlyTheApprovedFour() {
        assertThat(scopeParam(connector(""), "production")).isEqualTo(FOUR);
    }

    @Test
    void authorizeUrlWithNoEnvironment_requestsTheProductionSet() {
        assertThat(scopeParam(connector(""), null)).isEqualTo(FOUR);
        assertThat(scopeParam(connector("user.info.stats"), null)).isEqualTo(FOUR + ",user.info.stats");
    }

    @Test
    void sandboxWithStatsPending_requestsTheFourPlusStats() {
        assertThat(scopeParam(connector(""), "sandbox")).isEqualTo(FOUR + ",user.info.stats");
    }

    @Test
    void productionWithStatsApprovedViaConfig_requestsIt() {
        assertThat(scopeParam(connector("user.info.stats"), "production")).isEqualTo(FOUR + ",user.info.stats");
    }

    @Test
    void messyOverrideStillYieldsTheFourForProduction() {
        for (String messy : new String[] {null, "", "   ", " , ,, "}) {
            assertThat(String.join(",", connector(messy).oauthScopes("production"))).isEqualTo(FOUR);
        }
    }

    @Test
    void messyOverrideWithDuplicatesPromotesStatsOnce() {
        assertThat(String.join(",", connector("  user.info.stats , ,user.info.stats,").oauthScopes("production")))
                .isEqualTo(FOUR + ",user.info.stats");
    }

    @Test
    void unknownScopeInTheOverrideIsIgnoredAndNeverRequested() {
        TikTokConnector tiktok = connector("video.delete,user.info.bogus");

        assertThat(String.join(",", tiktok.oauthScopes("production"))).isEqualTo(FOUR);
        assertThat(tiktok.oauthScopes("sandbox")).doesNotContain("video.delete", "user.info.bogus");
    }

    @Test
    void anApprovedScopeNamedInTheOverrideIsNotDuplicated() {
        assertThat(String.join(",", connector("video.list").oauthScopes("production"))).isEqualTo(FOUR);
    }

    @Test
    void unrecognisedEnvironmentThrowsRatherThanReadingAsProduction() {
        assertThatThrownBy(() -> connector("").oauthScopes("staging")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> connector("").oauthScopes(null)).isInstanceOf(IllegalArgumentException.class);
    }
}
