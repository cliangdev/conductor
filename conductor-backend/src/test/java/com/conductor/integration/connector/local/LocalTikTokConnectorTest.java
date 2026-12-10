package com.conductor.integration.connector.local;

import org.junit.jupiter.api.Test;

import com.conductor.integration.ChannelMetricPoint;

import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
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

    @Test
    void pullDailyReportsStatsForEveryDayOfTheWindowSoYesterdayIsNotEmpty() {
        LocalDate to = LocalDate.of(2026, 12, 9);
        LocalDate from = to.minusDays(1);

        List<ChannelMetricPoint> points = tiktok.pullDaily(null, from, to);

        assertThat(points).extracting(ChannelMetricPoint::metric, ChannelMetricPoint::day)
                .contains(org.assertj.core.groups.Tuple.tuple("media_count", from),
                        org.assertj.core.groups.Tuple.tuple("followers", from),
                        org.assertj.core.groups.Tuple.tuple("media_count", to),
                        org.assertj.core.groups.Tuple.tuple("followers", to));
    }
}
