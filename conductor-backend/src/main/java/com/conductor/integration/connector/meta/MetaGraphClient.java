package com.conductor.integration.connector.meta;

import java.util.ArrayList;
import com.fasterxml.jackson.databind.JsonNode;
import com.conductor.integration.ConnectorHttp;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.UriComponentsBuilder;

import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * Every Meta Graph API call the Meta connector makes, behind one seam so {@code MetaConnector} is
 * unit-testable against a stub. Anti-corruption layer: Graph vocabulary (edges, {@code
 * instagram_business_account}, the {@code fb_exchange_token} grant, {@code upload_phase}) stops here —
 * the connector above only ever sees the records declared on this class.
 *
 * <p><b>Failure shape is deliberate and load-bearing.</b> Nothing here catches an HTTP error: a 4xx
 * surfaces as {@code HttpClientErrorException} and a 5xx as {@code HttpServerErrorException}, and the
 * publishers above translate them into the {@link com.conductor.integration.ActionConnector} contract
 * (4xx → {@code ActionResult.error}, permanent; 5xx/IO → rethrow, transient). Classifying here would
 * flatten that distinction.
 *
 * <p>The Page/IG access token always travels in an {@code Authorization: Bearer} header, never as an
 * {@code access_token} query parameter. That keeps the credential out of the request URI, which
 * matters because {@code RestTemplate}'s {@code ResourceAccessException} embeds the full URI in its
 * message and that message is logged and persisted.
 *
 * <p>API reference: https://developers.facebook.com/docs/graph-api/reference/v21.0/
 * <br>Long-lived tokens: https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
 * <br>Page + IG linkage: https://developers.facebook.com/docs/instagram-platform/instagram-graph-api
 * <br>Resumable video upload: https://developers.facebook.com/docs/video-api/guides/publishing
 * <br>IG content publishing: https://developers.facebook.com/docs/instagram-platform/content-publishing
 */
public class MetaGraphClient {

    private static final Logger log = LoggerFactory.getLogger(MetaGraphClient.class);

    static final String GRAPH_BASE = "https://graph.facebook.com/v21.0";

    /**
     * The host every Reels/Stories resumable upload's {@code upload_url} resolves to. Checked the same
     * way {@link #GRAPH_HOST} is: these calls carry the Page token too, and {@code upload_url} is
     * server-supplied but is validated before use anyway, on the same belt-and-braces principle.
     */
    static final String UPLOAD_HOST = "rupload.facebook.com";

    /**
     * Instagram's published cap: 100 posts per rolling 24 hours, per account. Meta reports the account's
     * own {@code quota_total}; this is the documented value used when it reports none.
     */
    static final int DEFAULT_INSTAGRAM_QUOTA_TOTAL = 100;

    /**
     * A video upload can outrun the webhook-shaped default timeout, so the connector declares its own
     * invocation deadline; this is the per-request bound underneath it.
     */
    private static final com.fasterxml.jackson.databind.ObjectMapper JSON =
            new com.fasterxml.jackson.databind.ObjectMapper();
    private static final Duration UPLOAD_TIMEOUT = Duration.ofMinutes(5);

    private final RestTemplate restTemplate;
    private final RestTemplate uploadRestTemplate;

    public MetaGraphClient() {
        this(ConnectorHttp.restTemplate(), ConnectorHttp.restTemplate(UPLOAD_TIMEOUT));
    }

    public MetaGraphClient(RestTemplate restTemplate) {
        this(restTemplate, restTemplate);
    }

    public MetaGraphClient(RestTemplate restTemplate, RestTemplate uploadRestTemplate) {
        this.restTemplate = restTemplate;
        this.uploadRestTemplate = uploadRestTemplate;
    }

    /** A long-lived user access token, and how long Meta says it lasts (null when unbounded). */
    public record LongLivedToken(String accessToken, Long expiresInSeconds) {}

    /**
     * One Facebook Page the authorizing user administers. {@code accessToken} is the Page access
     * token — derived from the token used to read {@code /me/accounts}, so exchanging first is what
     * makes it long-lived. {@code instagramBusinessAccountId} is null for a Page with no linked
     * Instagram Business account.
     */
    public record PageAccount(String id, String name, String accessToken,
                              String instagramBusinessAccountId, String instagramUsername) {}

    /**
     * What a publish call created. The {@code /photos} edge answers with both the photo object's
     * {@code id} and, once it is live, the {@code post_id} of the Page post wrapping it;
     * {@link #postId()} is the id everything downstream (revocation, confirmation polling) uses.
     */
    public record PublishedPost(String id, String postId) {
        public String postId() {
            return postId != null && !postId.isBlank() ? postId : id;
        }
    }

    /**
     * A Page photo as Meta currently sees it. A scheduled single-photo post is known only by its photo id
     * until it fires, and a Photo node has no {@code is_published}; {@code page_story_id} is the signal
     * instead — Meta sets it only once the photo is published, and it is the Page post's own id.
     */
    public record PhotoStatus(String id, String pageStoryId, String link) {
        public boolean published() {
            return pageStoryId != null && !pageStoryId.isBlank();
        }
    }

    /** A Page post as Meta currently sees it — the answer to "has the scheduled post gone live yet?". */
    public record PagePost(String id, boolean published, String permalink, Instant scheduledPublishTime) {}

    /**
     * A Reel video as Meta currently sees it. Reels do not answer the Page-post read
     * ({@link #readPost}) — they have no {@code is_published} field — so this is read from
     * {@code status.video_status} instead ({@code "ready"} means live) via {@link #readVideoStatus}.
     */
    public record VideoStatus(String id, boolean published, String permalink) {}

    /**
     * The two things Meta's {@code upload_phase=start} answers with for a Reel or a Story video: the
     * video's own id (what {@code finish} and every later read use) and the {@code rupload.facebook.com}
     * URL the file itself is handed to.
     */
    public record ReelUploadSession(String videoId, String uploadUrl) {}

    /**
     * The Instagram account's rolling publishing budget. {@code quotaTotal} is the account's own
     * reported cap, defaulting to {@link #DEFAULT_INSTAGRAM_QUOTA_TOTAL} when Meta reports none.
     */
    public record PublishingLimit(int quotaUsage, int quotaTotal) {
        public boolean exhausted() {
            return quotaTotal > 0 && quotaUsage >= quotaTotal;
        }
    }

    /** Where an Instagram media container is in its server-side processing. */
    public record ContainerStatus(String statusCode, String errorMessage) {
        public boolean finished() { return "FINISHED".equalsIgnoreCase(statusCode); }

        public boolean failed() {
            return "ERROR".equalsIgnoreCase(statusCode) || "EXPIRED".equalsIgnoreCase(statusCode);
        }
    }

    /** A published Instagram media object. */
    public record InstagramMedia(String id, String permalink) {}

    // ---- OAuth completion -------------------------------------------------------------------------

