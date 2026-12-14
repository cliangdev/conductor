package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ChannelMetricPoint;
import com.conductor.integration.ChannelMetricsSourceException;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorHealth;
import com.conductor.integration.IngestSink;
import com.conductor.integration.IngestSpec;
import com.conductor.integration.MetricChannel;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.queryParam;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class PinterestChannelMetricsTest {

    private static final String BASE = "https://pinterest.test/v5";
    private static final LocalDate TODAY = LocalDate.of(2026, 10, 14);

    private MockRestServiceServer server;
    private PinterestConnector connector;

    @BeforeEach
    void setUp() {
        RestTemplate restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        connector = new PinterestConnector(new PinterestClient(restTemplate, BASE));
    }

    private static ConnectionContext ctx() {
        return new ConnectionContext("proj", "pinterest", "conn", "pina_token", "pinr", null, Map.of(), null);
    }

    private static String day(LocalDate date, String status, String metrics) {
        return "{\"date\":\"" + date + "\",\"data_status\":\"" + status + "\",\"metrics\":" + metrics + "}";
    }

    private static String analytics(String bucket, String... days) {
        return "{\"" + bucket + "\":{\"daily_metrics\":[" + String.join(",", days)
                + "],\"summary_metrics\":{\"IMPRESSION\":999999}}}";
    }

    private void expectAccountOk() {
        server.expect(requestTo(BASE + "/user_account")).andExpect(method(HttpMethod.GET))
                .andRespond(withSuccess("{\"id\":\"1\",\"username\":\"rexipeio\",\"account_type\":\"BUSINESS\","
                        + "\"follower_count\":321,\"pin_count\":50,\"monthly_views\":1000}", MediaType.APPLICATION_JSON));
    }

    @Test
    void declaresASocialSourceWithNinetyDaysOfHistoryAndAThreeDayTrailingWindow() {
        assertThat(connector.channel()).isEqualTo(MetricChannel.SOCIAL);
        // Pinterest allows 90 days back; the boundary day itself is avoided.
        assertThat(connector.backfillDays()).isEqualTo(89);
        assertThat(connector.trailingDays()).isEqualTo(3);
        assertThat(connector.maxDaysPerPull()).isEqualTo(90);
        assertThat(connector.prunesMissingDimensions()).isFalse();
        // Followers is a reading; everything else is a daily flow that Pinterest finalises.
        assertThat(connector.snapshot("followers")).isTrue();
        for (String flow : List.of("impressions", "saves", "pin_clicks", "website_clicks")) {
            assertThat(connector.snapshot(flow)).as(flow).isFalse();
        }
    }

    @Test
    void toolSpecDeclaresBothFeedsOnTheirSinksWithinTheAnalyticsBudget() {
        List<IngestSpec> ingest = connector.getToolSpec().ingest();

        assertThat(ingest).extracting(IngestSpec::id).containsExactly("post_metrics", "channel_metrics");
        assertThat(ingest.get(0).sink()).isEqualTo(IngestSink.POST_METRICS);
        // 2 calls x 20 Pins = at most 40 analytics calls a pull, under the 60 a minute per user.
        assertThat(ingest.get(0).quota().maxCallsPerPull() * 20).isLessThanOrEqualTo(60);
        // A Pin can only be read for the 89 days the analytics window reaches back.
        assertThat(ingest.get(0).quota().maxPostAgeDays()).isEqualTo(89);
        assertThat(ingest.get(1).sink()).isEqualTo(IngestSink.CHANNEL_METRICS);
        assertThat(ingest.get(1).defaultIntervalMinutes()).isEqualTo(360);
        assertThat(ingest.get(1).quota()).isNull();
    }

    @Test
    void asksForOrganicUnsplitDataOverTheRequestedWindow() {
        LocalDate from = TODAY.minusDays(10);
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", "Bearer pina_token"))
                .andExpect(queryParam("start_date", from.toString()))
                .andExpect(queryParam("end_date", TODAY.toString()))
                .andExpect(queryParam("content_type", "ORGANIC"))
                .andExpect(queryParam("split_field", "NO_SPLIT"))
                .andExpect(queryParam("metric_types", "IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK"))
                .andRespond(withSuccess(analytics("ALL"), MediaType.APPLICATION_JSON));
        expectAccountOk();

        connector.pullDaily(ctx(), from, TODAY);

        server.verify();
    }

    @Test
    void aBackfillIsClampedToTheApisNinetyDayWindow() {
        LocalDate clamped = TODAY.minusDays(89);
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andExpect(queryParam("start_date", clamped.toString()))
                .andRespond(withSuccess(analytics("ALL"), MediaType.APPLICATION_JSON));
        expectAccountOk();

        connector.pullDaily(ctx(), TODAY.minusDays(200), TODAY);

        server.verify();
    }

    @Test
    void emitsOnlyReadyDaysUnderTheConductorMetricKeys() {
        LocalDate d1 = TODAY.minusDays(3);
        LocalDate d2 = TODAY.minusDays(2);
        LocalDate d3 = TODAY.minusDays(1);
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess(analytics("ALL",
                        day(d1, "READY", "{\"IMPRESSION\":1200,\"SAVE\":30,\"PIN_CLICK\":45,\"OUTBOUND_CLICK\":12}"),
                        // A zero on a READY day is a real zero and is stored.
                        day(d2, "READY", "{\"IMPRESSION\":800,\"SAVE\":0,\"PIN_CLICK\":20,\"OUTBOUND_CLICK\":0}"),
                        // Still processing: the numbers are partial, so nothing is written, not even a zero.
                        day(d3, "PROCESSING", "{\"IMPRESSION\":5,\"SAVE\":0,\"PIN_CLICK\":0,\"OUTBOUND_CLICK\":0}"),
                        day(TODAY, "ESTIMATE", "{\"IMPRESSION\":1}")), MediaType.APPLICATION_JSON));
        expectAccountOk();

        List<ChannelMetricPoint> points = connector.pullDaily(ctx(), TODAY.minusDays(5), TODAY);

        assertThat(points).extracting(ChannelMetricPoint::metric, ChannelMetricPoint::dimensionKey,
                        ChannelMetricPoint::day, p -> p.value().longValue())
                .containsExactlyInAnyOrder(
                        tuple("impressions", "pinterest", d1, 1200L),
                        tuple("saves", "pinterest", d1, 30L),
                        tuple("pin_clicks", "pinterest", d1, 45L),
                        tuple("website_clicks", "pinterest", d1, 12L),
                        tuple("impressions", "pinterest", d2, 800L),
                        tuple("saves", "pinterest", d2, 0L),
                        tuple("pin_clicks", "pinterest", d2, 20L),
                        tuple("website_clicks", "pinterest", d2, 0L),
                        tuple("followers", "pinterest", TODAY, 321L));
        server.verify();
    }

    @Test
    void aMetricPinterestLeavesOutOfAReadyDayWritesNoPointForIt() {
        LocalDate d1 = TODAY.minusDays(2);
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess(analytics("ALL", day(d1, "READY", "{\"IMPRESSION\":10}")),
                        MediaType.APPLICATION_JSON));
        expectAccountOk();

        assertThat(connector.pullDaily(ctx(), d1, TODAY))
                .extracting(ChannelMetricPoint::metric)
                .containsExactlyInAnyOrder("impressions", "followers");
    }

    @Test
    void daysOutsideTheRequestedWindowAreIgnored() {
        LocalDate inside = TODAY.minusDays(1);
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess(analytics("ALL",
                        day(TODAY.minusDays(9), "READY", "{\"IMPRESSION\":7}"),
                        day(inside, "READY", "{\"IMPRESSION\":9}")), MediaType.APPLICATION_JSON));
        expectAccountOk();

        assertThat(connector.pullDaily(ctx(), TODAY.minusDays(2), TODAY))
                .filteredOn(p -> p.metric().equals("impressions"))
                .extracting(ChannelMetricPoint::day).containsExactly(inside);
    }

    @Test
    void readsTheOnlyBucketWhenPinterestDoesNotCallItAll() {
        LocalDate d1 = TODAY.minusDays(2);
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess(analytics("NO_SPLIT", day(d1, "READY", "{\"SAVE\":4}")),
                        MediaType.APPLICATION_JSON));
        expectAccountOk();

        assertThat(connector.pullDaily(ctx(), d1, TODAY)).extracting(ChannelMetricPoint::metric)
                .contains("saves");
    }

    @Test
    void anAccountWithNoFollowerCountWritesNoFollowerPoint() {
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess(analytics("ALL"), MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE + "/user_account"))
                .andRespond(withSuccess("{\"id\":\"1\",\"username\":\"x\"}", MediaType.APPLICATION_JSON));

        assertThat(connector.pullDaily(ctx(), TODAY, TODAY)).isEmpty();
    }

    // ---- failures ----------------------------------------------------------------------------------

    private void assertFails(HttpStatus status, ConnectorHealth expected) {
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withStatus(status).contentType(MediaType.APPLICATION_JSON)
                        .body("{\"code\":2,\"message\":\"nope\"}"));

        assertThatThrownBy(() -> connector.pullDaily(ctx(), TODAY, TODAY))
                .isInstanceOfSatisfying(ChannelMetricsSourceException.class,
                        e -> assertThat(e.health()).as(status.toString()).isEqualTo(expected));
    }

    @Test
    void anExpiredOrScopelessTokenIsSetupRequired() {
        assertFails(HttpStatus.UNAUTHORIZED, ConnectorHealth.SETUP_REQUIRED);
    }

    @Test
    void aForbiddenReadIsSetupRequired() {
        assertFails(HttpStatus.FORBIDDEN, ConnectorHealth.SETUP_REQUIRED);
    }

    @Test
    void aRateLimitIsDegradedNotSetupRequired() {
        assertFails(HttpStatus.TOO_MANY_REQUESTS, ConnectorHealth.DEGRADED);
    }

    @Test
    void aPinterestServerErrorIsDegraded() {
        assertFails(HttpStatus.BAD_GATEWAY, ConnectorHealth.DEGRADED);
        server.reset();
        assertFails(HttpStatus.INTERNAL_SERVER_ERROR, ConnectorHealth.DEGRADED);
    }

    @Test
    void anUnexpectedClientErrorIsDegradedBecauseTheUserCannotFixIt() {
        assertFails(HttpStatus.BAD_REQUEST, ConnectorHealth.DEGRADED);
    }

    @Test
    void aFailingAccountReadAfterAGoodAnalyticsReadFailsTheWholePull() {
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess(analytics("ALL"), MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE + "/user_account")).andRespond(withStatus(HttpStatus.SERVICE_UNAVAILABLE));

        assertThatThrownBy(() -> connector.pullDaily(ctx(), TODAY, TODAY))
                .isInstanceOfSatisfying(ChannelMetricsSourceException.class,
                        e -> assertThat(e.health()).isEqualTo(ConnectorHealth.DEGRADED));
    }

    @Test
    void aMissingTokenIsSetupRequiredWithoutACall() {
        ConnectionContext noToken = new ConnectionContext("proj", "pinterest", "conn", null, null, null, Map.of(), null);

        assertThatThrownBy(() -> connector.pullDaily(noToken, TODAY, TODAY))
                .isInstanceOfSatisfying(ChannelMetricsSourceException.class,
                        e -> assertThat(e.health()).isEqualTo(ConnectorHealth.SETUP_REQUIRED));
        server.verify();
    }
}
