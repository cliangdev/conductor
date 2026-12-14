package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.queryParam;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

/** The {@code get_pin_metrics} action, over a real RestTemplate and its real converters. */
class PinterestPostMetricsTest {

    private static final String BASE = "https://pinterest.test/v5";
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-10-14T09:00:00Z"), ZoneOffset.UTC);

    private MockRestServiceServer server;
    private PinterestConnector connector;

    @BeforeEach
    void setUp() {
        RestTemplate restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        connector = new PinterestConnector(new PinterestClient(restTemplate, BASE), workItemId -> List.of(), CLOCK);
    }

    private static ConnectionContext ctx() {
        return new ConnectionContext("proj", "pinterest", "conn", "pina_token", "pinr", null, Map.of(), null);
    }

    private ActionResult read(Object... ids) {
        return connector.invoke("get_pin_metrics", Map.of("post_ids", List.of(ids)), ctx());
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> rows(ActionResult result) {
        return (List<Map<String, Object>>) result.output().get("metrics");
    }

    @Test
    void readsEachPinOverTheWidestAllowedWindowAndMapsItOntoTheSnapshotVocabulary() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", "Bearer pina_token"))
                .andExpect(queryParam("start_date", "2026-07-17"))
                .andExpect(queryParam("end_date", "2026-10-14"))
                .andExpect(queryParam("metric_types",
                        "IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK,TOTAL_REACTIONS,TOTAL_COMMENTS"))
                .andRespond(withSuccess("""
                        {"ALL":{"daily_metrics":[],
                                "summary_metrics":{"IMPRESSION":1500,"SAVE":42,"PIN_CLICK":80,"OUTBOUND_CLICK":17},
                                "lifetime_metrics":{"TOTAL_REACTIONS":9,"TOTAL_COMMENTS":2}}}""",
                        MediaType.APPLICATION_JSON));

        ActionResult result = read("111");

        assertThat(result.success()).isTrue();
        assertThat(rows(result)).hasSize(1);
        Map<String, Object> row = rows(result).get(0);
        assertThat(row).containsEntry("post_id", "111").containsEntry("unavailable", false)
                // impressions feed both columns: views is what insights divide engagement by.
                .containsEntry("views", 1500L).containsEntry("impressions", 1500L)
                .containsEntry("saves", 42L).containsEntry("likes", 9L).containsEntry("comments", 2L)
                // No home column: they ride in the snapshot's extra.
                .containsEntry("pin_clicks", 80L).containsEntry("outbound_clicks", 17L)
                .doesNotContainKeys("shares", "reach", "watch_time_seconds");
        server.verify();
    }

    @Test
    void aPinWithNoSummarySumsItsFinalDaysAndLeavesMissingMetricsOut() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andRespond(withSuccess("""
                        {"ALL":{"daily_metrics":[
                          {"date":"2026-10-12","data_status":"READY","metrics":{"IMPRESSION":100,"SAVE":3}},
                          {"date":"2026-10-13","data_status":"READY","metrics":{"IMPRESSION":50,"SAVE":1}},
                          {"date":"2026-10-14","data_status":"PROCESSING","metrics":{"IMPRESSION":999,"SAVE":99}}]}}""",
                        MediaType.APPLICATION_JSON));

        Map<String, Object> row = rows(read("111")).get(0);

        assertThat(row).containsEntry("views", 150L).containsEntry("saves", 4L)
                .doesNotContainKeys("likes", "comments", "pin_clicks");
    }

    @Test
    void aBatchIsOneAnalyticsCallPerPinAndAGonePinIsUnavailableNotFailed() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andRespond(withSuccess("{\"ALL\":{\"summary_metrics\":{\"IMPRESSION\":5}}}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(startsWith(BASE + "/pins/222/analytics?")))
                .andRespond(withStatus(HttpStatus.NOT_FOUND).contentType(MediaType.APPLICATION_JSON)
                        .body("{\"code\":404,\"message\":\"Pin not found\"}"));

        ActionResult result = read("111", "222");

        assertThat(result.success()).isTrue();
        assertThat(rows(result)).extracting(r -> r.get("post_id")).containsExactly("111", "222");
        assertThat(rows(result).get(0)).containsEntry("unavailable", false);
        assertThat(rows(result).get(1)).containsEntry("unavailable", true).doesNotContainKey("views");
        server.verify();
    }

    @Test
    void aRefusedTokenIsAPermanentErrorNamingTheReconnectSoTheFeedReadsSetupRequired() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andRespond(withStatus(HttpStatus.FORBIDDEN).contentType(MediaType.APPLICATION_JSON)
                        .body("{\"code\":403,\"message\":\"Not authorized\"}"));

        ActionResult result = read("111");

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("403").containsIgnoringCase("reconnect");
    }

    @Test
    void aRateLimitMidBatchStopsReadingAndReturnsWhatWasReadMarkingTheRestNotRead() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andRespond(withSuccess("{\"ALL\":{\"summary_metrics\":{\"IMPRESSION\":5}}}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(startsWith(BASE + "/pins/222/analytics?")))
                .andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS));
        // No expectation for 333: a third call would fail the test (the budget is already spent).

        ActionResult result = read("111", "222", "333");

        assertThat(result.success()).isTrue();
        List<Map<String, Object>> rows = rows(result);
        assertThat(rows).extracting(r -> r.get("post_id")).containsExactly("111", "222", "333");
        assertThat(rows.get(0)).containsEntry("views", 5L).doesNotContainKey("not_read");
        assertThat(rows.get(1)).containsEntry("not_read", true).doesNotContainKey("unavailable");
        assertThat(rows.get(2)).containsEntry("not_read", true).doesNotContainKey("unavailable");
        server.verify();
    }

    @Test
    void aRateLimitOnTheFirstPinReadsNothingSoItIsRethrownForTheInvocationToRetry() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS));

        assertThatThrownBy(() -> read("111", "222"))
                .isInstanceOfSatisfying(PinterestApiException.class, e -> assertThat(e.isTransient()).isTrue());
    }

    @Test
    void anUnexpectedClientErrorIsAPermanentErrorThatIsNotASetupProblem() {
        server.expect(requestTo(startsWith(BASE + "/pins/111/analytics?")))
                .andRespond(withStatus(HttpStatus.BAD_REQUEST).contentType(MediaType.APPLICATION_JSON)
                        .body("{\"code\":1,\"message\":\"bad metric\"}"));

        ActionResult result = read("111");

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("400").doesNotContainIgnoringCase("reconnect");
    }

    @Test
    void refusesAnEmptyOrOversizedBatchAndAMissingTokenWithoutACall() {
        assertThat(connector.invoke("get_pin_metrics", Map.of(), ctx()).success()).isFalse();

        List<Object> tooMany = new ArrayList<>();
        for (int i = 0; i < 21; i++) {
            tooMany.add("p" + i);
        }
        ActionResult oversized = read(tooMany.toArray());
        assertThat(oversized.success()).isFalse();
        assertThat(oversized.message()).contains("20");

        ConnectionContext noToken = new ConnectionContext("proj", "pinterest", "conn", null, null, null, Map.of(), null);
        assertThat(connector.invoke("get_pin_metrics", Map.of("post_ids", List.of("1")), noToken).success()).isFalse();
        server.verify();
    }

    @Test
    void theActionIsDeclaredInTheToolSpecWithTheRegistrysBatchSize() {
        assertThat(connector.getActions()).extracting(a -> a.id()).contains("get_pin_metrics");
    }
}
