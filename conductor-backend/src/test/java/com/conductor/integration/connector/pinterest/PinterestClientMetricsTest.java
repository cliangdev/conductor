package com.conductor.integration.connector.pinterest;

import com.conductor.integration.connector.pinterest.model.PinterestAnalytics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.time.LocalDate;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

/**
 * The analytics reads over a real {@link RestTemplate} and its real converters: the response is fetched as
 * text and parsed with the client's own mapper because the converters here cannot build a Jackson 2 tree.
 */
class PinterestClientMetricsTest {

    private static final String BASE = "https://pinterest.test/v5";

    private MockRestServiceServer server;
    private PinterestClient client;

    @BeforeEach
    void setUp() {
        RestTemplate restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        client = new PinterestClient(restTemplate, BASE);
    }

    @Test
    void parsesDaysStatusesSummaryAndLifetimeOutOfTheAllBucket() {
        server.expect(requestTo(startsWith(BASE + "/user_account/analytics?")))
                .andRespond(withSuccess("""
                        {"ALL":{"daily_metrics":[
                          {"date":"2026-10-12","data_status":"READY","metrics":{"IMPRESSION":10,"SAVE":2.0}},
                          {"date":"2026-10-13","data_status":"PROCESSING","metrics":{"IMPRESSION":1}},
                          {"date":"not-a-date","data_status":"READY","metrics":{}}],
                         "summary_metrics":{"IMPRESSION":11},
                         "lifetime_metrics":{"TOTAL_REACTIONS":3}}}""", MediaType.APPLICATION_JSON));

        PinterestAnalytics analytics = client.getAccountAnalytics("t", LocalDate.of(2026, 10, 12),
                LocalDate.of(2026, 10, 13), List.of("IMPRESSION", "SAVE"));

        assertThat(analytics.days()).hasSize(2);
        assertThat(analytics.days().get(0).ready()).isTrue();
        assertThat(analytics.days().get(0).metrics()).containsEntry("IMPRESSION", 10.0).containsEntry("SAVE", 2.0);
        assertThat(analytics.days().get(1).ready()).isFalse();
        assertThat(analytics.summary()).containsEntry("IMPRESSION", 11.0);
        assertThat(analytics.lifetime()).containsEntry("TOTAL_REACTIONS", 3.0);
    }

    @Test
    void anEmptyOrUnrecognisedBodyIsAnEmptyReadNotAFailure() {
        server.expect(requestTo(startsWith(BASE + "/pins/1/analytics?")))
                .andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(startsWith(BASE + "/pins/2/analytics?")))
                .andRespond(withSuccess("{\"A\":{},\"B\":{}}", MediaType.APPLICATION_JSON));

        LocalDate day = LocalDate.of(2026, 10, 14);
        assertThat(client.getPinAnalytics("t", "1", day, day, List.of("SAVE")).days()).isEmpty();
        assertThat(client.getPinAnalytics("t", "2", day, day, List.of("SAVE")).summary()).isEmpty();
    }
}
