package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.media.PublishMedia;
import com.conductor.integration.media.PublishMediaResolver;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.ExpectedCount.never;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

/**
 * {@code publish_pin} and {@code get_pin}: the request bodies Pinterest receives, and above all the
 * duplicate-safety rule. Pinterest has no idempotency key, so a create whose request may have reached it must
 * come back as a permanent error (never thrown, never retried), and only a failure that proves the request
 * was never processed may throw.
 */
class PinterestPublishActionTest {

    private static final String TOKEN = "pina_access_token";
    private static final String BASE = "https://pinterest.test/v5";
    private static final String PIN_RESPONSE =
            "{\"id\":\"813744226420795884\",\"board_id\":\"b1\",\"title\":\"Dinner\",\"link\":\"https://rexipe.io/x\","
                    + "\"created_at\":\"2026-12-14T10:00:00\"}";

    private MockRestServiceServer server;
    private PinterestConnector connector;
    private final List<String> resolvedFor = new ArrayList<>();
    private List<PublishMedia> media;

    @BeforeEach
    void setUp() {
        RestTemplate restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        media = new ArrayList<>(List.of(image("https://signed.test/a.jpg")));
        PublishMediaResolver resolver = new PublishMediaResolver() {
            @Override
            public List<PublishMedia> resolve(String workItemId) {
                return resolve(workItemId, List.of());
            }

            @Override
            public List<PublishMedia> resolve(String workItemId, List<String> assetIds) {
                resolvedFor.add(workItemId + "|" + assetIds);
                return media;
            }
        };
        connector = new PinterestConnector(new PinterestClient(restTemplate, BASE), resolver);
    }

    private static PublishMedia image(String url) {
        return new PublishMedia(url, "gcs/" + url, "image/jpeg", 1024L);
    }

    private static ConnectionContext ctx() {
        return new ConnectionContext("proj", "pinterest", "conn-1", TOKEN, "pinr_refresh", null, Map.of(), null);
    }

    private static Map<String, Object> input(Object... keyValues) {
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("work_item_id", "post-1");
        input.put("target_id", "target-1");
        input.put("asset_ids", List.of("asset-1"));
        input.put("board_id", "b1");
        for (int i = 0; i < keyValues.length; i += 2) {
            input.put((String) keyValues[i], keyValues[i + 1]);
        }
        return input;
    }

    private ActionResult publish(Map<String, Object> input) {
        return connector.invoke("publish_pin", input, ctx());
    }

    // ---- request bodies ----------------------------------------------------------------------------

    @Test
    void aSingleImageBecomesAnImageUrlSourceWithEveryFieldPassedThrough() {
        server.expect(requestTo(BASE + "/pins")).andExpect(method(HttpMethod.POST))
                .andExpect(header("Authorization", "Bearer " + TOKEN))
                .andExpect(header("Content-Type", MediaType.APPLICATION_JSON_VALUE))
                .andExpect(jsonPath("$.board_id").value("b1"))
                .andExpect(jsonPath("$.title").value("Dinner"))
                .andExpect(jsonPath("$.description").value("A quick weeknight dinner."))
                .andExpect(jsonPath("$.link").value("https://rexipe.io/x"))
                .andExpect(jsonPath("$.alt_text").value("A bowl of soup"))
                .andExpect(jsonPath("$.media_source.source_type").value("image_url"))
                .andExpect(jsonPath("$.media_source.url").value("https://signed.test/a.jpg"))
                .andExpect(jsonPath("$.ai_disclosures").doesNotExist())
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        ActionResult result = publish(input("title", "Dinner", "description", "A quick weeknight dinner.",
                "link", "https://rexipe.io/x", "alt_text", "A bowl of soup"));

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("pin_id", "813744226420795884")
                .containsEntry("permalink", "https://www.pinterest.com/pin/813744226420795884/");
        // The destination's own selection is what is resolved, not the Post's whole set.
        assertThat(resolvedFor).containsExactly("post-1|[asset-1]");
        server.verify();
    }