    /**
     * Exchanges a short-lived user access token for a long-lived one ({@code fb_exchange_token}
     * grant). Page tokens read with the result inherit its longevity, which is the whole reason this
     * runs before {@link #listPages}.
     */
    public LongLivedToken exchangeForLongLivedUserToken(String appId, String appSecret,
                                                        String shortLivedUserToken) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/oauth/access_token")
                .queryParam("grant_type", "fb_exchange_token")
                .queryParam("client_id", appId)
                .queryParam("client_secret", appSecret)
                .queryParam("fb_exchange_token", shortLivedUserToken)
                .encode().build().toUri());
        ResponseEntity<TokenResponse> response =
                restTemplate.exchange(uri, HttpMethod.GET, HttpEntity.EMPTY, TokenResponse.class);
        TokenResponse body = response.getBody();
        if (body == null || body.accessToken() == null || body.accessToken().isBlank()) {
            throw new IllegalStateException("Meta token exchange returned no access_token");
        }
        return new LongLivedToken(body.accessToken(), body.expiresIn());
    }

    /**
     * Lists the Pages the authorizing user administers, each with its own Page access token and its
     * linked Instagram Business account (when one exists). Personal profiles are not Pages and never
     * appear here — a user with no Pages gets an empty list.
     */
    public List<PageAccount> listPages(String userAccessToken) {
        // The nested-field syntax uses braces, which UriComponentsBuilder reads as template
        // placeholders and leaves unencoded — the URI then cannot even be constructed. Passing the
        // value as a template variable instead makes the builder encode it strictly (%7B ... %7D),
        // which Graph accepts.
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/me/accounts")
                .queryParam("fields", "{fields}")
                .queryParam("limit", 200)
                .encode()
                .buildAndExpand("id,name,access_token,instagram_business_account{id,username}")
                .toUri());
        ResponseEntity<AccountsResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(userAccessToken)), AccountsResponse.class);
        AccountsResponse body = response.getBody();
        if (body == null || body.data() == null) {
            return List.of();
        }
        return body.data().stream()
                .map(entry -> new PageAccount(
                        entry.id(),
                        entry.name(),
                        entry.accessToken(),
                        entry.instagramBusinessAccount() != null ? entry.instagramBusinessAccount().id() : null,
                        entry.instagramBusinessAccount() != null ? entry.instagramBusinessAccount().username() : null))
                .toList();
    }

    // ---- Facebook Page publishing -----------------------------------------------------------------

    /**
     * Publishes (or schedules) a photo post on the Page's {@code /photos} edge. Meta fetches
     * {@code imageUrl} itself during this call, which is why the URL must be minted at invocation time
     * rather than carried in from an earlier one.
     *
     * @param scheduledPublishTime unix seconds; when non-null the post is created with
     *                             {@code published=false} so Meta holds it until that moment
     */
    public PublishedPost publishPhoto(String pageId, String pageToken, String imageUrl, String caption,
                                      Long scheduledPublishTime) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("url", imageUrl);
        if (caption != null && !caption.isBlank()) {
            form.add("caption", caption);
        }
        applySchedule(form, scheduledPublishTime);
        return postForm(edge(pageId, "photos"), pageToken, form, PublishResponse.class).toPublishedPost();
    }

    /**
     * Uploads a photo to the Page without publishing it, returning the id a feed post attaches it by.
     *
     * <p>{@code published=false} with no {@code scheduled_publish_time} is Meta's "hold this, something
     * else will post it" — distinct from the scheduling use of the same flag in {@link #publishPhoto}.
     * {@code temporary=true} tells Meta the photo is a component of another post rather than an album
     * entry, so it never appears on the Page on its own.
     *
     * <p>An id that is never attached simply expires; there is nothing to clean up after a failed post.
     */
    public String uploadUnpublishedPhoto(String pageId, String pageToken, String imageUrl) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("url", imageUrl);
        form.add("published", "false");
        form.add("temporary", "true");
        return postForm(edge(pageId, "photos"), pageToken, form, PublishResponse.class).toPublishedPost().id();
    }

    /**
     * Publishes (or schedules) a multi-photo post: one feed story carrying photos already uploaded by
     * {@link #uploadUnpublishedPhoto}, in the order given.
     *
     * <p>Meta expects the attachments as indexed form fields whose values are JSON objects
     * ({@code attached_media[0]={"media_fbid":"..."}}), which is why they are built as strings here rather
     * than as a JSON body. Scheduling works exactly as it does for any other feed post.
     */
    public PublishedPost publishFeedPostWithAttachedMedia(String pageId, String pageToken, String message,
                                                          List<String> photoIds, Long scheduledPublishTime) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        if (message != null && !message.isBlank()) {
            form.add("message", message);
        }
        for (int index = 0; index < photoIds.size(); index++) {
            form.add("attached_media[" + index + "]", "{\"media_fbid\":\"" + photoIds.get(index) + "\"}");
        }
        applySchedule(form, scheduledPublishTime);
        return postForm(edge(pageId, "feed"), pageToken, form, PublishResponse.class).toPublishedPost();
    }

    /** Publishes (or schedules) a plain text/link post on the Page's {@code /feed} edge. */
    public PublishedPost publishFeedPost(String pageId, String pageToken, String message, String link,
                                         Long scheduledPublishTime) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        if (message != null && !message.isBlank()) {
            form.add("message", message);
        }
        if (link != null && !link.isBlank()) {
            form.add("link", link);
        }
        applySchedule(form, scheduledPublishTime);
        return postForm(edge(pageId, "feed"), pageToken, form, PublishResponse.class).toPublishedPost();
    }

    /**
     * Publishes (or schedules) a Reel on the Page's {@code /video_reels} edge — Meta's Reels guide says
     * this is now the <b>only</b> way to put a video on a Page; the old {@code /videos} edge (chunked
     * {@code upload_phase=start}/{@code transfer}/{@code finish}) is not used for a Page video any more,
     * reel or feed. Three phases: {@code start} opens the session and returns a {@code video_id} plus an
     * {@code upload_url} on {@value #UPLOAD_HOST}; the file itself is handed over by
     * {@link #uploadHostedFile} rather than chunked from local bytes, because every video this connector
     * publishes already has a signed read URL Meta can fetch; {@code finish} commits it with
     * {@code video_state=SCHEDULED} plus the unix {@code scheduled_publish_time} when one is given, else
     * {@code PUBLISHED} — Reels 3-90 seconds, 9:16 recommended.
     */
    public PublishedPost publishReel(String pageId, String pageToken, String fileUrl, String description,
                                     String title, Long scheduledPublishTime) {
        ReelUploadSession session = startResumableEdgeUpload(pageId, pageToken, "video_reels");
        uploadHostedFile(session.uploadUrl(), pageToken, fileUrl);

        MultiValueMap<String, String> finish = new LinkedMultiValueMap<>();
        finish.add("upload_phase", "finish");
        finish.add("video_id", session.videoId());
        if (scheduledPublishTime != null) {
            finish.add("video_state", "SCHEDULED");
            finish.add("scheduled_publish_time", String.valueOf(scheduledPublishTime));
        } else {
            finish.add("video_state", "PUBLISHED");
        }
        if (description != null && !description.isBlank()) {
            finish.add("description", description);
        }
        if (title != null && !title.isBlank()) {
            finish.add("title", title);
        }
        postForm(edge(pageId, "video_reels"), pageToken, finish, SuccessResponse.class);
        return new PublishedPost(session.videoId(), null);
    }

    /**
     * Publishes a video Story on the Page's {@code /video_stories} edge: {@code start}/{@code finish}
     * exactly as {@link #publishReel} opens and closes, minus a schedule — a Story cannot be scheduled by
     * Meta and always goes out immediately. {@code finish} answers with the story's own {@code post_id}.
     */
    public PublishedPost publishVideoStory(String pageId, String pageToken, String fileUrl) {
        ReelUploadSession session = startResumableEdgeUpload(pageId, pageToken, "video_stories");
        uploadHostedFile(session.uploadUrl(), pageToken, fileUrl);

        MultiValueMap<String, String> finish = new LinkedMultiValueMap<>();
        finish.add("upload_phase", "finish");
        finish.add("video_id", session.videoId());
        return postForm(edge(pageId, "video_stories"), pageToken, finish, PublishResponse.class).toPublishedPost();
    }

    /**
     * Publishes a photo Story from a photo already uploaded unpublished ({@link #uploadUnpublishedPhoto}):
     * {@code /{page-id}/photo_stories} with the photo's id. Answers with the story's own {@code post_id}.
     */
    public PublishedPost publishPhotoStory(String pageId, String pageToken, String photoId) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("photo_id", photoId);
        return postForm(edge(pageId, "photo_stories"), pageToken, form, PublishResponse.class).toPublishedPost();
    }

    /**
     * Opens a resumable upload session on a Reels- or Stories-shaped edge ({@code video_reels} or
     * {@code video_stories}): both answer {@code upload_phase=start} the same way, a {@code video_id} and
     * an {@code upload_url} the file is handed to next.
     */
    private ReelUploadSession startResumableEdgeUpload(String pageId, String pageToken, String edgeName) {
        MultiValueMap<String, String> start = new LinkedMultiValueMap<>();
        start.add("upload_phase", "start");
        ReelStartResponse response = postForm(edge(pageId, edgeName), pageToken, start, ReelStartResponse.class);
        if (response.videoId() == null || response.videoId().isBlank()
                || response.uploadUrl() == null || response.uploadUrl().isBlank()) {
            throw new IllegalStateException("Facebook " + edgeName + " upload returned no video_id/upload_url");
        }
        return new ReelUploadSession(response.videoId(), response.uploadUrl());
    }

    /**
     * Hands a hosted file over to a Reels/Stories upload session by reference: the {@code file_url}
     * header, not a request body — Meta fetches the bytes itself, exactly as it does for a photo post's
     * {@code url} form field. This is why no local video content is ever read for a Page video any more.
     */
    private void uploadHostedFile(String uploadUrl, String pageToken, String fileUrl) {
        URI uri = requireUploadUri(URI.create(uploadUrl));
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.AUTHORIZATION, "OAuth " + pageToken);
        headers.set("file_url", fileUrl);
        uploadRestTemplate.exchange(uri, HttpMethod.POST, new HttpEntity<>(headers), String.class);
    }

    /**
     * Reads a Reel's current state — Reels do not answer the Page-post fields {@link #readPost} reads, so
     * the confirmation poller's "is it live yet?" comes from {@code status.video_status} instead;
     * {@code "ready"} (or an explicit {@code published=true}) means the Reel has gone out.
     */
    public VideoStatus readVideoStatus(String videoId, String pageToken) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + videoId)
                .queryParam("fields", "id,status,permalink_url")
                .encode().build().toUri());
        ResponseEntity<String> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(pageToken)), String.class);
        JsonNode body = parseJson(response.getBody());
        if (body == null) {
            throw new IllegalStateException("Facebook returned no body for video " + videoId);
        }
        String statusCode = body.path("status").path("video_status").isTextual()
                ? body.path("status").path("video_status").asText() : null;
        boolean published = (statusCode != null && ("ready".equalsIgnoreCase(statusCode)
                || "published".equalsIgnoreCase(statusCode)))
                || (body.hasNonNull("published") && body.path("published").asBoolean(false));
        String permalink = absoluteFacebookUrl(
                body.path("permalink_url").isTextual() ? body.path("permalink_url").asText() : null);
        String id = body.path("id").isTextual() ? body.path("id").asText() : videoId;
        return new VideoStatus(id, published, permalink);
    }

    /** Reads a Page photo's publish state — see {@link PhotoStatus}. */
    public PhotoStatus readPhoto(String photoId, String pageToken) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + photoId)
                .queryParam("fields", "id,page_story_id,link")
                .encode().build().toUri());
        ResponseEntity<PhotoResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(pageToken)), PhotoResponse.class);
        PhotoResponse body = response.getBody();
        if (body == null) {
            throw new IllegalStateException("Facebook returned no body for photo " + photoId);
        }
        return new PhotoStatus(body.id() != null ? body.id() : photoId, body.pageStoryId(), body.link());
    }

    /**
     * Reads a Page post's current publish state. The confirmation poller's whole question — "is the
     * scheduled post live yet?" — is {@link PagePost#published()}.
     */
    public PagePost readPost(String postId, String pageToken) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + postId)
                .queryParam("fields", "id,is_published,permalink_url,scheduled_publish_time")
                .encode().build().toUri());
        ResponseEntity<PostResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(pageToken)), PostResponse.class);
        PostResponse body = response.getBody();
        if (body == null) {
            throw new IllegalStateException("Facebook returned no body for post " + postId);
        }
        return new PagePost(body.id() != null ? body.id() : postId,
                Boolean.TRUE.equals(body.isPublished()),
                absoluteFacebookUrl(body.permalinkUrl()),
                body.scheduledPublishTime() != null ? Instant.ofEpochSecond(body.scheduledPublishTime()) : null);
    }

    /**
     * Graph answers a Reel's {@code permalink_url} as a bare path ({@code /reel/123/}) where a Page post's
     * is absolute. A path stored as the row's permalink renders as a link into Conductor itself, so it is
     * anchored to facebook.com here, once, where every permalink is read.
     */
    static String absoluteFacebookUrl(String permalink) {
        if (permalink == null || permalink.isBlank()) {
            return null;
        }
        return permalink.startsWith("/") ? "https://www.facebook.com" + permalink : permalink;
    }

    /**
     * One published post's counts, as Graph reports them; {@code unavailable} when Graph no longer knows
     * the id. {@code views}/{@code reach} are read from the insights edge for Facebook posts
     * ({@link #readPostMetrics}: {@code post_media_view} / {@code post_total_media_view_unique}) and Reels
     * (views only), and {@code views}/{@code reach}/{@code saves}/{@code totalInteractions} for Instagram
     * media ({@link #readMediaMetrics}). {@code insightsForbidden} is true when the insights read itself
     * came back 403 (a connection that predates the {@code read_insights} /
     * {@code instagram_manage_insights} scope), so the caller can surface a reconnect hint without failing
     * the read that still produced likes/comments. {@code extra} carries the optional hook and watch numbers
     * (Instagram {@code reels_skip_rate}, {@code ig_reels_avg_watch_time}, {@code ig_reels_video_view_total_time};
     * Facebook {@code post_video_avg_time_watched}, {@code video_duration_s}), each
     * present only when the platform answered it; empty otherwise. TikTok reports none of them.
     */
    public record PostMetrics(String id, Long views, Long likes, Long comments, Long shares, Long reach,
                              Long saves, Long totalInteractions, Long watchTimeSeconds, boolean unavailable,
                              boolean insightsForbidden, Map<String, Object> extra) {

        public PostMetrics(String id, Long views, Long likes, Long comments, Long shares, Long reach, Long saves,
                           Long totalInteractions, Long watchTimeSeconds, boolean unavailable,
                           boolean insightsForbidden) {
            this(id, views, likes, comments, shares, reach, saves, totalInteractions, watchTimeSeconds, unavailable,
                    insightsForbidden, Map.of());
        }
    }

    /**
     * Whether {@code id} names a Reel video rather than a Page post: a Page post id is always
     * {@code {page-id}_{post-id}}, while a video id (a Reel's included) is a bare numeric string with no
     * underscore. The two answer different fields and different insights edges, so every Facebook read
     * branches on this one check.
     */
    static boolean isReelId(String id) {
        return id != null && id.indexOf('_') < 0;
    }

    /**
     * Reads the engagement counts of up to fifty Page posts, one read per post. An id Graph cannot resolve
     * is recorded as {@code unavailable} rather than failing the batch — one deleted post must not hide the
     * counts of the rest. Feed posts count all reactions (what Facebook displays; {@code likes} counts only
     * the plain Like) and read views/reach off {@code /insights}; Reels (bare video ids) have no
     * {@code shares} field, so it is never asked, and read views off {@code /video_insights}. A 403 on the
     * insights read keeps the counts and flags {@code insightsForbidden}.
     */
    public List<PostMetrics> readPostMetrics(List<String> postIds, String pageToken) {
        if (postIds == null || postIds.isEmpty()) {
            return List.of();
        }
        // One read per post rather than a ?ids= batch: Meta refuses the batch form for apps pinned to Graph
        // v26+ ("The ids query parameter is deprecated"), and a new app is pinned there from day one.
        List<PostMetrics> metrics = new ArrayList<>();
        for (String id : postIds) {
            boolean reel = isReelId(id);
            JsonNode node = readNodeOrNull(id, reel ? FACEBOOK_REEL_COUNT_FIELDS : FACEBOOK_POST_COUNT_FIELDS,
                    pageToken);
            Long likes;
            Long comments;
            Long shares = null;
            if (node == null) {
                // Graph refuses the whole read when it refuses any one field, so a refusal here does not
                // mean the post is gone. Only an id that won't read on its own is "no longer on the
                // platform"; otherwise each count is read by itself and a refused one is left a gap.
                if (readNodeOrNull(id, "id", pageToken) == null) {
                    metrics.add(new PostMetrics(id, null, null, null, null, null, null, null, null, true, false));
                    continue;
                }
                JsonNode reactions = reel ? null : readNodeOrNull(id, "reactions.summary(true).limit(0)", pageToken);
                JsonNode plainLikes = reactions != null ? null
                        : readNodeOrNull(id, "likes.summary(true).limit(0)", pageToken);
                JsonNode commentsNode = readNodeOrNull(id, "comments.summary(true).limit(0)", pageToken);
                likes = reactions != null ? summaryCount(reactions.path("reactions"))
                        : plainLikes != null ? summaryCount(plainLikes.path("likes")) : null;
                comments = commentsNode == null ? null : summaryCount(commentsNode.path("comments"));
                if (!reel) {
                    JsonNode sharesNode = readNodeOrNull(id, "shares", pageToken);
                    shares = sharesNode == null ? null : sharesCount(sharesNode);
                }
            } else {
                likes = summaryCount(node.has("reactions") ? node.path("reactions") : node.path("likes"));
                comments = summaryCount(node.path("comments"));
                shares = reel ? null : sharesCount(node);
            }
            Long views;
            Long reach = null;
            Long watchTimeSeconds = null;
            Map<String, Object> extra = new java.util.LinkedHashMap<>();
            boolean forbidden;
            if (reel) {
                // fb_reels_total_plays counts replays, as Facebook's own "Views" does; blue_reels_play_count
                // (no replays) read ~8% low against the Reel's insights page, so it is only the fallback.
                InsightValues reelInsights = readInsightValues(id, "video_insights", FACEBOOK_REEL_INSIGHTS, pageToken);
                Map<String, Long> values = reelInsights.values();
                views = values.get("fb_reels_total_plays") != null
                        ? values.get("fb_reels_total_plays") : values.get("blue_reels_play_count");
                reach = values.get("post_impressions_unique");
                Long viewTimeMs = values.get("post_video_view_time");
                watchTimeSeconds = viewTimeMs == null ? null : viewTimeMs / 1000;
                forbidden = reelInsights.forbidden();
                if (values.get("post_video_avg_time_watched") != null) {
                    extra.put("post_video_avg_time_watched", values.get("post_video_avg_time_watched"));
                }
                if (!forbidden) {
                    JsonNode lengthNode = readNodeOrNullQuietly(id, "length", pageToken);
                    if (lengthNode != null && lengthNode.path("length").isNumber()
                            && lengthNode.path("length").asDouble() > 0) {
                        extra.put("video_duration_s", lengthNode.path("length").asDouble());
                    }
                }
            } else {
                InsightValues insights = readInsightValues(id, "insights", FACEBOOK_POST_INSIGHTS, pageToken);
                views = insights.values().get("post_media_view");
                reach = insights.values().get("post_total_media_view_unique");
                forbidden = insights.forbidden();
            }
            metrics.add(new PostMetrics(id, views, likes, comments, shares, reach, null, null, watchTimeSeconds,
                    false, forbidden, extra));
        }
        return metrics;
    }

    private static final String FACEBOOK_POST_COUNT_FIELDS =
            "id,shares,reactions.summary(true).limit(0),comments.summary(true).limit(0)";

    /** A video node has no {@code shares} field; asking for it fails the whole read, so a Reel never does. */
    private static final String FACEBOOK_REEL_COUNT_FIELDS =
            "id,likes.summary(true).limit(0),comments.summary(true).limit(0)";

    /**
     * Page post insights: views and unique viewers. Meta retired the {@code post_impressions*} family in
     * Nov 2025, and a retired metric fails the whole call, so only the {@code *_media_view*} metrics are asked.
     */
    private static final String FACEBOOK_POST_INSIGHTS = "post_media_view,post_total_media_view_unique";

    /**
     * Reel insights: total plays (with replays, Facebook's "Views"), plays without replays as the fallback,
     * unique viewers ("Viewers") and total watch time in milliseconds ("Watch time"). One refused metric
     * fails the call, and {@link #readInsightValues} then retries each on its own.
     */
    private static final String FACEBOOK_REEL_INSIGHTS =
            "fb_reels_total_plays,blue_reels_play_count,post_impressions_unique,post_video_view_time,"
                    + "post_video_avg_time_watched";

    /** Insight metric values by name; {@code forbidden} when the edge answered 403 (no {@code read_insights}). */
    private record InsightValues(Map<String, Long> values, boolean forbidden) {
        static final InsightValues EMPTY = new InsightValues(Map.of(), false);
        static final InsightValues FORBIDDEN = new InsightValues(Map.of(), true);
    }

    /**
     * Reads {@code /{nodeId}/{edge}?metric=...} ({@code insights} for a Page post, {@code video_insights}
     * for a Reel) and returns {@code data[].values[0].value} by metric name. Meta fails the whole request
     * when any one metric is retired or unsupported (a 400), so a multi-metric call that is refused is
     * retried one metric at a time and keeps whatever answers. A 403 means the connection lacks
     * {@code read_insights}; any other 4xx leaves a gap. A 5xx/IO failure still propagates.
     */
    /**
     * Graph often answers a missing permission as a 400 rather than a 403, carrying error code 10 or 200
     * ("(#10) Requires read_insights permission"). Read as forbidden, it gets the reconnect hint instead of
     * a silent gap, and the per-metric retry is skipped, because every metric would be refused the same way.
     */
    private static boolean isPermissionError(HttpClientErrorException e) {
        JsonNode body;
        try {
            body = parseJson(e.getResponseBodyAsString());
        } catch (IllegalStateException ignored) {
            return false;
        }
        int code = body == null ? 0 : body.path("error").path("code").asInt(0);
        return code == 10 || code == 200;
    }

    private InsightValues readInsightValues(String nodeId, String edge, String metricsCsv, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + nodeId + "/" + edge)
                .queryParam("metric", metricsCsv)
                .encode().build().toUri());
        try {
            ResponseEntity<String> response = restTemplate.exchange(
                    uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
            JsonNode body = parseJson(response.getBody());
            JsonNode data = body != null && body.path("data").isArray() ? body.path("data") : null;
            if (data == null) {
                return InsightValues.EMPTY;
            }
            Map<String, Long> byName = new java.util.HashMap<>();
            for (JsonNode entry : data) {
                String name = entry.path("name").asText(null);
                JsonNode values = entry.path("values");
                if (name == null || !values.isArray() || values.isEmpty()) {
                    continue;
                }
                JsonNode value = values.get(0).path("value");
                if (value.isNumber()) {
                    byName.put(name, value.asLong());
                }
            }
            return new InsightValues(byName, false);
        } catch (HttpClientErrorException e) {
            int status = e.getStatusCode().value();
            log.debug("Facebook insights [{}] unavailable for {} {}: {} {}", metricsCsv, edge, nodeId, status,
                    e.getResponseBodyAsString());
            if (status == 403 || isPermissionError(e)) {
                return InsightValues.FORBIDDEN;
            }
            if (status == 400 && metricsCsv.indexOf(',') >= 0) {
                Map<String, Long> merged = new java.util.HashMap<>();
                for (String metric : metricsCsv.split(",")) {
                    InsightValues one = readInsightValues(nodeId, edge, metric, token);
                    if (one.forbidden()) {
                        return InsightValues.FORBIDDEN;
                    }
                    merged.putAll(one.values());
                }
                return new InsightValues(merged, false);
            }
            return InsightValues.EMPTY;
        }
    }

    /** A post's share count; a post nobody has shared carries no {@code shares} field at all, read as 0. */
    private static Long sharesCount(JsonNode node) {
        JsonNode count = node.path("shares").path("count");
        return count.isNumber() ? count.asLong() : 0L;
    }

    /**
     * One node's fields, or null when Graph refuses the read for that node alone (deleted, or a post the
     * token cannot see) — the per-node error a batch used to carry inline. Anything else (a rate limit,
     * a 5xx, an invalid token) propagates so the whole pull is reported as degraded rather than as a row
     * of quietly missing counts.
     */
    private JsonNode readNodeOrNull(String id, String fields, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + id)
                .queryParam("fields", fields)
                .encode().build().toUri());
        try {
            ResponseEntity<String> response = restTemplate.exchange(
                    uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
            JsonNode node = parseJson(response.getBody());
            return node == null || node.has("error") ? null : node;
        } catch (HttpClientErrorException e) {
            int status = e.getStatusCode().value();
            if (status == 400 || status == 404) {
                // Graph's own words for the refusal: without them a refused field and a deleted post look
                // the same in the logs. The body carries no token.
                log.warn("Graph refused fields [{}] on node {} ({}): {}", fields, id, status,
                        e.getResponseBodyAsString());
                return null;
            }
            throw e;
        }
    }

    /**
     * An optional field read that never fails the pull: any refusal or error (403, 429, 5xx, I/O) is logged
     * and answered with null, so the node keeps the numbers already read.
     */
    private JsonNode readNodeOrNullQuietly(String id, String fields, String token) {
        try {
            return readNodeOrNull(id, fields, token);
        } catch (RuntimeException e) {
            log.warn("Optional read of fields [{}] on node {} failed, continuing without it: {}", fields, id,
                    e.getMessage());
            return null;
        }
    }

    /** Metric names read off the insights edge; see {@link #readMediaInsights}. */
    private static final String INSIGHTS_METRICS = "views,reach,saved,shares,total_interactions";

    /**
     * Reads the like and comment counts of up to fifty Instagram media, one read per media, then reads
     * each media's insights edge for views/reach/saves/shares. Insights availability varies by media type
     * and permission — a 4xx there (a metric one media type refuses, or a connection missing
     * {@code instagram_manage_insights}) never fails the batch; it just leaves that media's insight fields
     * null, keeping the like/comment counts already read. See {@link #readMediaInsights}.
     */
    public List<PostMetrics> readMediaMetrics(List<String> mediaIds, String token) {
        if (mediaIds == null || mediaIds.isEmpty()) {
            return List.of();
        }
        List<PostMetrics> metrics = new ArrayList<>();
        for (String id : mediaIds) {
            JsonNode node = readNodeOrNull(id, "id,like_count,comments_count,media_product_type", token);
            if (node == null) {
                // media_product_type is the only optional field: if Graph refused it (400) rather than the media
                // being gone, the core read still answers. gone=true needs this retry to be refused too.
                node = readNodeOrNull(id, "id,like_count,comments_count", token);
            }
            if (node == null) {
                metrics.add(new PostMetrics(id, null, null, null, null, null, null, null, null, true, false));
                continue;
            }
            MediaInsights insights = readMediaInsights(id, token);
            boolean reel = "REELS".equals(node.path("media_product_type").asText(null));
            Map<String, Object> hook = insights.forbidden() || !reel ? Map.of() : readReelHookInsights(id, token);
            metrics.add(new PostMetrics(id, insights.views(),
                    node.path("like_count").isNumber() ? node.path("like_count").asLong() : null,
                    node.path("comments_count").isNumber() ? node.path("comments_count").asLong() : null,
                    insights.shares(), insights.reach(), insights.saves(), insights.totalInteractions(),
                    null, false, insights.forbidden(), hook));
        }
        return metrics;
    }

    /** Reels-only hook and watch metrics, read apart from {@link #INSIGHTS_METRICS}; see {@link #readReelHookInsights}. */
    private static final List<String> REEL_HOOK_METRICS =
            List.of("reels_skip_rate", "ig_reels_avg_watch_time", "ig_reels_video_view_total_time");

    /**
     * Reads a Reel's skip rate, average watch time and total play time (milliseconds), each only when Meta
     * answers it. A separate edge call from {@link #INSIGHTS_METRICS} so that a media type or Graph version
     * that refuses these (a 400 on anything that is not a Reel, or on a version before Meta added them)
     * never costs the media its views and reach. A refused combined call falls back to {@code reels_skip_rate}
     * alone, and only when that answers are the other two asked; every 4xx is a gap, never an error.
     */
    private Map<String, Object> readReelHookInsights(String mediaId, String token) {
        Map<String, Object> out = new java.util.LinkedHashMap<>();
        Map<String, Double> all = readInsightDoubles(mediaId, String.join(",", REEL_HOOK_METRICS), token);
        if (all == null) {
            all = new java.util.HashMap<>();
            Map<String, Double> skip = readInsightDoubles(mediaId, REEL_HOOK_METRICS.get(0), token);
            if (skip != null) {
                all.putAll(skip);
                for (String metric : REEL_HOOK_METRICS.subList(1, REEL_HOOK_METRICS.size())) {
                    Map<String, Double> one = readInsightDoubles(mediaId, metric, token);
                    if (one != null) {
                        all.putAll(one);
                    }
                }
            }
        }
        for (String metric : REEL_HOOK_METRICS) {
            if (all.get(metric) != null) {
                out.put(metric, all.get(metric));
            }
        }
        return out;
    }

    /** {@code /{mediaId}/insights} values by metric name as doubles; null when Meta refuses the request (4xx). */
    private Map<String, Double> readInsightDoubles(String mediaId, String metricsCsv, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + mediaId + "/insights")
                .queryParam("metric", metricsCsv)
                .encode().build().toUri());
        try {
            ResponseEntity<String> response = restTemplate.exchange(
                    uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
            return parseInsightDoubles(parseJson(response.getBody()));
        } catch (HttpClientErrorException e) {
            log.debug("Instagram insights [{}] unavailable for media {}: {} {}", metricsCsv, mediaId,
                    e.getStatusCode().value(), e.getResponseBodyAsString());
            return null;
        }
    }

    /** {@code data[]} as name to number, reading {@code values[0].value} or {@code total_value.value}. */
    static Map<String, Double> parseInsightDoubles(JsonNode body) {
        Map<String, Double> byName = new java.util.HashMap<>();
        JsonNode data = body != null && body.path("data").isArray() ? body.path("data") : null;
        if (data == null) {
            return byName;
        }
        for (JsonNode entry : data) {
            String name = entry.path("name").asText(null);
            JsonNode values = entry.path("values");
            JsonNode value = values.isArray() && !values.isEmpty() ? values.get(0).path("value")
                    : entry.path("total_value").path("value");
            if (name != null && value.isNumber()) {
                byName.put(name, value.asDouble());
            }
        }
        return byName;
    }

    /** One media's insights edge answer — everything null when the read failed, see {@link #readMediaInsights}. */
    private record MediaInsights(Long views, Long reach, Long saves, Long shares, Long totalInteractions,
                                 boolean forbidden) {
        static final MediaInsights EMPTY = new MediaInsights(null, null, null, null, null, false);
    }

    /**
     * Reads one Instagram media's {@code /insights} edge ({@code views,reach,saved,shares,total_interactions}).
     * Meta refuses some of these per media type (a 400 naming the metric) and refuses the whole edge for a
     * connection missing {@code instagram_manage_insights} (a 403) — either way this returns
     * {@link MediaInsights#EMPTY} (marked {@code forbidden} for the 403 case, so the caller can surface a
     * reconnect hint) rather than throwing, so one media's insight gap never costs the batch its
     * like/comment counts. A 5xx/IO failure still propagates, same as every other read in this class.
     */
    private MediaInsights readMediaInsights(String mediaId, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + mediaId + "/insights")
                .queryParam("metric", INSIGHTS_METRICS)
                .encode().build().toUri());
        try {
            ResponseEntity<String> response = restTemplate.exchange(
                    uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
            JsonNode body = parseJson(response.getBody());
            JsonNode data = body != null && body.path("data").isArray() ? body.path("data") : null;
            if (data == null) {
                return MediaInsights.EMPTY;
            }
            Map<String, Long> byName = new java.util.HashMap<>();
            for (JsonNode entry : data) {
                String name = entry.path("name").asText(null);
                JsonNode values = entry.path("values");
                if (name == null || !values.isArray() || values.isEmpty()) {
                    continue;
                }
                JsonNode value = values.get(0).path("value");
                if (value.isNumber()) {
                    byName.put(name, value.asLong());
                }
            }
            return new MediaInsights(byName.get("views"), byName.get("reach"), byName.get("saved"),
                    byName.get("shares"), byName.get("total_interactions"), false);
        } catch (HttpClientErrorException e) {
            boolean forbidden = e.getStatusCode().value() == 403;
            log.debug("Instagram insights unavailable for media {}: {} {}", mediaId,
                    e.getStatusCode().value(), e.getResponseBodyAsString());
            return forbidden ? new MediaInsights(null, null, null, null, null, true) : MediaInsights.EMPTY;
        }
    }

    private static Long summaryCount(JsonNode edge) {
        JsonNode total = edge.path("summary").path("total_count");
        return total.isNumber() ? total.asLong() : null;
    }

    /** Deletes a Page post — the revocation path for a post Meta is still holding for its fire time. */
    public boolean deletePost(String postId, String pageToken) {
        URI uri = URI.create(GRAPH_BASE + "/" + postId);
        ResponseEntity<SuccessResponse> response = restTemplate.exchange(
                uri, HttpMethod.DELETE, new HttpEntity<>(bearer(pageToken)), SuccessResponse.class);
        SuccessResponse body = response.getBody();
        // Meta answers {"success": true}; an empty 200 body is still a successful delete.
        return body == null || body.success() == null || body.success();
    }

    /**
     * Permissions the user token currently holds ({@code /me/permissions}), keeping only entries whose
     * {@code status} is {@code granted}; a declined or expired permission is listed by Meta but not held.
     */
    public List<String> listGrantedPermissions(String userAccessToken) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/me/permissions")
                .encode().build().toUri());
        ResponseEntity<String> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(userAccessToken)), String.class);
        JsonNode root = parseJson(response.getBody());
        JsonNode data = root == null ? null : root.path("data");
        List<String> granted = new ArrayList<>();
        if (data != null && data.isArray()) {
            for (JsonNode entry : data) {
                String name = entry.path("permission").asText("");
                if (!name.isBlank() && "granted".equals(entry.path("status").asText())) {
                    granted.add(name);
                }
            }
        }
        return granted;
    }

    // ---- Account-level stats (channel metrics) ----------------------------------------------------

    /**
     * Reads {@code fields} off one node (a Page or an Instagram Business account). Unlike
     * {@link #readNodeOrNull} a refusal propagates: the channel-metrics feed must tell a missing
     * permission (4xx, skip that platform) from a transient failure (rate limit or 5xx, degraded).
     */
    public JsonNode readAccountFields(String nodeId, String fields, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + nodeId)
                .queryParam("fields", fields)
                .encode().build().toUri());
        ResponseEntity<String> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
        return parseJson(response.getBody());
    }

    /** The Page's published-post total ({@code summary.total_count}); null when Graph does not report one. */
    public Long readPublishedPostCount(String pageId, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + pageId + "/published_posts")
                .queryParam("summary", "total_count")
                .queryParam("limit", "0")
                .encode().build().toUri());
        ResponseEntity<String> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
        JsonNode root = parseJson(response.getBody());
        JsonNode count = root == null ? null : root.path("summary").path("total_count");
        return count != null && count.isNumber() ? count.asLong() : null;
    }

    /**
     * One day-period insight series of an Instagram Business account
     * ({@code /{ig}/insights?metric=..&period=day&since=..&until=..}). Returns the {@code values} entries
     * ({@code value}, {@code end_time}), or null when the metric answers without a daily series.
     */
    public JsonNode readDailyInsight(String igUserId, String metric, java.time.LocalDate since,
                                     java.time.LocalDate until, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + igUserId + "/insights")
                .queryParam("metric", metric)
                .queryParam("period", "day")
                .queryParam("since", since.toString())
                .queryParam("until", until.toString())
                .encode().build().toUri());
        ResponseEntity<String> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
        JsonNode root = parseJson(response.getBody());
        JsonNode data = root == null ? null : root.path("data");
        return data != null && data.isArray() && data.size() > 0 ? data.get(0).path("values") : null;
    }

    /**
     * An Instagram account's audience breakdown ({@code follower_demographics} or
     * {@code engaged_audience_demographics}) by one dimension (age, gender, country, city), as
     * dimension value to count. Empty when Graph answers without results (an account under the
     * 100-follower threshold). 4xx propagates so the caller can skip a refused metric.
     */
    public java.util.Map<String, Double> readDemographics(String igId, String metric, String breakdown,
                                                          String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + igId + "/insights")
                .queryParam("metric", metric)
                .queryParam("metric_type", "total_value")
                .queryParam("period", "lifetime")
                .queryParam("timeframe", "this_month")
                .queryParam("breakdown", breakdown)
                .encode().build().toUri());
        ResponseEntity<String> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), String.class);
        JsonNode root = parseJson(response.getBody());
        JsonNode results = root == null ? null
                : root.path("data").path(0).path("total_value").path("breakdowns").path(0).path("results");
        java.util.Map<String, Double> out = new java.util.LinkedHashMap<>();
        if (results != null && results.isArray()) {
            for (JsonNode r : results) {
                String key = r.path("dimension_values").path(0).asText(null);
                JsonNode value = r.path("value");
                if (key != null && value.isNumber()) {
                    out.put(key, value.asDouble());
                }
            }
        }
        return out;
    }

    // ---- Instagram publishing ---------------------------------------------------------------------

    /**
     * The account's rolling publishing budget, read <b>before</b> a container is created: a container
     * minted against an exhausted quota is wasted work that expires unpublished in 24 hours.
     */
    public PublishingLimit readContentPublishingLimit(String igUserId, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + igUserId + "/content_publishing_limit")
                .queryParam("fields", "config,quota_usage")
                .encode().build().toUri());
        ResponseEntity<PublishingLimitResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), PublishingLimitResponse.class);
        PublishingLimitResponse body = response.getBody();
        PublishingLimitEntry entry = body != null && body.data() != null && !body.data().isEmpty()
                ? body.data().get(0) : null;
        if (entry == null) {
            return new PublishingLimit(0, DEFAULT_INSTAGRAM_QUOTA_TOTAL);
        }
        int total = entry.config() != null && entry.config().quotaTotal() != null
                ? entry.config().quotaTotal() : DEFAULT_INSTAGRAM_QUOTA_TOTAL;
        return new PublishingLimit(entry.quotaUsage() != null ? entry.quotaUsage() : 0, total);
    }

    /**
     * Creates a media container on {@code /{ig-user-id}/media}. Meta fetches the image/video URL during
     * this call and the container expires in about 24 hours, which is why it is minted at fire time and
     * never ahead of it.
     */
    public String createMediaContainer(String igUserId, String token, Map<String, String> params) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        params.forEach((key, value) -> {
            if (value != null && !value.isBlank()) {
                form.add(key, value);
            }
        });
        ContainerResponse response = postForm(edge(igUserId, "media"), token, form, ContainerResponse.class);
        if (response.id() == null || response.id().isBlank()) {
            throw new IllegalStateException("Instagram returned no container id");
        }
        return response.id();
    }

    /** Where a container is in Meta's server-side processing — {@code FINISHED} means publishable. */
    public ContainerStatus readContainerStatus(String containerId, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + containerId)
                .queryParam("fields", "status_code,status")
                .encode().build().toUri());
        ResponseEntity<ContainerStatusResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), ContainerStatusResponse.class);
        ContainerStatusResponse body = response.getBody();
        if (body == null) {
            return new ContainerStatus("IN_PROGRESS", null);
        }
        return new ContainerStatus(body.statusCode(), body.status());
    }

    /**
     * Publishes a finished container, yielding the live media object. On the long upload timeout: Instagram
     * routinely takes well over the default 8 seconds to answer this for a Reel, and a client that gives up
     * first cannot tell whether the post went live.
     */
    public String publishMediaContainer(String igUserId, String token, String creationId) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("creation_id", creationId);
        ContainerResponse response = postForm(uploadRestTemplate, edge(igUserId, "media_publish"), token, form,
                ContainerResponse.class);
        if (response.id() == null || response.id().isBlank()) {
            throw new IllegalStateException("Instagram media_publish returned no media id");
        }
        return response.id();
    }

    /**
     * The account's most recent media id, or null when it has none. Used only to recover the id of a post
     * whose {@code media_publish} answer was lost after its container reported {@code PUBLISHED}.
     */
    public String latestMediaId(String igUserId, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + igUserId + "/media")
                .queryParam("fields", "id,timestamp")
                .queryParam("limit", 1)
                .encode().build().toUri());
        ResponseEntity<MediaListResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), MediaListResponse.class);
        MediaListResponse body = response.getBody();
        if (body == null || body.data() == null || body.data().isEmpty()) {
            return null;
        }
        return body.data().get(0).id();
    }

    /**
     * The id of the account's newest live story that is not in {@code exclude}, or null when it cannot be told
     * for certain. Stories are not on the {@code /media} edge {@link #latestMediaId} reads — Instagram serves
     * them only from {@code /stories} — so a story whose {@code media_publish} answer was lost is found here.
     * The edge promises no order, so the newest is picked by {@code timestamp}; a story with no readable
     * timestamp, or two sharing the newest one, make the answer ambiguous and it is null rather than a guess.
     *
     * @param exclude ids already accounted for (the stories this sequence published before this one)
     */
    public String latestStoryId(String igUserId, String token, java.util.Set<String> exclude) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + igUserId + "/stories")
                .queryParam("fields", "id,timestamp")
                .queryParam("limit", 100)
                .encode().build().toUri());
        ResponseEntity<StoryListResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), StoryListResponse.class);
        StoryListResponse body = response.getBody();
        if (body == null || body.data() == null) {
            return null;
        }
        String newestId = null;
        java.time.OffsetDateTime newest = null;
        boolean tied = false;
        for (StoryListEntry entry : body.data()) {
            if (entry == null || entry.id() == null || entry.id().isBlank()
                    || (exclude != null && exclude.contains(entry.id()))) {
                continue;
            }
            java.time.OffsetDateTime at = parseGraphTimestamp(entry.timestamp());
            if (at == null) {
                return null;
            }
            if (newest == null || at.isAfter(newest)) {
                newest = at;
                newestId = entry.id();
                tied = false;
            } else if (at.isEqual(newest)) {
                tied = true;
            }
        }
        return tied ? null : newestId;
    }

    /** Graph's {@code 2026-10-12T10:00:00+0000}, or an ISO offset timestamp; null when it is neither. */
    private static java.time.OffsetDateTime parseGraphTimestamp(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return java.time.OffsetDateTime.parse(value,
                    java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssZ"));
        } catch (java.time.format.DateTimeParseException e) {
            try {
                return java.time.OffsetDateTime.parse(value);
            } catch (java.time.format.DateTimeParseException ignored) {
                return null;
            }
        }
    }

    /** The published media's own permalink, which only exists once {@code media_publish} has run. */
    public InstagramMedia readMedia(String mediaId, String token) {
        URI uri = requireGraphUri(UriComponentsBuilder.fromUriString(GRAPH_BASE + "/" + mediaId)
                .queryParam("fields", "id,permalink")
                .encode().build().toUri());
        ResponseEntity<InstagramMediaResponse> response = restTemplate.exchange(
                uri, HttpMethod.GET, new HttpEntity<>(bearer(token)), InstagramMediaResponse.class);
        InstagramMediaResponse body = response.getBody();
        return new InstagramMedia(mediaId, body != null ? body.permalink() : null);
    }

    // ---- shared plumbing --------------------------------------------------------------------------

    private static URI edge(String nodeId, String edge) {
        return URI.create(GRAPH_BASE + "/" + nodeId + "/" + edge);
    }

    /**
     * A future fire time is expressed the only way Meta accepts it: {@code published=false} plus a unix
     * {@code scheduled_publish_time}. Sending the timestamp without flipping {@code published} makes
     * Meta post immediately and ignore the schedule outright.
     */
    private static void applySchedule(MultiValueMap<String, String> form, Long scheduledPublishTime) {
        if (scheduledPublishTime != null) {
            form.add("published", "false");
            form.add("scheduled_publish_time", String.valueOf(scheduledPublishTime));
        } else {
            form.add("published", "true");
        }
    }

    private <T> T postForm(URI uri, String token, MultiValueMap<String, String> form, Class<T> responseType) {
        return postForm(restTemplate, uri, token, form, responseType);
    }

    private <T> T postForm(RestTemplate template, URI uri, String token, MultiValueMap<String, String> form,
                           Class<T> responseType) {
        HttpHeaders headers = bearer(token);
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);
        ResponseEntity<T> response =
                template.exchange(uri, HttpMethod.POST, new HttpEntity<>(form, headers), responseType);
        T body = response.getBody();
        if (body == null) {
            throw new IllegalStateException("Meta returned an empty body for " + uri.getPath());
        }
        return body;
    }

    private static HttpHeaders bearer(String token) {
        HttpHeaders headers = new HttpHeaders();
        if (token != null && !token.isBlank()) {
            headers.setBearerAuth(token);
        }
        return headers;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record TokenResponse(@JsonProperty("access_token") String accessToken,
                         @JsonProperty("token_type") String tokenType,
                         @JsonProperty("expires_in") Long expiresIn) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record AccountsResponse(@JsonProperty("data") List<AccountEntry> data) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record AccountEntry(@JsonProperty("id") String id,
                        @JsonProperty("name") String name,
                        @JsonProperty("access_token") String accessToken,
                        @JsonProperty("instagram_business_account") InstagramAccount instagramBusinessAccount) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record InstagramAccount(@JsonProperty("id") String id,
                            @JsonProperty("username") String username) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PublishResponse(@JsonProperty("id") String id,
                           @JsonProperty("post_id") String postId) {
        PublishedPost toPublishedPost() { return new PublishedPost(id, postId); }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PostResponse(@JsonProperty("id") String id,
                        @JsonProperty("is_published") Boolean isPublished,
                        @JsonProperty("permalink_url") String permalinkUrl,
                        @JsonProperty("scheduled_publish_time") Long scheduledPublishTime) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record SuccessResponse(@JsonProperty("success") Boolean success) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ReelStartResponse(@JsonProperty("video_id") String videoId,
                             @JsonProperty("upload_url") String uploadUrl) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PublishingLimitResponse(@JsonProperty("data") List<PublishingLimitEntry> data) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PublishingLimitEntry(@JsonProperty("quota_usage") Integer quotaUsage,
                                @JsonProperty("config") PublishingLimitConfig config) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PublishingLimitConfig(@JsonProperty("quota_total") Integer quotaTotal,
                                 @JsonProperty("quota_duration") Integer quotaDuration) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ContainerResponse(@JsonProperty("id") String id) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record MediaListResponse(@JsonProperty("data") List<ContainerResponse> data) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record StoryListResponse(@JsonProperty("data") List<StoryListEntry> data) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record StoryListEntry(@JsonProperty("id") String id,
                          @JsonProperty("timestamp") String timestamp) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PhotoResponse(@JsonProperty("id") String id,
                         @JsonProperty("page_story_id") String pageStoryId,
                         @JsonProperty("link") String link) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ContainerStatusResponse(@JsonProperty("status_code") String statusCode,
                                   @JsonProperty("status") String status) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record InstagramMediaResponse(@JsonProperty("id") String id,
                                  @JsonProperty("permalink") String permalink) {}

    /** The only host this client may ever call. */
    private static final String GRAPH_HOST = "graph.facebook.com";

    /**
     * Asserts a built Graph URI still points at Graph before anything is sent to it.
     *
     * <p>These URIs interpolate caller-supplied values — access tokens, page ids, media URLs — into the path
     * and query string, and every request carries a credential. Unencoded input could otherwise steer the
     * request somewhere else entirely, which turns a token exchange into credential exfiltration. Values are
     * now percent-encoded at build time, and this is the belt-and-braces check that the host survived it.
     */
    static URI requireGraphUri(URI uri) {
        String host = uri.getHost();
        if (!"https".equalsIgnoreCase(uri.getScheme())
                || host == null || !GRAPH_HOST.equalsIgnoreCase(host)) {
            // Deliberately does not echo the URI, which may embed a token.
            throw new IllegalArgumentException("Meta Graph request must target https://" + GRAPH_HOST);
        }
        return uri;
    }

    /**
     * Same belt-and-braces check as {@link #requireGraphUri}, for the one call that targets a different
     * host: a Reels/Stories {@code upload_url} is server-supplied (Meta's own {@code upload_phase=start}
     * answer), but it still carries the Page token, so it is validated before use exactly as a hand-built
     * Graph URI is.
     */
    static URI requireUploadUri(URI uri) {
        String host = uri.getHost();
        if (!"https".equalsIgnoreCase(uri.getScheme())
                || host == null || !UPLOAD_HOST.equalsIgnoreCase(host)) {
            throw new IllegalArgumentException("Meta upload request must target https://" + UPLOAD_HOST);
        }
        return uri;
    }


    /**
     * Parses a JSON body read as text. Read as text on purpose: this codebase's HTTP converters are
     * Jackson 3, which cannot produce a Jackson 2 {@code JsonNode}, so asking the template for one fails
     * at runtime against a real server even though a mocked template returns whatever it is told.
     */
    static JsonNode parseJson(String body) {
        if (body == null || body.isBlank()) {
            return null;
        }
        try {
            return JSON.readTree(body);
        } catch (java.io.IOException e) {
            throw new IllegalStateException("Response was not JSON: " + e.getMessage(), e);
        }
    }
}
