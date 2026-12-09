package com.conductor.marketing.report;

import com.conductor.entity.Connection;
import com.conductor.integration.ingest.ChannelDimensionStateStore;
import com.conductor.repository.ChannelMetricDailyRepository;
import com.conductor.repository.ChannelMetricDefinitionRepository;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.integration.ingest.ConnectorFeedRepository;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;

import static org.assertj.core.api.Assertions.assertThat;

/** Report benchmarks are judged on Production connections only; Sandbox values never enter a comparison (COND-100). */
@Transactional
class MarketingReportSandboxTest extends AbstractNoneWebIntegrationTest {

    private static final LocalDate TODAY = LocalDate.now(ZoneOffset.UTC);
    private static final OffsetDateTime NOW = OffsetDateTime.now(ZoneOffset.UTC);

    @Autowired private MarketingReportService service;
    @Autowired private MarketingBenchmarkRepository benchmarkRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private ConnectionRepository connectionRepository;
    @Autowired private ConnectorFeedRepository feedRepository;
    @Autowired private ChannelMetricDailyRepository dailyRepository;
    @Autowired private ChannelMetricDefinitionRepository definitionRepository;
    @Autowired private ChannelDimensionStateStore stateStore;
    @Autowired private WorkItemRepository workItemRepository;

    private MarketingReportFixture f;

    @BeforeEach
    void setUp() {
        f = new MarketingReportFixture(userRepository, projectRepository, connectionRepository, feedRepository,
                dailyRepository, definitionRepository, stateStore, workItemRepository);
        MarketingBenchmark b = new MarketingBenchmark();
        b.setProjectId(f.project.getId());
        b.setMetricRef("SOCIAL.followers");
        b.setValue(java.math.BigDecimal.valueOf(500));
        b.setSourceName("Example Study");
        b.setSourceUrl("https://example.com/study");
        b.setCheckedOn(TODAY);
        b.setNumerator("followers");
        benchmarkRepository.saveAndFlush(b);
    }

    private String tiktok(String environment) {
        String id = f.connect("tiktok", NOW.minusHours(1));
        Connection c = connectionRepository.findById(id).orElseThrow();
        c.setConfigJson("{\"appEnvironment\":\"" + environment + "\"}");
        connectionRepository.saveAndFlush(c);
        return id;
    }

    private void followers(String connection, double value) {
        for (int d = 1; d <= 7; d++) {
            f.put(connection, "tiktok", "SOCIAL", "followers", "tiktok", TODAY.minusDays(d), value);
        }
    }

    private MarketingReportService.Benchmark followersBenchmark() {
        return service.report(f.project.getId(), "7d").benchmarks().stream()
                .filter(b -> b.metricRef().equals("SOCIAL.followers")).findFirst().orElseThrow();
    }

    @Test
    void benchmarkComparesProductionOnlyWhenBothEnvironmentsReport() {
        followers(tiktok("production"), 1000);
        followers(tiktok("sandbox"), 7);

        var benchmark = followersBenchmark();

        assertThat(benchmark.value()).isEqualTo(1000.0);
        assertThat(benchmark.judged()).isTrue();
    }

    @Test
    void benchmarkIsNotJudgedWhenOnlyASandboxConnectionReports() {
        followers(tiktok("sandbox"), 7);

        var benchmark = followersBenchmark();

        assertThat(benchmark.value()).isNull();
        assertThat(benchmark.judged()).isFalse();
    }

    @Test
    void sandboxConnectionLeavesTheBenchmarksAndSourcesUnchanged() {
        followers(tiktok("production"), 1000);
        var before = service.report(f.project.getId(), "7d");

        followers(tiktok("sandbox"), 7);
        var after = service.report(f.project.getId(), "7d");

        assertThat(after.benchmarks()).isEqualTo(before.benchmarks());
        assertThat(after.sources()).isEqualTo(before.sources());
    }
}
