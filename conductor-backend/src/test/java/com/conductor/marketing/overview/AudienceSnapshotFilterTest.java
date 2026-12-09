package com.conductor.marketing.overview;

import static org.assertj.core.api.Assertions.assertThat;

import com.conductor.entity.ChannelMetricDaily;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Audience tables show only each connection's latest snapshot, so buckets the platform dropped disappear. */
class AudienceSnapshotFilterTest {

    private static ChannelMetricDaily row(String conn, String metric, String key, String day) {
        ChannelMetricDaily r = new ChannelMetricDaily();
        r.setConnectionId(conn);
        r.setMetric(metric);
        r.setDimensionKey(key);
        r.setDay(LocalDate.parse(day));
        r.setValue(BigDecimal.TEN);
        return r;
    }

    @Test
    void bucketsAbsentFromTheLatestDayDropOutPerConnection() {
        var old = row("c1", "audience_followers", "instagram|country:FR", "2026-10-13");
        var fresh = row("c1", "audience_followers", "instagram|country:US", "2026-10-14");
        var otherConn = row("c2", "audience_followers", "instagram|country:DE", "2026-10-13");

        List<ChannelMetricDaily> kept = MarketingOverviewQueryService.latestSnapshotOnly(
                List.of(old, fresh, otherConn), "audience_followers");

        assertThat(kept).containsExactlyInAnyOrder(fresh, otherConn);
    }

    @Test
    void nonAudienceMetricsPassThrough() {
        var a = row("c1", "followers", "platforms|x", "2026-10-13");
        var b = row("c1", "followers", "platforms|y", "2026-10-14");
        assertThat(MarketingOverviewQueryService.latestSnapshotOnly(List.of(a, b), "followers")).containsExactly(a, b);
    }
}
