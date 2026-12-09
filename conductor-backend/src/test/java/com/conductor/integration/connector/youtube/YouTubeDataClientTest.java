package com.conductor.integration.connector.youtube;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withBadRequest;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

/**
 * {@link YouTubeDataClient#listVideoAnalytics} against a {@link MockRestServiceServer}, driven through the
 * real Jackson converters exactly as {@code MetaGraphClientTest} drives {@code MetaGraphClient} — the
 * Analytics API's {@code columnHeaders}/{@code rows} report shape and the 403 fallback are what matter,
 * not the request plumbing (already covered by {@link YouTubeDataClientSsrfGuardTest} for the upload path).
 */
class YouTubeDataClientTest {

    private RestTemplate restTemplate;
    private MockRestServiceServer server;
    private YouTubeDataClient client;

    @BeforeEach
    void setUp() {
        restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        client = new YouTubeDataClient(restTemplate);
    }

    @Test
    void listVideoAnalytics_parsesWatchTimeAndRetentionFromTheColumnarReport() {
        server.expect(requestTo(org.hamcrest.Matchers.allOf(
                        org.hamcrest.Matchers.containsString("youtubeanalytics.googleapis.com/v2/reports"),
                        org.hamcrest.Matchers.containsString("ids=channel"),
                        org.hamcrest.Matchers.containsString("dimensions=video"),
                        org.hamcrest.Matchers.containsString("filters=video"))))
                .andExpect(method(org.springframework.http.HttpMethod.GET))
                .andRespond(withSuccess("{"
                        + "\"columnHeaders\":["
                        + "{\"name\":\"video\"},"
                        + "{\"name\":\"views\"},"
                        + "{\"name\":\"estimatedMinutesWatched\"},"
                        + "{\"name\":\"averageViewDuration\"},"
                        + "{\"name\":\"averageViewPercentage\"}],"
                        + "\"rows\":[[\"vid-1\",500,120.0,45.5,62.3]]}",
                        MediaType.APPLICATION_JSON));

        List<YouTubeDataClient.VideoAnalytics> result =
                client.listVideoAnalytics("token", List.of("vid-1"), null);

        assertThat(result).singleElement().satisfies(a -> {
            assertThat(a.id()).isEqualTo("vid-1");
            assertThat(a.estimatedMinutesWatched()).isEqualTo(120.0);
            assertThat(a.averageViewDurationSeconds()).isEqualTo(45.5);
            assertThat(a.averageViewPercentage()).isEqualTo(62.3);
            assertThat(a.engagedViews()).isNull(); // the report carried no such column
            assertThat(a.forbidden()).isFalse();
        });
        server.verify();
    }

    @Test
    void listVideoAnalytics_forbidden_returnsNullsMarkedForbiddenRatherThanThrowing() {
        server.expect(requestTo(org.hamcrest.Matchers.containsString("youtubeanalytics.googleapis.com")))
                .andRespond(withStatus(org.springframework.http.HttpStatus.FORBIDDEN)
                        .body("{\"error\":{\"message\":\"insufficient scope\"}}")
                        .contentType(MediaType.APPLICATION_JSON));

        List<YouTubeDataClient.VideoAnalytics> result =
                client.listVideoAnalytics("token", List.of("vid-1", "vid-2"), null);

        assertThat(result).hasSize(2).allSatisfy(a -> {
            assertThat(a.estimatedMinutesWatched()).isNull();
            assertThat(a.averageViewDurationSeconds()).isNull();
            assertThat(a.averageViewPercentage()).isNull();
            assertThat(a.forbidden()).isTrue();
        });
        server.verify();
    }

    @Test
    void listVideoAnalytics_badRequest_returnsNullsWithoutMarkingForbidden() {
        server.expect(requestTo(org.hamcrest.Matchers.containsString("youtubeanalytics.googleapis.com")))
                .andRespond(withBadRequest().body("{\"error\":{\"message\":\"invalid filter\"}}")
                        .contentType(MediaType.APPLICATION_JSON));
        // The report is retried once without engagedViews, and refused again.
        server.expect(requestTo(org.hamcrest.Matchers.containsString("youtubeanalytics.googleapis.com")))
                .andRespond(withBadRequest().body("{\"error\":{\"message\":\"invalid filter\"}}")
                        .contentType(MediaType.APPLICATION_JSON));

        List<YouTubeDataClient.VideoAnalytics> result =
                client.listVideoAnalytics("token", List.of("vid-1"), null);

        assertThat(result).singleElement().satisfies(a -> assertThat(a.forbidden()).isFalse());
        server.verify();
    }

