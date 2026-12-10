package com.conductor.marketing.overview;

import com.conductor.entity.Connection;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.integration.ingest.ConnectorFeed;
import com.conductor.integration.ingest.ConnectorFeedRepository;
import com.conductor.integration.ingest.ConnectorFeedStatus;
import com.conductor.marketing.overview.MarketingOverviewQueryService.DimensionRowView;
import com.conductor.marketing.overview.MarketingOverviewQueryService.DimensionTable;
import com.conductor.repository.ChannelMetricDailyRepository;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Social "By platform": a Sandbox TikTok connection's figures get their own labelled row (COND-100). */
@Transactional
class MarketingOverviewSandboxTest extends AbstractNoneWebIntegrationTest {

    private static final LocalDate TODAY = LocalDate.of(2026, 10, 15);
    private static final OffsetDateTime NOW = TODAY.atTime(12, 0).atOffset(ZoneOffset.UTC);
    private static final LocalDate DAY = TODAY.minusDays(3);

    @Autowired private MarketingOverviewQueryService service;
    @Autowired private ChannelMetricDailyRepository dailyRepository;
    @Autowired private ConnectionRepository connectionRepository;
    @Autowired private ConnectorFeedRepository feedRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;

    private Project project;

    @BeforeEach
    void setUp() {
        User user = new User();
        user.setFirebaseUid("test-uid-" + UUID.randomUUID());
        user.setEmail(UUID.randomUUID() + "@example.com");
        user.setName("Sandbox Test");
        user = userRepository.save(user);
        project = new Project();
        project.setName("Sandbox Test Project");
        project.setKey("SB" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        project = projectRepository.save(project);
    }

    private String connect(String connectorId, String configJson) {
        Connection connection = new Connection();
        connection.setProjectId(project.getId());
        connection.setConnectorId(connectorId);
        connection.setDisplayLabel(connectorId + " account");
        connection.setAuthType("OAUTH2");
        connection.setStatus("ACTIVE");
        connection.setConfigJson(configJson);
        connection.setVisibilityPolicy("{\"minRole\":\"REVIEWER\"}");
        String id = connectionRepository.saveAndFlush(connection).getId();
        ConnectorFeed feed = new ConnectorFeed();
        feed.setProjectId(project.getId());
        feed.setConnectionId(id);
        feed.setConnectorId(connectorId);
        feed.setIngestId(MetricCatalog.FEED_INGEST_ID);
        feed.setIntervalMinutes(360);
        feed.setStatus(ConnectorFeedStatus.ACTIVE);
        feed.setLastSuccessAt(NOW.minusHours(1));
        feedRepository.saveAndFlush(feed);
        return id;
    }

    private void followers(String connectionId, String connectorId, String platform, double value) {
        dailyRepository.upsert(UUID.randomUUID().toString(), project.getId(), connectionId, connectorId, "SOCIAL",
                "followers", platform, DAY, BigDecimal.valueOf(value), false);
    }

    private List<DimensionRowView> platformRows() {
        var detail = service.channel(project.getId(), MetricCatalog.channel("SOCIAL").orElseThrow(), 7, TODAY, NOW);
        DimensionTable table = detail.dimensions().stream().filter(d -> d.key().equals("platforms")).findFirst()
                .orElseThrow();
        return table.rows();
    }

    private static DimensionRowView row(List<DimensionRowView> rows, String key) {
        return rows.stream().filter(r -> r.key().equals(key)).findFirst().orElseThrow();
    }

    @Test
    void sandboxTiktokGetsItsOwnLabelledRowAndOtherPlatformsAreUnchanged() {
        String meta = connect("meta", "{}");
        String prod = connect("tiktok", "{\"appEnvironment\":\"production\"}");
        String sandbox = connect("tiktok", "{\"appEnvironment\":\"sandbox\"}");
        followers(meta, "meta", "instagram", 50);
        followers(prod, "tiktok", "tiktok", 1000);
        followers(sandbox, "tiktok", "tiktok", 7);

        List<DimensionRowView> rows = platformRows();

        assertThat(rows).extracting(DimensionRowView::key)
                .containsExactlyInAnyOrder("instagram", "tiktok", "tiktok:sandbox");
        DimensionRowView sandboxRow = row(rows, "tiktok:sandbox");
        assertThat(sandboxRow.sandbox()).isTrue();
        assertThat(sandboxRow.label()).isEqualTo(row(rows, "tiktok").label());
        assertThat(sandboxRow.values().get(0)).isEqualTo(7.0);
        assertThat(row(rows, "tiktok").sandbox()).isFalse();
        assertThat(row(rows, "tiktok").values().get(0)).isEqualTo(1000.0);
        assertThat(row(rows, "instagram").sandbox()).isFalse();
        assertThat(row(rows, "instagram").values().get(0)).isEqualTo(50.0);
    }

    @Test
    void sandboxConnectionLeavesProductionPerPlatformNumbersUnchangedAndTotalsIncludeIt() {
        String prod = connect("tiktok", "{}");
        followers(prod, "tiktok", "tiktok", 1000);
        var before = service.snapshot(project.getId(), 7, TODAY, NOW);
        double totalBefore = followersTotal(before);
        List<DimensionRowView> rowsBefore = platformRows();

        String sandbox = connect("tiktok", "{\"appEnvironment\":\"sandbox\"}");
        followers(sandbox, "tiktok", "tiktok", 7);
        var after = service.snapshot(project.getId(), 7, TODAY, NOW);

        assertThat(row(platformRows(), "tiktok").values()).isEqualTo(row(rowsBefore, "tiktok").values());
        assertThat(followersTotal(after)).isEqualTo(totalBefore + 7);
    }

    @Test
    void withoutASandboxConnectionNoRowIsSplitOrFlagged() {
        String prod = connect("tiktok", "{}");
        followers(prod, "tiktok", "tiktok", 1000);

        assertThat(platformRows()).extracting(DimensionRowView::key).containsExactly("tiktok");
        assertThat(platformRows()).noneMatch(DimensionRowView::sandbox);
    }

    private static double followersTotal(MarketingOverviewQueryService.Snapshot snapshot) {
        return snapshot.channels().get(com.conductor.integration.MetricChannel.SOCIAL).view().metrics().stream()
                .filter(m -> m.metric().equals("followers")).findFirst().orElseThrow().value();
    }
}
