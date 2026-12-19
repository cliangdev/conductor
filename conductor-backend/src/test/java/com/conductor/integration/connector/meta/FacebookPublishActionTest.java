package com.conductor.integration.connector.meta;

import com.conductor.integration.media.PublishMediaResolver;
import com.conductor.entity.ActionInvocation;
import com.conductor.entity.ActionInvocationStatus;
import com.conductor.entity.Connection;
import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorRegistry;
import com.conductor.integration.media.PublishMedia;
import com.conductor.repository.ActionInvocationRepository;
import com.conductor.service.ActionInvocationService;
import com.conductor.service.ConnectionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.ResponseEntity;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.lang.reflect.Field;
import java.net.ConnectException;
import java.net.URI;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * T5.2 — the Facebook Page publish/delete/read actions, driven end to end through
 * {@link MetaConnector#invoke} against a stubbed {@code RestTemplate}, so the assertions are about the
 * actual Graph request Meta would receive rather than about an intermediate seam.
 */
class FacebookPublishActionTest {

    private static final ConnectionContext CTX = new ConnectionContext("proj", "meta", "conn", "page-token",
            null, null, Map.of("pageId", "page-1", "pageName", "Acme Marketing",
            "instagramBusinessAccountId", "ig-1"), null);

    private final RestTemplate restTemplate = mock(RestTemplate.class);
    private final List<Call> calls = new ArrayList<>();
    private final List<Route> routes = new ArrayList<>();
    private final RecordingMediaResolver mediaResolver = new RecordingMediaResolver();

    /** The target row's resume_checkpoint, by target id — what the story sequence persists between attempts. */
    private final Map<String, String> checkpoints = new java.util.HashMap<>();

    private MetaConnector connector;

    @BeforeEach
    void setUp() {
        connector = new MetaConnector(new MetaGraphClient(restTemplate), mediaResolver,
                new StorySequencePublisher.Store() {
                    @Override
                    public java.util.Optional<String> read(String targetId) {
                        return java.util.Optional.ofNullable(checkpoints.get(targetId));
                    }

                    @Override
                    public void save(String targetId, String json) {
                        checkpoints.put(targetId, json);
                    }
                });
        lenient().when(restTemplate.exchange(any(URI.class), any(HttpMethod.class), any(HttpEntity.class),
                        any(Class.class)))
                .thenAnswer(invocation -> {
                    Call call = new Call(invocation.getArgument(1), invocation.getArgument(0),
                            invocation.getArgument(2));
                    calls.add(call);
                    Object body = routes.stream()
                            .filter(route -> route.matches(call))
                            .findFirst()
                            .orElseThrow(() -> new AssertionError("Unstubbed Graph call: " + call))
                            .body().apply(call);
                    // The JSON-tree reads ask for text and parse it themselves (the converters on this
                    // classpath are Jackson 3); a route stubbed with a JsonNode answers as its JSON.
                    if (String.class.equals(invocation.getArgument(3)) && body instanceof JsonNode node) {
                        body = node.toString();
                    }
                    return ResponseEntity.ok(body);
                });
    }

    // --- [auto] Meta accepts the post with scheduled_publish_time, and id + permalink are captured ---

    @Test
    void imagePostWithFutureFireTime_sendsScheduledPublishTimeAndPublishedFalse_andReturnsThePostId() {
        Instant fireTime = Instant.now().plus(3, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("777", "page-1_777"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_777", false,
                "https://www.facebook.com/page-1/posts/777", fireTime.getEpochSecond()));

        ActionResult result = connector.invoke("publish_facebook_post", handoffInput(fireTime), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "page-1_777");
        assertThat(result.output()).containsEntry("permalink", "https://www.facebook.com/page-1/posts/777");
        assertThat(result.output()).containsEntry("scheduled", true);

        Call photos = call(HttpMethod.POST, "/page-1/photos");
        assertThat(photos.param("scheduled_publish_time")).isEqualTo(String.valueOf(fireTime.getEpochSecond()));
        assertThat(photos.param("published")).isEqualTo("false");
        assertThat(photos.param("caption")).isEqualTo("Launch day");
        assertThat(photos.bearerToken()).isEqualTo("page-token");
    }

    @Test
    void immediatePost_omitsTheScheduleAndPublishesNow() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("778", "page-1_778"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_778", true,
                "https://www.facebook.com/page-1/posts/778", null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "Now", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("scheduled", false);
        Call photos = call(HttpMethod.POST, "/page-1/photos");
        assertThat(photos.param("published")).isEqualTo("true");
        assertThat(photos.form()).doesNotContainKey("scheduled_publish_time");
    }

    @Test
    void fireTimeAlreadyPast_publishesImmediatelyRatherThanSendingAScheduleMetaWouldRefuse() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("779", "page-1_779"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_779", true, "https://fb/779", null));

        ActionResult result = connector.invoke("publish_facebook_post",
                handoffInput(Instant.now().minus(5, ChronoUnit.MINUTES)), CTX);

        assertThat(result.success()).isTrue();
        assertThat(call(HttpMethod.POST, "/page-1/photos").param("published")).isEqualTo("true");
    }

    @Test
    void postWithNoMedia_fallsBackToTheFeedEdgeWithMessageAndLink() {
        mediaResolver.media = List.of();
        onPost("/page-1/feed", new MetaGraphClient.PublishResponse("page-1_780", null));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_780", false, "https://fb/780", null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "Read this", "link", "https://acme.example/blog", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isTrue();
        Call feed = call(HttpMethod.POST, "/page-1/feed");
        assertThat(feed.param("message")).isEqualTo("Read this");
        assertThat(feed.param("link")).isEqualTo("https://acme.example/blog");
    }

    @Test
    void permalinkReadBackFailure_stillReportsSuccess_becauseThePostAlreadyExists() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("781", "page-1_781"));
        onGetThrow("is_published", new ResourceAccessException("I/O error", new ConnectException("refused")));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "page-1_781");
        // Derived from the {page}_{post} id pair rather than lost.
        assertThat(result.output()).containsEntry("permalink", "https://www.facebook.com/page-1/posts/781");
    }

    // --- [auto] The media URL is minted during the invocation, not supplied by the caller ---

    @Test
    void mediaUrlSentToMeta_isMintedInsideTheInvocation_notCarriedInByTheCaller() {
        Map<String, Object> input = handoffInput(Instant.now().plus(2, ChronoUnit.DAYS));
        assertThat(input).doesNotContainKeys("image_url", "video_url");
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));

        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("782", "page-1_782"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_782", false, "https://fb/782", null));

        connector.invoke("publish_facebook_post", input, CTX);

        // The stub mints a fresh URL per resolve() call, so this exact value can only have been created
        // during this invocation.
        assertThat(mediaResolver.resolveCalls).isEqualTo(1);
        assertThat(mediaResolver.workItemIds).containsExactly("wi-1");
        assertThat(call(HttpMethod.POST, "/page-1/photos").param("url"))
                .isEqualTo("https://signed.example/minted-1-https://signed.example/hero.jpg?exp=1");
    }

    // --- [auto] A single video, feed or reel format, always goes out through the Page Reels API ---

    @Test
    void singleVideoAsset_publishesThroughTheReelsApi_withTheScheduleOnFinish() {
        Instant fireTime = Instant.now().plus(2, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
        mediaResolver.media = List.of(new PublishMedia("https://signed.example/clip.mp4",
                "assets/proj/wi-1/clip.mp4", "video/mp4", 6L));
        onPost("/page-1/video_reels", call -> "start".equals(call.param("upload_phase"))
                ? reelStart("vid-9", "https://rupload.facebook.com/video-upload/v21.0/vid-9")
                : new MetaGraphClient.SuccessResponse(true));
        onPost("https://rupload.facebook.com/video-upload/v21.0/vid-9", call -> "ok");
        onGet("id,status,permalink_url", videoStatusNode("vid-9", "ready", "https://fb/reels/vid-9"));

        ActionResult result = connector.invoke("publish_facebook_post", handoffInput(fireTime), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "vid-9");
        assertThat(result.output()).containsEntry("permalink", "https://fb/reels/vid-9");
        assertThat(result.output()).containsEntry("scheduled", true);

        List<Call> reelCalls = calls.stream().filter(c -> c.uri().getPath().endsWith("/video_reels")).toList();
        assertThat(reelCalls).hasSize(2);
        assertThat(reelCalls.get(0).param("upload_phase")).isEqualTo("start");
        Call finish = reelCalls.get(1);
        assertThat(finish.param("upload_phase")).isEqualTo("finish");
        assertThat(finish.param("video_id")).isEqualTo("vid-9");
        assertThat(finish.param("video_state")).isEqualTo("SCHEDULED");
        assertThat(finish.param("scheduled_publish_time")).isEqualTo(String.valueOf(fireTime.getEpochSecond()));
        assertThat(finish.param("description")).isEqualTo("Launch day");

        Call upload = calls.stream().filter(c -> c.uri().toString().contains("rupload.facebook.com"))
                .findFirst().orElseThrow();
        assertThat(upload.header("file_url")).isEqualTo("https://signed.example/clip.mp4");
    }

    @Test
    void reelWithNoScheduledTime_finishesAsPublishedImmediately() {
        mediaResolver.media = List.of(new PublishMedia("https://signed.example/clip.mp4",
                "assets/proj/wi-1/clip.mp4", "video/mp4", 6L));
        onPost("/page-1/video_reels", call -> "start".equals(call.param("upload_phase"))
                ? reelStart("vid-10", "https://rupload.facebook.com/video-upload/v21.0/vid-10")
                : new MetaGraphClient.SuccessResponse(true));
        onPost("https://rupload.facebook.com/video-upload/v21.0/vid-10", call -> "ok");
        onGet("id,status,permalink_url", videoStatusNode("vid-10", "processing", null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "reel", "message", "Clip", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("scheduled", false);
        Call finish = calls.stream()
                .filter(c -> c.uri().getPath().endsWith("/video_reels") && "finish".equals(c.param("upload_phase")))
                .findFirst().orElseThrow();
        assertThat(finish.param("video_state")).isEqualTo("PUBLISHED");
        assertThat(finish.form()).doesNotContainKey("scheduled_publish_time");
        // The permalink read reported "processing", not "ready" — no permalink yet.
        assertThat(result.output()).doesNotContainKey("permalink");
    }

    @Test
    void reelFormatWithoutAVideo_returnsPermanentErrorNamingTheRequirement() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg"));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "reel", "message", "Clip", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("Reel").contains("video");
        assertThat(calls).isEmpty();
    }

    @Test
    void callerSuppliedVideoUrl_isFetchedByMetaThroughTheReelsApi_ratherThanChunkedFromBytesThatDoNotExistHere() {
        onPost("/page-1/video_reels", call -> "start".equals(call.param("upload_phase"))
                ? reelStart("vid-12", "https://rupload.facebook.com/video-upload/v21.0/vid-12")
                : new MetaGraphClient.SuccessResponse(true));
        onPost("https://rupload.facebook.com/video-upload/v21.0/vid-12", call -> "ok");
        onGet("id,status,permalink_url", videoStatusNode("vid-12", "ready", "https://fb/vid-12"));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "Clip", "video_url", "https://cdn.example/clip.mp4"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "vid-12");
        Call upload = calls.stream().filter(c -> c.uri().toString().contains("rupload.facebook.com"))
                .findFirst().orElseThrow();
        assertThat(upload.header("file_url")).isEqualTo("https://cdn.example/clip.mp4");
        // A hosted URL is the caller's own; no asset lookup is needed for it.
        assertThat(mediaResolver.resolveCalls).isZero();
    }

    // --- [auto] get_facebook_post reads a Reel's liveness from status.video_status, not is_published ---

    @Test
    void getFacebookPost_reelId_readsLivenessFromVideoStatus() {
        onGet("id,status,permalink_url", videoStatusNode("vid-9", "ready", "https://fb/reels/vid-9"));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "vid-9"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", true);
        assertThat(result.output()).containsEntry("permalink", "https://fb/reels/vid-9");
    }

    /**
     * A scheduled single-photo post's id is a bare number too. Graph refuses the video read on it with
     * "nonexisting field (status)"; the post is then read as the Page post it is, instead of failing
     * every check against a post that is live.
     */
    @Test
    void getFacebookPost_bareIdThatIsNeitherVideoNorPhoto_fallsBackToThePageRead() {
        onGetThrow("id,status,permalink_url", HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request",
                new HttpHeaders(),
                "{\"error\":{\"message\":\"(#100) Tried accessing nonexisting field (status)\",\"code\":100}}".getBytes(),
                null));
        onGetThrow("page_story_id", HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request",
                new HttpHeaders(),
                "{\"error\":{\"message\":\"(#100) Tried accessing nonexisting field (page_story_id)\",\"code\":100}}".getBytes(),
                null));
        onGet("is_published", new MetaGraphClient.PostResponse("122136896193347721", true,
                "https://www.facebook.com/page-1/posts/122136896193347721", null));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "122136896193347721"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", true);
        assertThat(result.output()).containsEntry("permalink", "https://www.facebook.com/page-1/posts/122136896193347721");
    }

    private static final HttpClientErrorException NOT_A_VIDEO = HttpClientErrorException.create(HttpStatus.BAD_REQUEST,
            "Bad Request", new HttpHeaders(),
            "{\"error\":{\"message\":\"(#100) Tried accessing nonexisting field (status)\",\"code\":100}}".getBytes(),
            null);

    @Test
    void getFacebookPost_scheduledPhotoThatHasGoneLive_isLive_underItsPagePostId() {
        onGetThrow("id,status,permalink_url", NOT_A_VIDEO);
        onGet("page_story_id", new MetaGraphClient.PhotoResponse("1234567890", "page-1_987654321",
                "https://www.facebook.com/photo.php?fbid=1234567890"));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "1234567890"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", true);
        assertThat(result.output()).containsEntry("post_id", "page-1_987654321");
        assertThat(result.output()).containsEntry("permalink", "https://www.facebook.com/page-1_987654321");
    }

    @Test
    void getFacebookPost_scheduledPhotoNotYetOut_isNotLive() {
        onGetThrow("id,status,permalink_url", NOT_A_VIDEO);
        onGet("page_story_id", new MetaGraphClient.PhotoResponse("1234567890", null, null));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "1234567890"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", false);
    }

    @Test
    void getFacebookPost_reelIdStillProcessing_reportsNotYetLive() {
        onGet("id,status,permalink_url", videoStatusNode("vid-9", "processing", null));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "vid-9"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", false);
    }

    // --- [auto] A Facebook Story publishes immediately, ignores its caption, and takes 1 to 7 items, each its own story ---

    @Test
    void storyWithPhoto_uploadsUnpublishedThenPublishesThePhotoStory() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("photo-1", null));
        onPost("/page-1/photo_stories", new MetaGraphClient.PublishResponse("story-1", null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "story", "message", "Ignored", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "story-1");
        assertThat(result.output()).containsEntry("is_story", true);
        Call photo = call(HttpMethod.POST, "/page-1/photos");
        assertThat(photo.param("published")).isEqualTo("false");
        Call story = call(HttpMethod.POST, "/page-1/photo_stories");
        assertThat(story.param("photo_id")).isEqualTo("photo-1");
        // Instagram's Facebook counterpart ignores a Story's caption; it is never sent.
        assertThat(story.form()).doesNotContainKey("message").doesNotContainKey("caption");
    }

    @Test
    void storyWithVideo_goesThroughTheVideoStoriesResumableUpload() {
        mediaResolver.media = List.of(new PublishMedia("https://signed.example/clip.mp4",
                "assets/proj/wi-1/clip.mp4", "video/mp4", 6L));
        onPost("/page-1/video_stories", call -> "start".equals(call.param("upload_phase"))
                ? reelStart("vid-20", "https://rupload.facebook.com/video-upload/v21.0/vid-20")
                : new MetaGraphClient.PublishResponse("story-20", null));
        onPost("https://rupload.facebook.com/video-upload/v21.0/vid-20", call -> "ok");

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "story", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "story-20");
        assertThat(result.output()).containsEntry("is_story", true);
        Call upload = calls.stream().filter(c -> c.uri().toString().contains("rupload.facebook.com"))
                .findFirst().orElseThrow();
        assertThat(upload.header("file_url")).isEqualTo("https://signed.example/clip.mp4");
    }

    @Test
    void storyIgnoresScheduledPublishTime_andPublishesImmediately() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("photo-2", null));
        onPost("/page-1/photo_stories", new MetaGraphClient.PublishResponse("story-2", null));

        Map<String, Object> input = withFormat("story", handoffInput(Instant.now().plus(3, ChronoUnit.DAYS)));
        ActionResult result = connector.invoke("publish_facebook_post", input, CTX);

        assertThat(result.success()).isTrue();
        Call story = call(HttpMethod.POST, "/page-1/photo_stories");
        assertThat(story.form()).doesNotContainKey("scheduled_publish_time");
    }

    @Test
    void storySequence_publishesEachItemAsItsOwnStory_inOrder() {
        mediaResolver.media = List.of(imageN(1), imageN(2), imageN(3));
        AtomicInteger photos = new AtomicInteger();
        AtomicInteger stories = new AtomicInteger();
        onPost("/page-1/photos", call -> new MetaGraphClient.PublishResponse("photo-" + photos.incrementAndGet(), null));
        onPost("/page-1/photo_stories", call -> new MetaGraphClient.PublishResponse("story-" + stories.incrementAndGet(), null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "story", "work_item_id", "wi-1", "target_id", "t-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "story-1")
                .containsEntry("story_ids", List.of("story-1", "story-2", "story-3"))
                .containsEntry("story_count", 3);
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/photo_stories"))
                .map(c -> c.param("photo_id")).toList()).containsExactly("photo-1", "photo-2", "photo-3");
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/page-1/photos"))
                .map(c -> c.param("url")).toList())
                .satisfiesExactly(u -> assertThat(u).contains("s1.jpg"), u -> assertThat(u).contains("s2.jpg"),
                        u -> assertThat(u).contains("s3.jpg"));
    }

    @Test
    void storySequence_failureOnItemTwo_recordsItemOne_andResumesWithoutRepublishingIt() {
        mediaResolver.media = List.of(imageN(1), imageN(2), imageN(3));
        AtomicInteger photos = new AtomicInteger();
        AtomicInteger stories = new AtomicInteger();
        boolean[] rejectSecond = {true};
        onPost("/page-1/photos", call -> new MetaGraphClient.PublishResponse("photo-" + photos.incrementAndGet(), null));
        onPost("/page-1/photo_stories", call -> {
            if (stories.get() == 1 && rejectSecond[0]) {
                throw HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request", new HttpHeaders(),
                        "{\"error\":{\"message\":\"Photo is too small\"}}".getBytes(), null);
            }
            return new MetaGraphClient.PublishResponse("story-" + stories.incrementAndGet(), null);
        });
        Map<String, Object> input = Map.of("format", "story", "work_item_id", "wi-1", "target_id", "t-1");

        ActionResult first = connector.invoke("publish_facebook_post", input, CTX);

        assertThat(first.success()).isFalse();
        assertThat(first.message()).startsWith(
                "Published 1 of 3 stories to Facebook (Acme Marketing); retrying resumes at story 2.");
        assertThat(checkpoints.get("t-1")).contains("story-1").doesNotContain("story-2");

        rejectSecond[0] = false;
        calls.clear();
        ActionResult retry = connector.invoke("publish_facebook_post", input, CTX);

        assertThat(retry.success()).isTrue();
        assertThat(retry.output()).containsEntry("post_id", "story-1")
                .containsEntry("story_ids", List.of("story-1", "story-2", "story-3"));
        // Story 1 is not uploaded or published again: only items 2 and 3.
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/page-1/photos"))
                .map(c -> c.param("url")).toList())
                .satisfiesExactly(u -> assertThat(u).contains("s2.jpg"), u -> assertThat(u).contains("s3.jpg"));
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/photo_stories")).count()).isEqualTo(2);
    }

    @Test
    void storySequence_transientFailureAfterItemOne_staysTransient_andCarriesTheProgress() {
        mediaResolver.media = List.of(imageN(1), imageN(2));
        AtomicInteger stories = new AtomicInteger();
        onPost("/page-1/photos", call -> new MetaGraphClient.PublishResponse("photo", null));
        onPost("/page-1/photo_stories", call -> {
            if (stories.get() == 1) {
                throw new org.springframework.web.client.HttpServerErrorException(HttpStatus.BAD_GATEWAY);
            }
            return new MetaGraphClient.PublishResponse("story-" + stories.incrementAndGet(), null);
        });

        assertThatThrownBy(() -> connector.invoke("publish_facebook_post",
                Map.of("format", "story", "work_item_id", "wi-1", "target_id", "t-1"), CTX))
                .hasMessageContaining("Published 1 of 2 stories to Facebook");
        assertThat(checkpoints.get("t-1")).contains("story-1");
    }

    @Test
    void storySequence_cancelledWhileAStoryIsInFlight_recordsThatStory_andPublishesNoMore() {
        // The invocation deadline cancels the thread with an interrupt, but nothing on Facebook's story path
        // blocks interruptibly: without its own check the sequence would run on and race the retry that the
        // timed-out (FAILED) target now allows.
        mediaResolver.media = List.of(imageN(1), imageN(2), imageN(3));
        AtomicInteger stories = new AtomicInteger();
        onPost("/page-1/photos", call -> new MetaGraphClient.PublishResponse("photo", null));
        onPost("/page-1/photo_stories", call -> {
            Thread.currentThread().interrupt(); // the cancel lands while story 1's call is in flight
            return new MetaGraphClient.PublishResponse("story-" + stories.incrementAndGet(), null);
        });

        try {
            assertThatThrownBy(() -> connector.invoke("publish_facebook_post",
                    Map.of("format", "story", "work_item_id", "wi-1", "target_id", "t-1"), CTX))
                    .hasMessageContaining("Interrupted");
            assertThat(Thread.currentThread().isInterrupted()).isTrue();
        } finally {
            Thread.interrupted();
        }
        assertThat(stories.get()).isEqualTo(1);
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/page-1/photos")).count()).isEqualTo(1);
        // The story that went live is recorded, so the retry starts at story 2.
        assertThat(checkpoints.get("t-1")).contains("story-1");
    }

    @Test
    void storySequence_filesChangedAfterAPartialFailure_keepsTheUnchangedLivePrefix() {
        // Story 1 (s1) is live; the author then swapped the file at position 2. Re-posting s1 would put a
        // duplicate up next to the live one, so only the changed tail is published.
        mediaResolver.media = List.of(imageN(1), imageN(2), imageN(3));
        checkpoints.put("t-1", "{\"kind\":\"story_sequence\",\"media\":[\"assets/proj/wi-1/s1.jpg\","
                + "\"assets/proj/wi-1/old2.jpg\",\"assets/proj/wi-1/s3.jpg\"],"
                + "\"stories\":[{\"id\":\"story-1\"},{\"id\":\"story-old2\"}]}");
        AtomicInteger stories = new AtomicInteger(1);
        onPost("/page-1/photos", call -> new MetaGraphClient.PublishResponse("photo", null));
        onPost("/page-1/photo_stories", call ->
                new MetaGraphClient.PublishResponse("story-" + stories.incrementAndGet(), null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "story", "work_item_id", "wi-1", "target_id", "t-1"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("story_ids", List.of("story-1", "story-2", "story-3"));
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/page-1/photos"))
                .map(c -> c.param("url")).toList())
                .satisfiesExactly(u -> assertThat(u).contains("s2.jpg"), u -> assertThat(u).contains("s3.jpg"));
    }

    @Test
    void storySequence_moreThanSevenItems_isAPermanentErrorNamingTheLimit() {
        mediaResolver.media = List.of(imageN(1), imageN(2), imageN(3), imageN(4), imageN(5), imageN(6),
                imageN(7), imageN(8));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("format", "story", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("story sequence").contains("1 to 7");
        assertThat(calls).isEmpty();
    }

    // --- [auto] delete_facebook_post also takes down a reel or a story by the same generic id delete ---

    @Test
    void deleteFacebookPost_reelOrStoryId_usesTheSameGenericDelete() {
        routes.add(new Route(HttpMethod.DELETE, "/vid-9", call -> new MetaGraphClient.SuccessResponse(true)));

        ActionResult result = connector.invoke("delete_facebook_post", Map.of("post_id", "vid-9"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "vid-9").containsEntry("deleted", true);
    }

    @Test
    void offsetBearingFireTime_isAcceptedAndNormalisedToTheSameInstant() {
        Instant fireTime = Instant.now().plus(4, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("783", "page-1_783"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_783", false, "https://fb/783", null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "work_item_id", "wi-1",
                        "scheduled_publish_time", fireTime.atOffset(java.time.ZoneOffset.ofHours(2)).toString()),
                CTX);

        assertThat(result.success()).isTrue();
        assertThat(call(HttpMethod.POST, "/page-1/photos").param("scheduled_publish_time"))
                .isEqualTo(String.valueOf(fireTime.getEpochSecond()));
    }

    // --- [auto] Transient errors throw; permanent errors return ActionResult.error ---

    @Test
    void metaReturns500_throws_soTheInvocationIsRetried() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPostThrow("/page-1/photos", HttpServerErrorException.create(HttpStatus.INTERNAL_SERVER_ERROR,
                "Server Error", new HttpHeaders(), new byte[0], null));

        assertThatThrownBy(() -> connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "work_item_id", "wi-1"), CTX))
                .isInstanceOf(HttpServerErrorException.class);
    }

    @Test
    void metaReturns400_returnsPermanentError_soTheInvocationDeadLetters() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPostThrow("/page-1/photos", HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request",
                new HttpHeaders(), "{\"error\":{\"message\":\"Invalid scheduled_publish_time\"}}".getBytes(), null));

        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("400").contains("Invalid scheduled_publish_time");
    }

    @Test
    void metaReturns429_throws_becauseRateLimitingIsTransientNotAPermanentRejection() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPostThrow("/page-1/photos", HttpClientErrorException.create(HttpStatus.TOO_MANY_REQUESTS,
                "Too Many Requests", new HttpHeaders(), new byte[0], null));

        assertThatThrownBy(() -> connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "work_item_id", "wi-1"), CTX))
                .isInstanceOf(HttpClientErrorException.class);
    }

    @Test
    void networkFailure_throws_soTheInvocationIsRetried() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPostThrow("/page-1/photos", new ResourceAccessException("I/O error", new ConnectException("refused")));

        assertThatThrownBy(() -> connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "work_item_id", "wi-1"), CTX))
                .isInstanceOf(ResourceAccessException.class);
    }

    @Test
    void connectionWithoutAPage_returnsPermanentErrorWithoutCallingMeta() {
        ConnectionContext noPage = new ConnectionContext("proj", "meta", "conn", "page-token", null, null,
                Map.of(), null);

        ActionResult result = connector.invoke("publish_facebook_post", Map.of("message", "hi"), noPage);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("Facebook Page");
        assertThat(calls).isEmpty();
    }

    @Test
    void postWithNeitherCopyNorMedia_returnsPermanentErrorWithoutCallingMeta() {
        mediaResolver.media = List.of();

        ActionResult result = connector.invoke("publish_facebook_post", Map.of("work_item_id", "wi-1"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("message");
        assertThat(calls).isEmpty();
    }

    @Test
    void unparsableScheduledPublishTime_returnsPermanentErrorWithoutCallingMeta() {
        ActionResult result = connector.invoke("publish_facebook_post",
                Map.of("message", "hi", "scheduled_publish_time", "next tuesday"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("ISO-8601");
        assertThat(calls).isEmpty();
    }

    // --- [auto] delete_facebook_post takes a scheduled post back down by its platform id ---

    @Test
    void deleteFacebookPost_deletesTheScheduledPostByItsPlatformId() {
        routes.add(new Route(HttpMethod.DELETE, "/page-1_777", call -> new MetaGraphClient.SuccessResponse(true)));

        ActionResult result = connector.invoke("delete_facebook_post", Map.of("post_id", "page-1_777"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "page-1_777").containsEntry("deleted", true);
        Call delete = call(HttpMethod.DELETE, "/page-1_777");
        assertThat(delete.bearerToken()).isEqualTo("page-token");
    }

    @Test
    void deleteFacebookPost_alreadyGone_succeeds_becauseTheGoalIsThatItNeverGoesLive() {
        onDeleteThrow("/page-1_777", HttpClientErrorException.create(HttpStatus.NOT_FOUND, "Not Found",
                new HttpHeaders(), new byte[0], null));

        ActionResult result = connector.invoke("delete_facebook_post", Map.of("post_id", "page-1_777"), CTX);

        assertThat(result.success()).isTrue();
    }

    @Test
    void deleteFacebookPost_deletedOnFacebookItself_succeeds_becauseGraphSaysSoWithA400() {
        // Graph does not answer 404 for a post a person deleted in Facebook; it answers 400 with error
        // code 100 / subcode 33. Refusing here stranded a Work Item behind a post that was already gone.
        String body = "{\"error\":{\"message\":\"Unsupported delete request. Object with ID '777' does not exist,"
                + " cannot be loaded due to missing permissions, or does not support this operation.\","
                + "\"type\":\"GraphMethodException\",\"code\":100,\"error_subcode\":33}}";
        onDeleteThrow("/page-1_777", HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request",
                new HttpHeaders(), body.getBytes(java.nio.charset.StandardCharsets.UTF_8), null));

        ActionResult result = connector.invoke("delete_facebook_post", Map.of("post_id", "page-1_777"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("deleted", true);
    }

    @Test
    void deleteFacebookPost_otherGraphRefusal_staysAnError() {
        String body = "{\"error\":{\"message\":\"(#200) Permissions error\",\"type\":\"OAuthException\",\"code\":200}}";
        onDeleteThrow("/page-1_777", HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request",
                new HttpHeaders(), body.getBytes(java.nio.charset.StandardCharsets.UTF_8), null));

        ActionResult result = connector.invoke("delete_facebook_post", Map.of("post_id", "page-1_777"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("Facebook refused to delete post page-1_777");
    }

    @Test
    void deleteFacebookPost_withoutAPostId_returnsPermanentError() {
        ActionResult result = connector.invoke("delete_facebook_post", Map.of(), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("post_id");
    }

    // --- [auto] get_facebook_post reports live vs not-yet-live for the confirmation poller ---

    @Test
    void getFacebookPost_reportsAScheduledPostAsNotYetLive() {
        Instant fireTime = Instant.now().plus(1, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_777", false, null,
                fireTime.getEpochSecond()));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "page-1_777"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", false);
        assertThat(result.output()).containsEntry("scheduled_publish_time", fireTime.toString());
    }

    @Test
    void getFacebookPost_reportsALivePostWithItsPermalink() {
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_777", true,
                "https://www.facebook.com/page-1/posts/777", null));

        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "page-1_777"), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("is_published", true);
        assertThat(result.output()).containsEntry("permalink", "https://www.facebook.com/page-1/posts/777");
    }

    @Test
    void getFacebookPost_deletedPost_returnsPermanentError() {
        onGetThrow("is_published", HttpClientErrorException.create(HttpStatus.BAD_REQUEST, "Bad Request",
                new HttpHeaders(), "{\"error\":{\"message\":\"Unsupported get request\"}}".getBytes(), null));

        // Underscore-bearing id: a Page-post id, not a Reel's — the Reel read is covered separately.
        ActionResult result = connector.invoke("get_facebook_post", Map.of("post_id", "page-1_gone"), CTX);

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("400");
    }

    // --- post_metrics: reactions, views and reach ---

    private static JsonNode json(String raw) {
        try {
            return new ObjectMapper().readTree(raw);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void metrics_feedPostAndReel_carryViewsAndReachInTheirRows() {
        onGet("page-1_900?fields=", json("{\"id\":\"page-1_900\",\"shares\":{\"count\":2},"
                + "\"reactions\":{\"summary\":{\"total_count\":5}},\"comments\":{\"summary\":{\"total_count\":1}}}"));
        onGet("page-1_900/insights", json("{\"data\":["
                + "{\"name\":\"post_media_view\",\"values\":[{\"value\":120}]},"
                + "{\"name\":\"post_total_media_view_unique\",\"values\":[{\"value\":90}]}]}"));
        onGet("4242?fields=", json("{\"id\":\"4242\",\"likes\":{\"summary\":{\"total_count\":1}},"
                + "\"comments\":{\"summary\":{\"total_count\":0}}}"));
        onGet("4242/video_insights", json("{\"data\":["
                + "{\"name\":\"fb_reels_total_plays\",\"values\":[{\"value\":77}]},"
                + "{\"name\":\"post_impressions_unique\",\"values\":[{\"value\":70}]},"
                + "{\"name\":\"post_video_view_time\",\"values\":[{\"value\":61500}]}]}"));

        ActionResult result = connector.invoke("get_facebook_post_metrics",
                Map.of("post_ids", List.of("page-1_900", "4242")), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.message()).isNull();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.output().get("metrics");
        assertThat(rows.get(0)).containsEntry("likes", 5L).containsEntry("comments", 1L)
                .containsEntry("shares", 2L).containsEntry("views", 120L).containsEntry("reach", 90L);
        assertThat(rows.get(1)).containsEntry("likes", 1L).containsEntry("views", 77L)
                .containsEntry("reach", 70L).containsEntry("watch_time_seconds", 61L)
                .doesNotContainKey("shares");
    }

    @Test
    void metrics_insightsForbidden_stillReturnsCountsWithAReconnectHint() {
        onGet("page-1_901?fields=", json("{\"id\":\"page-1_901\",\"shares\":{\"count\":0},"
                + "\"reactions\":{\"summary\":{\"total_count\":4}},\"comments\":{\"summary\":{\"total_count\":2}}}"));
        onGetThrow("page-1_901/insights", HttpClientErrorException.create(HttpStatus.FORBIDDEN, "Forbidden",
                new HttpHeaders(), "{\"error\":{\"message\":\"Missing permission\",\"code\":10}}".getBytes(), null));

        ActionResult result = connector.invoke("get_facebook_post_metrics",
                Map.of("post_ids", List.of("page-1_901")), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.message()).isEqualTo(
                "Reconnect Facebook to read views and reach (missing the read_insights permission)");
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> rows = (List<Map<String, Object>>) result.output().get("metrics");
        assertThat(rows).singleElement().satisfies(row -> {
            assertThat(row).containsEntry("likes", 4L).containsEntry("comments", 2L);
            assertThat(row).doesNotContainKeys("views", "reach");
        });
    }

    // --- [auto] The same idempotency key never creates two posts ---

    @Test
    void sameIdempotencyKey_neverCreatesTwoPosts() throws Exception {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg?exp=1"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("790", "page-1_790"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_790", false, "https://fb/790", null));

        ActionInvocationRepository repository = mock(ActionInvocationRepository.class);
        ConnectorRegistry registry = mock(ConnectorRegistry.class);
        ConnectionService connectionService = mock(ConnectionService.class);
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            ActionInvocationService invocations = new ActionInvocationService(repository, registry,
                    connectionService, new ObjectMapper(), executor, passthroughOAuth());
            // No Spring proxy in a unit test: point the REQUIRES_NEW self-reference at the instance. The
            // field is package-private to com.conductor.service, hence reflection from this package.
            Field self = ActionInvocationService.class.getDeclaredField("self");
            self.setAccessible(true);
            self.set(invocations, invocations);

            ActionInvocation[] row = new ActionInvocation[1];
            doAnswer(call -> {
                ActionInvocation saved = call.getArgument(0);
                if (saved.getId() == null) {
                    saved.setId("inv-1");
                }
                row[0] = saved;
                return saved;
            }).when(repository).save(any());
            when(repository.findById(anyString())).thenAnswer(call -> Optional.ofNullable(row[0]));
            when(repository.findByIdempotencyKey(anyString())).thenAnswer(call -> Optional.ofNullable(row[0]));
            when(registry.findAction("meta")).thenReturn(Optional.of(connector));
            when(connectionService.toContext(any())).thenReturn(CTX);

            Connection connection = new Connection();
            connection.setId("conn");
            connection.setProjectId("proj");
            connection.setConnectorId("meta");

            Map<String, Object> input = Map.of("message", "hi", "work_item_id", "wi-1");
            ActionResult first = invocations.invoke(connection, "publish_facebook_post", input, "target-1", List.of());

            // The second caller under the same key loses the insert race, exactly as a duplicate tick does.
            doAnswer(call -> {
                ActionInvocation saved = call.getArgument(0);
                if (saved.getId() == null && saved.getStatus() == ActionInvocationStatus.PENDING) {
                    throw new DataIntegrityViolationException("duplicate key value violates idempotency_key");
                }
                return saved;
            }).when(repository).save(any());
            ActionResult second = invocations.invoke(connection, "publish_facebook_post", input, "target-1", List.of());

            assertThat(first.success()).isTrue();
            assertThat(second.success()).isTrue();
            assertThat(second.output()).containsEntry("post_id", "page-1_790");
            assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/photos"))).hasSize(1);
        } finally {
            executor.shutdownNow();
        }
    }

    @AfterEach
    void assertNoTokenLeakedIntoAnyRequestUri() {
        assertThat(calls).allSatisfy(call ->
                assertThat(call.uri().toString()).doesNotContain("page-token"));
    }

    // ---- harness ---------------------------------------------------------------------------------

    // --- Multi-photo: several images become one feed post with the photos attached ---

    @Test
    void severalPhotos_uploadEachUnpublishedThenAttachThemToOneFeedPost() {
        Instant fireTime = Instant.now().plus(3, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
        mediaResolver.media = List.of(image("https://signed.example/a.jpg"),
                image("https://signed.example/b.jpg"), image("https://signed.example/c.jpg"));
        AtomicInteger photoId = new AtomicInteger();
        onPost("/page-1/photos", call -> {
            int id = photoId.incrementAndGet();
            return new MetaGraphClient.PublishResponse("photo-" + id, null);
        });
        onPost("/page-1/feed", new MetaGraphClient.PublishResponse("888", "page-1_888"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_888", false,
                "https://www.facebook.com/page-1/posts/888", fireTime.getEpochSecond()));

        ActionResult result = connector.invoke("publish_facebook_post", handoffInput(fireTime), CTX);

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("post_id", "page-1_888");

        List<Call> photoUploads = calls.stream()
                .filter(c -> c.method() == HttpMethod.POST && c.uri().getPath().endsWith("/page-1/photos"))
                .toList();
        assertThat(photoUploads).hasSize(3);
        // Unpublished and temporary: each photo is a component of the feed post, never a post of its own.
        assertThat(photoUploads).allSatisfy(call -> {
            assertThat(call.param("published")).isEqualTo("false");
            assertThat(call.param("temporary")).isEqualTo("true");
            assertThat(call.param("scheduled_publish_time")).isNull();
        });

        Call feed = call(HttpMethod.POST, "/page-1/feed");
        assertThat(feed.param("message")).isEqualTo("Launch day");
        assertThat(feed.param("attached_media[0]")).isEqualTo("{\"media_fbid\":\"photo-1\"}");
        assertThat(feed.param("attached_media[1]")).isEqualTo("{\"media_fbid\":\"photo-2\"}");
        assertThat(feed.param("attached_media[2]")).isEqualTo("{\"media_fbid\":\"photo-3\"}");
        // The schedule rides on the feed post, which is the one that actually goes live.
        assertThat(feed.param("scheduled_publish_time")).isEqualTo(String.valueOf(fireTime.getEpochSecond()));
    }

    @Test
    void sevenPhotos_attachToOneFeedPostInOrder() {
        Instant fireTime = Instant.now().plus(3, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
        List<PublishMedia> slides = new java.util.ArrayList<>();
        for (int i = 1; i <= 7; i++) {
            slides.add(image("https://signed.example/slide-" + i + ".jpg"));
        }
        mediaResolver.media = slides;
        AtomicInteger photoId = new AtomicInteger();
        onPost("/page-1/photos", call -> new MetaGraphClient.PublishResponse("photo-" + photoId.incrementAndGet(), null));
        onPost("/page-1/feed", new MetaGraphClient.PublishResponse("888", "page-1_888"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_888", false,
                "https://www.facebook.com/page-1/posts/888", fireTime.getEpochSecond()));

        ActionResult result = connector.invoke("publish_facebook_post", handoffInput(fireTime), CTX);

        assertThat(result.success()).isTrue();
        assertThat(calls.stream().filter(c -> c.method() == HttpMethod.POST && c.uri().getPath().endsWith("/page-1/photos")))
                .hasSize(7);
        Call feed = call(HttpMethod.POST, "/page-1/feed");
        for (int i = 0; i < 7; i++) {
            assertThat(feed.param("attached_media[" + i + "]")).isEqualTo("{\"media_fbid\":\"photo-" + (i + 1) + "\"}");
        }
        assertThat(feed.param("attached_media[7]")).isNull();
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/page-1/feed"))).hasSize(1);
    }

    @Test
    void aSinglePhotoStillGoesStraightToThePhotosEdge() {
        mediaResolver.media = List.of(image("https://signed.example/hero.jpg"));
        onPost("/page-1/photos", new MetaGraphClient.PublishResponse("777", "page-1_777"));
        onGet("is_published", new MetaGraphClient.PostResponse("page-1_777", true,
                "https://www.facebook.com/page-1/posts/777", null));

        ActionResult result = connector.invoke("publish_facebook_post", handoffInput(null), CTX);

        assertThat(result.success()).isTrue();
        // One photo is a photo post, not a one-item feed attachment — same post shape as before this change.
        assertThat(calls.stream().filter(c -> c.uri().getPath().endsWith("/page-1/feed"))).isEmpty();
    }

    private Map<String, Object> handoffInput(Instant fireTime) {
        // Exactly the payload NativeHandoffService builds: copy plus handles, and no media parameters.
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("message", "Launch day");
        if (fireTime != null) {
            input.put("scheduled_publish_time", fireTime.toString());
        }
        input.put("work_item_id", "wi-1");
        input.put("target_id", "target-1");
        return input;
    }

    private static PublishMedia imageN(int n) {
        return new PublishMedia("https://signed.example/s" + n + ".jpg", "assets/proj/wi-1/s" + n + ".jpg",
                "image/jpeg", 2048L);
    }

    private static PublishMedia image(String url) {
        return new PublishMedia(url, "assets/proj/wi-1/hero.jpg", "image/jpeg", 2048L);
    }

    private static Map<String, Object> withFormat(String format, Map<String, Object> input) {
        Map<String, Object> withFormat = new LinkedHashMap<>(input);
        withFormat.put("format", format);
        return withFormat;
    }

    /** The {@code upload_phase=start} answer a Reel or a video Story's resumable upload begins with. */
    private static MetaGraphClient.ReelStartResponse reelStart(String videoId, String uploadUrl) {
        return new MetaGraphClient.ReelStartResponse(videoId, uploadUrl);
    }

    /** A Reel's {@code id,status,permalink_url} read, shaped exactly as Graph answers it. */
    private static com.fasterxml.jackson.databind.JsonNode videoStatusNode(String id, String videoStatus,
                                                                           String permalink) {
        com.fasterxml.jackson.databind.node.ObjectNode node = new ObjectMapper().createObjectNode();
        node.put("id", id);
        node.putObject("status").put("video_status", videoStatus);
        if (permalink != null) {
            node.put("permalink_url", permalink);
        }
        return node;
    }

    private void onPost(String uriContains, Object body) {
        routes.add(new Route(HttpMethod.POST, uriContains, call -> body));
    }

    private void onPost(String uriContains, Function<Call, Object> body) {
        routes.add(new Route(HttpMethod.POST, uriContains, body));
    }

    private void onGet(String uriContains, Object body) {
        routes.add(new Route(HttpMethod.GET, uriContains, call -> body));
    }

    private void onPostThrow(String uriContains, RuntimeException failure) {
        routes.add(new Route(HttpMethod.POST, uriContains, call -> { throw failure; }));
    }

    private void onGetThrow(String uriContains, RuntimeException failure) {
        routes.add(new Route(HttpMethod.GET, uriContains, call -> { throw failure; }));
    }

    private void onDeleteThrow(String uriContains, RuntimeException failure) {
        routes.add(new Route(HttpMethod.DELETE, uriContains, call -> { throw failure; }));
    }

    private Call call(HttpMethod method, String uriContains) {
        return calls.stream()
                .filter(c -> c.method() == method && c.uri().toString().contains(uriContains))
                .findFirst()
                .orElseThrow(() -> new AssertionError("No " + method + " call containing " + uriContains
                        + " — saw " + calls));
    }

    private record Route(HttpMethod method, String uriContains, Function<Call, Object> body) {
        /**
         * A matcher starting with {@code /} is an exact path suffix, so {@code /ig-1/media} does not also
         * swallow {@code /ig-1/media_publish}; anything else is a substring of the whole URI, which is how
         * the read-back GETs are told apart by their {@code fields} query.
         */
        boolean matches(Call call) {
            return call.method() == method && (uriContains.startsWith("/")
                    ? call.uri().getPath().endsWith(uriContains)
                    : call.uri().toString().contains(uriContains));
        }
    }

    private record Call(HttpMethod method, URI uri, HttpEntity<?> entity) {

        @SuppressWarnings("unchecked")
        MultiValueMap<String, Object> form() {
            return entity.getBody() instanceof MultiValueMap<?, ?> map
                    ? (MultiValueMap<String, Object>) map
                    : new org.springframework.util.LinkedMultiValueMap<>();
        }

        String param(String key) {
            Object value = form().getFirst(key);
            return value == null ? null : value.toString();
        }

        String bearerToken() {
            String authorization = entity.getHeaders().getFirst(HttpHeaders.AUTHORIZATION);
            return authorization == null ? null : authorization.replace("Bearer ", "");
        }

        String header(String name) {
            return entity.getHeaders().getFirst(name);
        }

        @Override
        public String toString() {
            return method + " " + uri;
        }
    }

    /**
     * Stands in for the asset-backed resolver. Mints a distinct URL on every {@code resolve} call so a
     * test can prove the URL Meta received was created during that invocation rather than earlier.
     */
    private static final class RecordingMediaResolver implements PublishMediaResolver {

        private List<PublishMedia> media = List.of();
        private byte[] bytes = new byte[0];
        private int resolveCalls;
        private final List<String> workItemIds = new ArrayList<>();

        @Override
        public List<PublishMedia> resolve(String workItemId) {
            resolveCalls++;
            workItemIds.add(workItemId);
            if (media.isEmpty()) {
                return List.of();
            }
            return media.stream()
                    .map(item -> item.isVideo() ? item : new PublishMedia(
                            "https://signed.example/minted-" + resolveCalls + "-" + item.url(),
                            item.gcsPath(), item.contentType(), item.sizeBytes()))
                    .toList();
        }

        @Override
        public byte[] download(PublishMedia item) {
            return bytes;
        }
    }

    /** An {@link com.conductor.service.OAuthFlowService} that hands every context back untouched. */
    private static com.conductor.service.OAuthFlowService passthroughOAuth() {
        com.conductor.service.OAuthFlowService flow = org.mockito.Mockito.mock(com.conductor.service.OAuthFlowService.class);
        org.mockito.Mockito.lenient().when(flow.withFreshToken(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
                .thenAnswer(inv -> inv.getArgument(1));
        return flow;
    }
}