    @Test
    void listVideoAnalytics_emptyIds_neverCallsTheApi() {
        assertThat(client.listVideoAnalytics("token", List.of(), null)).isEmpty();
        server.verify();
    }

    @Test
    void listVideoAudience_parsesAgeGenderAndCountryReports() {
        server.expect(requestTo(org.hamcrest.Matchers.allOf(
                        org.hamcrest.Matchers.containsString("dimensions=ageGroup,gender"),
                        org.hamcrest.Matchers.containsString("metrics=viewerPercentage"),
                        org.hamcrest.Matchers.containsString("filters=video==vid-1"))))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"ageGroup\"},{\"name\":\"gender\"},"
                        + "{\"name\":\"viewerPercentage\"}],\"rows\":[[\"age25-34\",\"female\",31.5],"
                        + "[\"age65-\",\"male\",2.0]]}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(org.hamcrest.Matchers.allOf(
                        org.hamcrest.Matchers.containsString("dimensions=country"),
                        org.hamcrest.Matchers.containsString("sort=-views"),
                        org.hamcrest.Matchers.containsString("maxResults=10"))))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"country\"},{\"name\":\"views\"}],"
                        + "\"rows\":[[\"US\",900],[\"GB\",40]]}", MediaType.APPLICATION_JSON));

        YouTubeDataClient.VideoAudience audience = client.listVideoAudience("token", "vid-1");

        assertThat(audience.ageGender()).containsExactly(
                new YouTubeDataClient.AgeGender("age25-34", "female", 31.5),
                new YouTubeDataClient.AgeGender("age65-", "male", 2.0));
        assertThat(audience.countries()).containsExactly(
                new YouTubeDataClient.CountryViews("US", 900L), new YouTubeDataClient.CountryViews("GB", 40L));
        server.verify();
    }

    @Test
    void listVideoAudience_noRowsInEitherReport_returnsNull() {
        server.expect(requestTo(org.hamcrest.Matchers.containsString("dimensions=ageGroup,gender")))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"ageGroup\"}]}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(org.hamcrest.Matchers.containsString("dimensions=country")))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"country\"},{\"name\":\"views\"}],"
                        + "\"rows\":[]}", MediaType.APPLICATION_JSON));

        assertThat(client.listVideoAudience("token", "vid-1")).isNull();
        server.verify();
    }

    @Test
    void listVideoAudience_zeroViewCountriesAndZeroPercentBands_areDropped() {
        // Seen live on Rexipe's Shorts: no age/gender rows, and countries listed with 0 views.
        server.expect(requestTo(org.hamcrest.Matchers.containsString("dimensions=ageGroup,gender")))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"ageGroup\"},{\"name\":\"gender\"},"
                        + "{\"name\":\"viewerPercentage\"}],\"rows\":[[\"age25-34\",\"female\",0.0]]}",
                        MediaType.APPLICATION_JSON));
        server.expect(requestTo(org.hamcrest.Matchers.containsString("dimensions=country")))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"country\"},{\"name\":\"views\"}],"
                        + "\"rows\":[[\"US\",374],[\"BD\",0],[\"FR\",0]]}", MediaType.APPLICATION_JSON));

        YouTubeDataClient.VideoAudience audience = client.listVideoAudience("token", "vid-1");

        assertThat(audience.ageGender()).isEmpty();
        assertThat(audience.countries()).containsExactly(new YouTubeDataClient.CountryViews("US", 374L));
        server.verify();
    }

    @Test
    void listVideoAudience_onlyZeroViewCountries_returnsNull() {
        server.expect(requestTo(org.hamcrest.Matchers.containsString("dimensions=ageGroup,gender")))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"ageGroup\"}]}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(org.hamcrest.Matchers.containsString("dimensions=country")))
                .andRespond(withSuccess("{\"columnHeaders\":[{\"name\":\"country\"},{\"name\":\"views\"}],"
                        + "\"rows\":[[\"US\",0]]}", MediaType.APPLICATION_JSON));

        assertThat(client.listVideoAudience("token", "vid-1")).isNull();
        server.verify();
    }
}