    @Test
    void absentOptionalFieldsAreOmittedRatherThanSentAsNull() {
        server.expect(requestTo(BASE + "/pins"))
                .andExpect(content().json("{\"board_id\":\"b1\",\"media_source\":{\"source_type\":\"image_url\","
                        + "\"url\":\"https://signed.test/a.jpg\"}}", true))
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        assertThat(publish(input()).success()).isTrue();
        server.verify();
    }

    @Test
    void twoToFiveImagesBecomeAMultipleImageUrlsSourceInOrder() {
        media = new ArrayList<>(List.of(image("https://signed.test/1.jpg"), image("https://signed.test/2.jpg"),
                image("https://signed.test/3.jpg")));
        server.expect(requestTo(BASE + "/pins"))
                .andExpect(jsonPath("$.media_source.source_type").value("multiple_image_urls"))
                .andExpect(jsonPath("$.media_source.items.length()").value(3))
                .andExpect(jsonPath("$.media_source.items[0].url").value("https://signed.test/1.jpg"))
                .andExpect(jsonPath("$.media_source.items[1].url").value("https://signed.test/2.jpg"))
                .andExpect(jsonPath("$.media_source.items[2].url").value("https://signed.test/3.jpg"))
                .andExpect(jsonPath("$.media_source.url").doesNotExist())
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        assertThat(publish(input("title", "Dinner")).success()).isTrue();
        server.verify();
    }

    @Test
    void fiveImagesIsTheMostACarouselTakes() {
        media = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            media.add(image("https://signed.test/" + i + ".jpg"));
        }
        server.expect(requestTo(BASE + "/pins")).andExpect(jsonPath("$.media_source.items.length()").value(5))
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        assertThat(publish(input()).success()).isTrue();
        server.verify();
    }

    @Test
    void aiModifiedDeclaresTheDisclosureWhetherItArrivesAsABooleanOrAString() {
        for (Object flag : new Object[] {true, "true", "TRUE"}) {
            setUp();
            server.expect(requestTo(BASE + "/pins"))
                    .andExpect(jsonPath("$.ai_disclosures.values.length()").value(1))
                    .andExpect(jsonPath("$.ai_disclosures.values[0]").value("AI_MODIFIED"))
                    .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));
            assertThat(publish(input("ai_modified", flag)).success()).as(String.valueOf(flag)).isTrue();
            server.verify();
        }
    }

    @Test
    void aiModifiedFalseSendsNoDisclosure() {
        server.expect(requestTo(BASE + "/pins")).andExpect(jsonPath("$.ai_disclosures").doesNotExist())
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        assertThat(publish(input("ai_modified", false)).success()).isTrue();
        server.verify();
    }

    @Test
    void altTextIsDroppedOnACarouselBecauseItWouldDescribeOnlyOneSlide() {
        media = new ArrayList<>(List.of(image("https://signed.test/1.jpg"), image("https://signed.test/2.jpg")));
        server.expect(requestTo(BASE + "/pins")).andExpect(jsonPath("$.alt_text").doesNotExist())
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        assertThat(publish(input("alt_text", "A bowl of soup")).success()).isTrue();
        server.verify();
    }

    // ---- refused before any request is made ---------------------------------------------------------

    @Test
    void inputThePinterestApiWouldRejectIsRefusedWithoutACall() {
        server.expect(never(), requestTo(BASE + "/pins")).andRespond(withSuccess());

        Map<String, Object> noBoard = input();
        noBoard.remove("board_id");
        assertThat(publish(noBoard).message()).contains("board_id");
        assertThat(publish(input("title", "t".repeat(101))).message()).contains("title is 101").contains("100");
        assertThat(publish(input("description", "d".repeat(801))).message()).contains("description is 801").contains("800");
        assertThat(publish(input("alt_text", "a".repeat(501))).message()).contains("alt text is 501").contains("500");
        assertThat(publish(input("link", "rexipe.io/x")).message()).contains("absolute http(s) URL");
        assertThat(publish(input("link", "https://rexipe.io/" + "a".repeat(2040))).message()).contains("link is").contains("2048");
        server.verify();
    }

    @Test
    void aVideoIsAPermanentErrorBecauseVideoPinsArePending() {
        media = new ArrayList<>(List.of(new PublishMedia("https://signed.test/v.mp4", "gcs/v", "video/mp4", 9L)));
        server.expect(never(), requestTo(BASE + "/pins")).andRespond(withSuccess());

        ActionResult result = publish(input());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("video Pins aren't supported yet");
        server.verify();
    }

    @Test
    void moreThanFiveImagesAndNoImagesArePermanentErrors() {
        server.expect(never(), requestTo(BASE + "/pins")).andRespond(withSuccess());
        media = new ArrayList<>();
        for (int i = 0; i < 6; i++) {
            media.add(image("https://signed.test/" + i + ".jpg"));
        }
        assertThat(publish(input()).message()).contains("at most 5").contains("6");

        media = new ArrayList<>();
        assertThat(publish(input()).message()).contains("at least one image");
        server.verify();
    }

    @Test
    void aMediaResolutionFailureIsAPermanentError() {
        PinterestConnector failing = new PinterestConnector(new PinterestClient(new RestTemplate(), BASE),
                workItemId -> { throw new IllegalStateException("bucket gone"); });

        ActionResult result = failing.invoke("publish_pin", input(), ctx());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("Could not resolve media").contains("bucket gone");
    }

    // ---- duplicate safety: what may be retried and what may not --------------------------------------

    @Test
    void aServerErrorIsAPermanentErrorTellingTheHumanToCheckTheProfile() {
        for (HttpStatus status : new HttpStatus[] {HttpStatus.INTERNAL_SERVER_ERROR, HttpStatus.BAD_GATEWAY,
                HttpStatus.SERVICE_UNAVAILABLE, HttpStatus.GATEWAY_TIMEOUT, HttpStatus.REQUEST_TIMEOUT}) {
            setUp();
            server.expect(requestTo(BASE + "/pins")).andRespond(withStatus(status)
                    .contentType(MediaType.APPLICATION_JSON).body("{\"code\":1,\"message\":\"Something broke\"}"));

            ActionResult result = publish(input());

            assertThat(result.success()).as(status.toString()).isFalse();
            assertThat(result.message()).as(status.toString())
                    .contains("Check the Pinterest profile before retrying").contains("duplicate");
            // Exactly one request: nothing here retried it.
            server.verify();
        }
    }

    @Test
    void aReadTimeoutIsAPermanentErrorBecauseThePinMayExist() {
        server.expect(requestTo(BASE + "/pins")).andRespond(withException(new SocketTimeoutException("Read timed out")));

        ActionResult result = publish(input());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("no answer").contains("Check the Pinterest profile before retrying");
        server.verify();
    }

    @Test
    void aDroppedConnectionMidResponseIsAPermanentErrorToo() {
        server.expect(requestTo(BASE + "/pins")).andRespond(withException(new java.io.IOException("Connection reset")));

        ActionResult result = publish(input());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("Check the Pinterest profile before retrying");
    }

    @Test
    void anAcceptedResponseWithNoPinIdIsTreatedAsAnUnknownOutcome() {
        server.expect(requestTo(BASE + "/pins")).andRespond(withSuccess("{}", MediaType.APPLICATION_JSON));

        ActionResult result = publish(input());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("no Pin id").contains("Check the Pinterest profile before retrying");
    }

    @Test
    void aRateLimitIsThrownSoItIsRetriedBecauseNothingWasCreated() {
        server.expect(requestTo(BASE + "/pins")).andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":8,\"message\":\"Rate limited\"}"));

        assertThatThrownBy(() -> publish(input()))
                .isInstanceOfSatisfying(PinterestApiException.class, e -> assertThat(e.status()).isEqualTo(429));
    }

    @Test
    void aFailureToConnectIsThrownSoItIsRetriedBecauseNothingWasSent() {
        for (java.io.IOException cause : new java.io.IOException[] {new ConnectException("Connection refused"),
                new UnknownHostException("api.pinterest.com"), new SocketTimeoutException("Connect timed out")}) {
            setUp();
            server.expect(requestTo(BASE + "/pins")).andRespond(withException(cause));

            assertThatThrownBy(() -> publish(input())).as(cause.toString())
                    .isInstanceOf(ResourceAccessException.class);
        }
    }

    @Test
    void certainlyNotSentIsDecidedByTheCauseNotTheWording() {
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("x", new ConnectException("refused")))).isTrue();
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("x",
                new SocketTimeoutException("Connect timed out")))).isTrue();
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("x",
                new SocketTimeoutException("Read timed out")))).isFalse();
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("x", new java.io.IOException("reset")))).isFalse();
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("x"))).isFalse();
    }

    @Test
    void aClientErrorIsAPermanentErrorWithPinterestsOwnWordsAndNoProfileWarning() {
        server.expect(requestTo(BASE + "/pins")).andRespond(withStatus(HttpStatus.BAD_REQUEST)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":1,\"message\":\"Board not found\"}"));

        ActionResult result = publish(input());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("400").contains("Board not found")
                .doesNotContain("Check the Pinterest profile");
    }

    @Test
    void anExpiredTokenAndAForbiddenWriteTellTheHumanToReconnect() {
        server.expect(requestTo(BASE + "/pins")).andRespond(withStatus(HttpStatus.UNAUTHORIZED)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":2,\"message\":\"Authentication failed.\"}"));
        assertThat(publish(input()).message()).contains("reconnect").contains("Authentication failed");

        setUp();
        server.expect(requestTo(BASE + "/pins")).andRespond(withStatus(HttpStatus.FORBIDDEN)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":403,\"message\":\"Not authorized\"}"));
        assertThat(publish(input()).message()).contains("reconnect").contains("Not authorized");
    }

    @Test
    void aMissingTokenIsAPermanentError() {
        ConnectionContext tokenless = new ConnectionContext("p", "pinterest", "c", null, null, null, Map.of(), null);

        assertThat(connector.invoke("publish_pin", input(), tokenless).success()).isFalse();
    }

    @Test
    void theDuplicateSafetyRuleIsDocumentedWhereAnAgentReadsIt() {
        // The tool-spec description is what a workflow author and an agent see; it must carry the rule.
        String description = connector.getToolSpec().actions().stream()
                .filter(a -> a.id().equals("publish_pin")).findFirst().orElseThrow().description();

        assertThat(description).contains("NO idempotency key").contains("check the Pinterest profile before retrying")
                .contains("429");
        assertThat(connector.getInvocationTimeout()).isPresent();
    }

    // ---- get_pin -----------------------------------------------------------------------------------

    @Test
    void getPinReadsOnePinAndItsPermalink() {
        server.expect(requestTo(BASE + "/pins/813744226420795884")).andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", "Bearer " + TOKEN))
                .andRespond(withSuccess(PIN_RESPONSE, MediaType.APPLICATION_JSON));

        ActionResult result = connector.invoke("get_pin", Map.of("pin_id", "813744226420795884"), ctx());

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("pin_id", "813744226420795884").containsEntry("board_id", "b1")
                .containsEntry("title", "Dinner").containsEntry("link", "https://rexipe.io/x")
                .containsEntry("created_at", "2026-12-14T10:00:00")
                .containsEntry("permalink", "https://www.pinterest.com/pin/813744226420795884/");
        server.verify();
    }

    @Test
    void getPinNeedsAnIdAndReportsAMissingPinAsPermanent() {
        assertThat(connector.invoke("get_pin", Map.of(), ctx()).success()).isFalse();

        server.expect(requestTo(BASE + "/pins/1")).andRespond(withStatus(HttpStatus.NOT_FOUND)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":404,\"message\":\"Pin not found\"}"));
        ActionResult missing = connector.invoke("get_pin", Map.of("pin_id", "1"), ctx());
        assertThat(missing.success()).isFalse();
        assertThat(missing.message()).contains("404").contains("Pin not found");
    }

    @Test
    void getPinIsAReadSoAServerErrorIsThrownAndRetried() {
        server.expect(requestTo(BASE + "/pins/1")).andRespond(withStatus(HttpStatus.INTERNAL_SERVER_ERROR));

        assertThatThrownBy(() -> connector.invoke("get_pin", Map.of("pin_id", "1"), ctx()))
                .isInstanceOf(PinterestApiException.class);
    }
}
