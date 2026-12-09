package com.conductor.integration.connector.tiktok;

import java.util.Map;
import com.fasterxml.jackson.databind.JsonNode;
import com.conductor.integration.ConnectorHttp;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestTemplate;

import java.io.InputStream;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Every TikTok Content Posting API call the TikTok connector makes, behind one seam so
 * {@code TikTokConnector} is unit-testable against a stub. Anti-corruption layer: TikTok's
 * vocabulary (the {@code data}/{@code error} envelope, {@code max_video_post_duration_sec},
 * {@code publicaly_available_post_id}) stops here — the connector above only sees the records
 * declared on this class.
 *
 * <h2>The envelope decides, not the status code</h2>
 * TikTok answers HTTP 200 for business failures too — an unaudited app, a creator over their daily
 * post limit, a privacy level the account does not offer — carrying the real outcome in the
 * {@code error} envelope. Every call here therefore reads {@code error.code} and treats anything but
 * {@code ok} as a failure, regardless of the status line.
 *
 * <h2>Failures are classified, because the caller's contract depends on it</h2>
 * {@link TikTokApiException} carries {@link TikTokApiException#isTransient()}. That flag is what lets
 * {@code TikTokPublishAction} honour {@code ActionConnector}'s contract: a transient failure is
 * rethrown (the framework retries it), a permanent one becomes an {@code ActionResult.error} (the
 * framework dead-letters it immediately instead of burning attempts on a request TikTok has already
 * rejected as invalid).
 *
 * <p>API reference: https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info
 */
public class TikTokClient {

    private static final Logger log = LoggerFactory.getLogger(TikTokClient.class);

    static final String API_BASE = "https://open.tiktokapis.com/v2";
    static final String CREATOR_INFO_PATH = "/post/publish/creator_info/query/";
    static final String VIDEO_INIT_PATH = "/post/publish/video/init/";
    static final String STATUS_FETCH_PATH = "/post/publish/status/fetch/";

    /**
     * The <b>only</b> source this connector ever declares. TikTok's other source, {@code PULL_FROM_URL},
     * requires the app to have verified ownership of the domain the media is served from; Conductor's
     * media lives on {@code storage.googleapis.com}, which TikTok rejects as
     * {@code url_ownership_unverified}. A signed URL does not help — the ownership check is on the host,
     * not on reachability.
     */
    static final String SOURCE_FILE_UPLOAD = "FILE_UPLOAD";

    /**
     * The only source a <b>photo</b> post can declare: TikTok's content-init endpoint has no chunked upload
     * for images, so a photo post must hand over URLs and let TikTok fetch them.
     *
     * <p>That makes the domain-verification requirement described above a hard prerequisite for photo posts
     * specifically — the bucket's public host has to be registered as a verified URL prefix in the TikTok
     * developer portal, or every photo post fails with {@code url_ownership_unverified}. Video posts are
     * unaffected: they still upload their bytes.
     */
    static final String SOURCE_PULL_FROM_URL = "PULL_FROM_URL";

    static final String CONTENT_INIT_PATH = "/post/publish/content/init/";
    static final String MEDIA_TYPE_PHOTO = "PHOTO";
    static final String POST_MODE_DIRECT_POST = "DIRECT_POST";
    /** Photo-post mode that lands in the creator's inbox as a draft instead of publishing. */
    static final String POST_MODE_MEDIA_UPLOAD = "MEDIA_UPLOAD";
    /** Video upload that lands in the creator's inbox as a draft: no post_info, the creator finishes in the app. */
    static final String INBOX_VIDEO_INIT_PATH = "/post/publish/inbox/video/init/";
    /**
     * TikTok's refusal of a Direct Post from an app that has not passed its audit, to an account that is
     * not private. The inbox upload carries no such restriction, which is what makes it the pre-audit path.
     */
    public static final String ERROR_UNAUDITED_PRIVATE_ONLY = "unaudited_client_can_only_post_to_private_accounts";

    /** TikTok's error code when the media host has not been verified for this app. */
    public static final String ERROR_URL_OWNERSHIP_UNVERIFIED = "url_ownership_unverified";

    /** Smallest chunk TikTok accepts for a multi-chunk upload: 5 MB. */
    public static final long MIN_CHUNK_BYTES = 5L * 1024 * 1024;
    /** Largest chunk TikTok accepts: 64 MB. */
    public static final long MAX_CHUNK_BYTES = 64L * 1024 * 1024;
    /** Most images TikTok accepts in one photo post. */
    public static final int MAX_PHOTOS = 35;

    /** Most chunks TikTok accepts for one upload. */
    public static final int MAX_CHUNK_COUNT = 1000;
    /** TikTok's video file ceiling: 4 GB. */
    public static final long MAX_VIDEO_BYTES = 4L * 1024 * 1024 * 1024;

    /**
     * Chunk size aimed for when the file is big enough to need more than one. Deliberately well inside
     * the 5–64 MB window rather than at either edge: a small chunk means a resumed upload re-sends less
     * work, and only a file large enough to blow the 1000-chunk cap pushes it up.
     */
    static final long TARGET_CHUNK_BYTES = 10L * 1024 * 1024;

    /** TikTok signals success with {@code error.code == "ok"}, not with the HTTP status alone. */
    private static final com.fasterxml.jackson.databind.ObjectMapper JSON =
            new com.fasterxml.jackson.databind.ObjectMapper();
    private static final String ERROR_CODE_OK = "ok";

    /** Publish status TikTok reports once the post is live. */
    public static final String STATUS_PUBLISH_COMPLETE = "PUBLISH_COMPLETE";
    /** Terminal status of an inbox upload: the draft is in the creator's inbox, waiting on them. */
    public static final String STATUS_SENT_TO_INBOX = "SEND_TO_USER_INBOX";
    /** Publish status TikTok reports when it has given up on the post. */
    public static final String STATUS_FAILED = "FAILED";
    /** TikTok is still fetching a photo post's images (PULL_FROM_URL). */
    public static final String STATUS_PROCESSING_DOWNLOAD = "PROCESSING_DOWNLOAD";

    /**
     * TikTok error codes that mean "try again later" rather than "this request is wrong". Deliberately a
     * short allowlist: everything else is treated as permanent, because retrying a request TikTok has
     * already rejected as invalid only burns the invocation's attempts.
     */
    private static final Set<String> TRANSIENT_ERROR_CODES = Set.of(
            "rate_limit_exceeded", "internal_error", "server_error", "internal_server_error");

    /**
     * A chunk PUT can carry tens of megabytes, so this client cannot live inside the 8-second default
     * every request/response connector shares. The per-request bound still exists — it is just sized for
     * a chunk transfer rather than a JSON round trip.
     */
    static final Duration HTTP_TIMEOUT = Duration.ofMinutes(5);

    private final RestTemplate restTemplate;

    public TikTokClient() {
        this(ConnectorHttp.restTemplate(HTTP_TIMEOUT));
    }

    public TikTokClient(RestTemplate restTemplate) {
        this.restTemplate = restTemplate;
    }

    /**
     * A TikTok API failure, with the platform's own error code and whether retrying could plausibly
     * change the answer. Extends {@link IllegalStateException} so callers that only care that the call
     * failed (the connect flow) keep working unchanged.
     */
    public static class TikTokApiException extends IllegalStateException {

        private final String code;
        private final boolean transientFailure;

        public TikTokApiException(String message, String code, boolean transientFailure) {
            super(message);
            this.code = code;
            this.transientFailure = transientFailure;
        }

        public String code() {
            return code;
        }

        /** True when retrying the same request could succeed (rate limit, TikTok-side 5xx). */
        public boolean isTransient() {
            return transientFailure;
        }
    }

    /**
     * The creator profile behind an access token, as of connect time. {@code privacyLevelOptions}
     * is the exact set of visibility values this creator's account allows, and
     * {@code maxVideoPostDurationSec} is their per-account cap on video length — both are
     * per-creator, so they are read once at connect and cached on the connection rather than
     * assumed to be the same for everyone.
     */
    public record CreatorInfo(String nickname, String username, List<String> privacyLevelOptions,
                              Integer maxVideoPostDurationSec,
                              boolean commentDisabled, boolean duetDisabled, boolean stitchDisabled,
                              String avatarUrl, boolean canPost, String cannotPostReason) {

        /** A creator who can post and has every interaction available, as connect-time callers saw them. */
        public CreatorInfo(String nickname, String username, List<String> privacyLevelOptions,
                           Integer maxVideoPostDurationSec) {
            this(nickname, username, privacyLevelOptions, maxVideoPostDurationSec,
                    false, false, false, null, true, null);
        }
    }

    /**
     * creator_info error codes that mean this creator cannot post right now, as opposed to the request being
     * wrong: TikTok's anti-spam holds ({@code spam_risk_*}) and the app's active-user cap. The creator page
     * stops on these rather than letting someone consent to a post that cannot go out.
     */
    static boolean isCannotPostCode(String code) {
        if (code == null) {
            return false;
        }
        String lower = code.toLowerCase(Locale.ROOT);
        return lower.startsWith("spam_risk") || lower.equals("reached_active_user_cap");
    }

    private static String cannotPostReason(String code) {
        return switch (code.toLowerCase(Locale.ROOT)) {
            case "reached_active_user_cap" ->
                    "TikTok has reached this app's daily limit of posting users — try again tomorrow";
            case "spam_risk_too_many_posts" ->
                    "This TikTok account has reached its daily post limit — try again tomorrow";
            case "spam_risk_user_banned_from_posting" -> "TikTok has banned this account from posting";
            default -> "TikTok will not let this account post right now (" + code + ")";
        };
    }

    /**
     * Everything TikTok needs to know about the post itself, independent of how the bytes arrive.
     *
     * <p>{@code isAigc} and {@code videoCoverTimestampMs} are {@code null}, not {@code false}/{@code 0},
     * when the caller named neither: TikTok defaults the cover to the first frame and leaves the
     * AI-generated-content label alone, and sending an explicit {@code false}/{@code 0} is not the same
     * thing as never asking.
     */
    public record VideoPostInfo(String title, String privacyLevel, boolean disableComment,
                                boolean disableDuet, boolean disableStitch,
                                boolean brandContentToggle, boolean brandOrganicToggle,
                                Boolean isAigc, Long videoCoverTimestampMs) {}

    /**
     * A photo post's settings. Two text fields rather than one — TikTok caps the title at 90 characters and
     * the description at 4000 — and no duet/stitch toggles, which are video-only concepts.
     *
     * <p>{@code autoAddMusic} is {@code null} rather than {@code false} when the caller named nothing, for
     * the same reason {@link VideoPostInfo#isAigc()} is: TikTok's own default should stand untouched.
     */
    public record PhotoPostInfo(String title, String description, String privacyLevel,
                                boolean disableComment, boolean brandContentToggle,
                                boolean brandOrganicToggle, Boolean autoAddMusic) {}

    /**
     * How one file is cut up for {@link #SOURCE_FILE_UPLOAD}. TikTok's rule is not "ceil": the chunk
     * count is the <em>floor</em> of {@code videoSize / chunkSize}, and the remainder rides along on the
     * final chunk, which is therefore the only one allowed to exceed {@code chunkSize}.
     */
    public record ChunkPlan(long videoSize, long chunkSize, int totalChunkCount) {

        /** First byte (inclusive) of chunk {@code index}, 0-based. */
        public long chunkOffset(int index) {
            return index * chunkSize;
        }

        /** Byte length of chunk {@code index} — the last chunk absorbs whatever the division left over. */
        public long chunkLength(int index) {
            long offset = chunkOffset(index);
            return index == totalChunkCount - 1 ? videoSize - offset : chunkSize;
        }
    }

    /** What {@code video/init} hands back: the id the publish is tracked under, and where bytes go. */
    public record UploadSession(String publishId, String uploadUrl) {}

    /**
     * One reading of {@code status/fetch}. {@code downloadedBytes}/{@code uploadedBytes} are TikTok's own
     * progress counters and {@code logId} is its request id (quote it to TikTok support); all three are
     * nullable because TikTok omits them freely.
     */
    public record PublishStatus(String status, String postId, String shareUrl, String failReason,
                                Long downloadedBytes, Long uploadedBytes, String logId) {

        /** A reading with no progress counters or log id. */
        public PublishStatus(String status, String postId, String shareUrl, String failReason) {
            this(status, postId, shareUrl, failReason, null, null, null);
        }

        public boolean complete() {
            return STATUS_PUBLISH_COMPLETE.equalsIgnoreCase(status);
        }

        public boolean sentToInbox() {
            return STATUS_SENT_TO_INBOX.equalsIgnoreCase(status);
        }

        public boolean failed() {
            return STATUS_FAILED.equalsIgnoreCase(status);
        }
    }

    /**
     * Cuts {@code videoSize} into chunks TikTok will accept: every chunk within the 5–64 MB window and
     * no more than {@link #MAX_CHUNK_COUNT} of them.
     *
     * <p>The chunk size is the target, grown only far enough to keep the count inside the cap (at the
     * 4 GB ceiling that never binds: 4 GB / 10 MB is 410 chunks). TikTok floors the chunk count, so a
     * file smaller than <em>two</em> chunks would be declared as one chunk with a {@code chunk_size}
     * smaller than {@code video_size}, which TikTok rejects as "The chunk size is invalid" (seen live
     * on a 13.6 MB file). Such a file, as long as it fits the 64 MB single-chunk ceiling, goes as one
     * whole-file chunk with {@code chunk_size == video_size}, which is what TikTok prescribes for it.
     * A resumed upload does not call this again: it keeps the plan stored in its checkpoint.
     */
    public static ChunkPlan planChunks(long videoSize) {
        if (videoSize <= 0) {
            throw new IllegalArgumentException("Video size must be positive, got " + videoSize);
        }
        if (videoSize > MAX_VIDEO_BYTES) {
            throw new IllegalArgumentException("Video is " + videoSize + " bytes, over TikTok's "
                    + MAX_VIDEO_BYTES + "-byte ceiling");
        }
        long chunkSize = Math.max(TARGET_CHUNK_BYTES, ceilDiv(videoSize, MAX_CHUNK_COUNT));
        chunkSize = Math.min(Math.max(chunkSize, MIN_CHUNK_BYTES), MAX_CHUNK_BYTES);
        // Under two chunks the floored count would be 1 with a chunk_size below video_size: send it whole.
        if (videoSize < 2 * chunkSize && videoSize <= MAX_CHUNK_BYTES) {
            return new ChunkPlan(videoSize, videoSize, 1);
        }
        int totalChunkCount = (int) Math.max(1, videoSize / chunkSize);
        return new ChunkPlan(videoSize, chunkSize, totalChunkCount);
    }

    private static long ceilDiv(long value, long divisor) {
        return (value + divisor - 1) / divisor;
    }

    /**
     * Queries the creator profile for the authorizing account. TikTok answers HTTP 200 even for
     * business failures (an unaudited app, a creator over their daily post limit), carrying the real
     * outcome in the {@code error} envelope — so the envelope, not the status code, decides here.
     */
    public CreatorInfo queryCreatorInfo(String accessToken) {
        ResponseEntity<CreatorInfoResponse> response = restTemplate.exchange(
                URI.create(API_BASE + CREATOR_INFO_PATH), HttpMethod.POST,
                new HttpEntity<>(jsonHeaders(accessToken)), CreatorInfoResponse.class);

        CreatorInfoResponse body = response.getBody();
        ErrorEnvelope error = body != null ? body.error() : null;
        // A creator who cannot post is an answer, not a failure: the caller shows the reason.
        if (error != null && isCannotPostCode(error.code())) {
            CreatorInfoData partial = body.data();
            return new CreatorInfo(partial == null ? null : partial.creatorNickname(),
                    partial == null ? null : partial.creatorUsername(), List.of(), null,
                    false, false, false, partial == null ? null : partial.creatorAvatarUrl(),
                    false, cannotPostReason(error.code()));
        }
        requireOk("creator_info query", error);
        if (body == null || body.data() == null) {
            throw new TikTokApiException("TikTok creator_info query returned no creator data", null, false);
        }
        CreatorInfoData data = body.data();
        return new CreatorInfo(data.creatorNickname(), data.creatorUsername(),
                data.privacyLevelOptions() != null ? List.copyOf(data.privacyLevelOptions()) : List.of(),
                data.maxVideoPostDurationSec(),
                Boolean.TRUE.equals(data.commentDisabled()), Boolean.TRUE.equals(data.duetDisabled()),
                Boolean.TRUE.equals(data.stitchDisabled()), data.creatorAvatarUrl(), true, null);
    }

    /**
     * Opens a chunked {@link #SOURCE_FILE_UPLOAD} publish. The {@code source_info} this sends is the
     * single place the upload strategy is chosen, and it names {@code FILE_UPLOAD} unconditionally —
     * there is no branch that could pick {@code PULL_FROM_URL}.
     */
    public UploadSession initFileUpload(String accessToken, VideoPostInfo postInfo, ChunkPlan plan) {
        VideoInitRequest request = new VideoInitRequest(
                new PostInfoPayload(postInfo.title(), postInfo.privacyLevel(), postInfo.disableComment(),
                        postInfo.disableDuet(), postInfo.disableStitch(),
                        postInfo.brandContentToggle(), postInfo.brandOrganicToggle(),
                        postInfo.isAigc(), postInfo.videoCoverTimestampMs()),
                new SourceInfoPayload(SOURCE_FILE_UPLOAD, plan.videoSize(), plan.chunkSize(),
                        plan.totalChunkCount()));

        ResponseEntity<VideoInitResponse> response = exchangeClassifying("video init", () ->
                restTemplate.exchange(URI.create(API_BASE + VIDEO_INIT_PATH), HttpMethod.POST,
                        new HttpEntity<>(request, jsonHeaders(accessToken)), VideoInitResponse.class));

        VideoInitResponse body = response.getBody();
        requireOk("video init", body != null ? body.error() : null);
        if (body == null || body.data() == null
                || body.data().publishId() == null || body.data().publishId().isBlank()
                || body.data().uploadUrl() == null || body.data().uploadUrl().isBlank()) {
            throw new TikTokApiException("TikTok video init returned no publish_id/upload_url", null, false);
        }
        return new UploadSession(body.data().publishId(), body.data().uploadUrl());
    }

    /**
     * Opens (and, being DIRECT_POST, immediately queues) a photo post: up to 35 images TikTok fetches
     * itself, with the first as the cover.
     *
     * <p>Unlike a video post there is nothing to upload afterwards — the returned {@code publish_id} goes
     * straight to {@link #fetchPublishStatus}. A photo post also carries <b>two</b> pieces of text where a
     * video carries one: a short {@code title} and a longer {@code description}.
     */
    public String initPhotoPost(String accessToken, PhotoPostInfo postInfo, List<String> photoUrls,
                                int photoCoverIndex) {
        return initPhotoPost(accessToken, postInfo, photoUrls, photoCoverIndex, POST_MODE_DIRECT_POST);
    }

    /**
     * Opens a video upload that lands in the creator's TikTok inbox as a draft rather than publishing:
     * no caption or privacy level travels (the creator sets those in the app), only the upload plan. The
     * bytes go up exactly as for a direct post, and {@link #fetchPublishStatus} reports
     * {@link #STATUS_SENT_TO_INBOX} once the draft is there. This is the path an app that has not passed
     * TikTok's audit can use against any account, private or not.
     */
    public UploadSession initInboxUpload(String accessToken, ChunkPlan plan) {
        InboxInitRequest request = new InboxInitRequest(
                new SourceInfoPayload(SOURCE_FILE_UPLOAD, plan.videoSize(), plan.chunkSize(),
                        plan.totalChunkCount()));

        ResponseEntity<VideoInitResponse> response = exchangeClassifying("inbox video init", () ->
                restTemplate.exchange(URI.create(API_BASE + INBOX_VIDEO_INIT_PATH), HttpMethod.POST,
                        new HttpEntity<>(request, jsonHeaders(accessToken)), VideoInitResponse.class));

        VideoInitResponse body = response.getBody();
        requireOk("inbox video init", body != null ? body.error() : null);
        if (body == null || body.data() == null
                || body.data().publishId() == null || body.data().publishId().isBlank()
                || body.data().uploadUrl() == null || body.data().uploadUrl().isBlank()) {
            throw new TikTokApiException("TikTok inbox video init returned no publish_id/upload_url", null, false);
        }
        return new UploadSession(body.data().publishId(), body.data().uploadUrl());
    }

    /** {@link #initPhotoPost(String, PhotoPostInfo, List, int)} with the post mode chosen by the caller. */
    public String initPhotoPost(String accessToken, PhotoPostInfo postInfo, List<String> photoUrls,
                                int photoCoverIndex, String postMode) {
        if (photoUrls == null || photoUrls.isEmpty()) {
            throw new TikTokApiException("A TikTok photo post needs at least one image", null, false);
        }
        PhotoInitRequest request = new PhotoInitRequest(
                new PhotoPostInfoPayload(postInfo.title(), postInfo.description(), postInfo.privacyLevel(),
                        postInfo.disableComment(), postInfo.brandContentToggle(),
                        postInfo.brandOrganicToggle(), postInfo.autoAddMusic()),
                new PhotoSourceInfoPayload(SOURCE_PULL_FROM_URL, photoCoverIndex, List.copyOf(photoUrls)),
                postMode,
                MEDIA_TYPE_PHOTO);

        ResponseEntity<VideoInitResponse> response = exchangeClassifying("photo init", () ->
                restTemplate.exchange(URI.create(API_BASE + CONTENT_INIT_PATH), HttpMethod.POST,
                        new HttpEntity<>(request, jsonHeaders(accessToken)), VideoInitResponse.class));

        VideoInitResponse body = response.getBody();
        requireOk("photo init", body != null ? body.error() : null);
        if (body == null || body.data() == null
                || body.data().publishId() == null || body.data().publishId().isBlank()) {
            throw new TikTokApiException("TikTok photo init returned no publish_id", null, false);
        }
        return body.data().publishId();
    }

    /**
     * PUTs one chunk to the session's upload URL, streaming {@code chunk} straight through rather than
     * reading it into a byte array — the whole point of chunking a file that may be gigabytes.
     *
     * @param firstByte  offset of this chunk's first byte within the whole file
     * @param chunkLength number of bytes this chunk carries
     * @param totalBytes  size of the whole file, for the {@code Content-Range} denominator
     */
    public void uploadChunk(String uploadUrl, InputStream chunk, long chunkLength, long firstByte,
                            long totalBytes, String contentType) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.parseMediaType(
                contentType == null || contentType.isBlank() ? "video/mp4" : contentType));
        headers.setContentLength(chunkLength);
        headers.set(HttpHeaders.CONTENT_RANGE,
                "bytes " + firstByte + "-" + (firstByte + chunkLength - 1) + "/" + totalBytes);

        exchangeClassifying("chunk upload", () -> restTemplate.exchange(URI.create(uploadUrl), HttpMethod.PUT,
                new HttpEntity<>(new ChunkResource(chunk, chunkLength), headers), Void.class));
    }

    /** Reads where a publish has got to. Terminal states are {@code PUBLISH_COMPLETE} and {@code FAILED}. */
    /** A video's public counters; {@code unavailable} when TikTok no longer returns it. */
    public record VideoMetrics(String id, Long views, Long likes, Long comments, Long shares, boolean unavailable) {}

    /**
     * The counters of up to twenty videos in one call — {@code POST /v2/video/query/}. Needs the
     * {@code video.list} scope, which connections made before it was requested do not carry; those answer
     * with a scope error the caller reports as setup required.
     */
    public List<VideoMetrics> queryVideoMetrics(String accessToken, List<String> videoIds) {
        if (videoIds == null || videoIds.isEmpty()) {
            return List.of();
        }
        URI uri = URI.create(API_BASE + "/video/query/?fields=id,view_count,like_count,comment_count,share_count");
        Map<String, Object> body = Map.of("filters", Map.of("video_ids", videoIds));
        ResponseEntity<String> response = exchangeClassifying("video query", () ->
                restTemplate.exchange(uri, HttpMethod.POST, new HttpEntity<>(body, jsonHeaders(accessToken)),
                        String.class));
        JsonNode root = parseJson(response.getBody());
        JsonNode error = root == null ? null : root.get("error");
        if (error != null && error.hasNonNull("code") && !"ok".equals(error.path("code").asText())) {
            throw new TikTokApiException("TikTok video query failed: " + error.path("message").asText(),
                    error.path("code").asText(), false);
        }
        Map<String, JsonNode> byId = new java.util.HashMap<>();
        JsonNode videos = root == null ? null : root.path("data").path("videos");
        if (videos != null && videos.isArray()) {
            videos.forEach(v -> byId.put(v.path("id").asText(), v));
        }
        List<VideoMetrics> result = new java.util.ArrayList<>();
        for (String id : videoIds) {
            JsonNode v = byId.get(id);
            if (v == null) {
                result.add(new VideoMetrics(id, null, null, null, null, true));
                continue;
            }
            result.add(new VideoMetrics(id, longOrNull(v, "view_count"), longOrNull(v, "like_count"),
                    longOrNull(v, "comment_count"), longOrNull(v, "share_count"), false));
        }
        return result;
    }

    /** The connected creator's account totals; each may be null when TikTok omits it, and null is never read as zero. */
    public record UserStats(Long followerCount, Long videoCount, Long likesCount) {}

    /**
     * {@code GET /v2/user/info/?fields=follower_count,video_count,likes_count}. All three fields need the
     * {@code user.info.stats} scope, which Conductor requests for Sandbox
     * and, once approved, for Production (see {@code TikTokConnector#oauthScopes(String)}); without the grant TikTok answers with
     * {@code scope_not_authorized}, surfaced as a {@link TikTokApiException} the caller reports as setup required.
     */
    public UserStats queryUserStats(String accessToken) {
        URI uri = URI.create(API_BASE + "/user/info/?fields=follower_count,video_count,likes_count");
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(accessToken);
        ResponseEntity<String> response = exchangeClassifying("user info", () ->
                restTemplate.exchange(uri, HttpMethod.GET, new HttpEntity<>(headers), String.class));
        JsonNode root = parseJson(response.getBody());
        JsonNode error = root == null ? null : root.get("error");
        if (error != null && error.hasNonNull("code") && !"ok".equals(error.path("code").asText())) {
            throw new TikTokApiException("TikTok user info failed: " + error.path("message").asText(),
                    error.path("code").asText(), false);
        }
        JsonNode user = root == null ? null : root.path("data").path("user");
        return new UserStats(user == null ? null : longOrNull(user, "follower_count"),
                user == null ? null : longOrNull(user, "video_count"),
                user == null ? null : longOrNull(user, "likes_count"));
    }

    private static Long longOrNull(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isNumber() ? value.asLong() : null;
    }

    public PublishStatus fetchPublishStatus(String accessToken, String publishId) {
        ResponseEntity<PublishStatusResponse> response = exchangeClassifying("status fetch", () ->
                restTemplate.exchange(URI.create(API_BASE + STATUS_FETCH_PATH), HttpMethod.POST,
                        new HttpEntity<>(new StatusFetchRequest(publishId), jsonHeaders(accessToken)),
                        PublishStatusResponse.class));

        PublishStatusResponse body = response.getBody();
        requireOk("status fetch", body != null ? body.error() : null);
        if (body == null || body.data() == null) {
            throw new TikTokApiException("TikTok status fetch returned no publish status", null, false);
        }
        PublishStatusData data = body.data();
        return new PublishStatus(data.status(), firstPostId(data), data.shareUrl(), data.failReason(),
                data.downloadedBytes(), data.uploadedBytes(), body.error() != null ? body.error().logId() : null);
    }

    private static String firstPostId(PublishStatusData data) {
        List<String> ids = data.publiclyAvailablePostId() != null && !data.publiclyAvailablePostId().isEmpty()
                ? data.publiclyAvailablePostId()
                : data.publicalyAvailablePostId();
        return ids == null || ids.isEmpty() ? null : ids.get(0);
    }

    private HttpHeaders jsonHeaders(String accessToken) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(accessToken);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }

    /**
     * Turns a non-2xx status into a classified {@link TikTokApiException}. 4xx means the request itself
     * is wrong, so it is permanent — except 408/429, which are the two 4xx codes that say "later", not
     * "no". Anything else (5xx) stays transient. Network-level failures are not caught at all: they
     * surface as {@code RestClientException}, which the caller already treats as transient.
     */
    private <T> ResponseEntity<T> exchangeClassifying(String operation, java.util.function.Supplier<ResponseEntity<T>> call) {
        try {
            return call.get();
        } catch (HttpStatusCodeException e) {
            HttpStatusCode status = e.getStatusCode();
            boolean retryable = !status.is4xxClientError() || status.value() == 408 || status.value() == 429;
            String body = e.getResponseBodyAsString();
            // TikTok puts its real verdict in the body ({"error":{"code":"url_ownership_unverified"}}) and
            // the HTTP status is just 403. Callers branch on that code — the pre-audit inbox fallback, the
            // verified-URL-prefix explanation — so it must be the exception's code, not the status line.
            String code = errorCodeIn(body);
            throw new TikTokApiException("TikTok " + operation + " failed with HTTP " + status.value()
                    + ": " + truncate(body), code != null ? code : "http_" + status.value(), retryable);
        }
    }

    /** The {@code error.code} of a TikTok error body, or null when the body is not one. */
    private String errorCodeIn(String body) {
        if (body == null || body.isBlank()) {
            return null;
        }
        try {
            JsonNode code = parseJson(body).path("error").path("code");
            return code.isTextual() && !code.asText().isBlank() && !ERROR_CODE_OK.equalsIgnoreCase(code.asText())
                    ? code.asText() : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static String truncate(String body) {
        if (body == null) {
            return "";
        }
        return body.length() <= 500 ? body : body.substring(0, 500) + "...";
    }

    /**
     * The single gate every response passes through: a non-{@code ok} error code is a failure even
     * though TikTok returned HTTP 200 alongside it.
     */
    private static void requireOk(String operation, ErrorEnvelope error) {
        if (error != null) {
            // TikTok support asks for the log_id when a post goes missing, and it is on every response.
            // Status polls repeat every few seconds and already have a line of their own, so they stay at debug.
            String line = "TikTok {} responded: code={} log_id={} message={}";
            if ("status fetch".equals(operation)) {
                log.debug(line, operation, error.code(), error.logId(), error.message());
            } else {
                log.info(line, operation, error.code(), error.logId(), error.message());
            }
        }
        if (error == null || error.code() == null || ERROR_CODE_OK.equalsIgnoreCase(error.code())) {
            return;
        }
        String code = error.code();
        boolean retryable = TRANSIENT_ERROR_CODES.contains(code.toLowerCase(Locale.ROOT));
        throw new TikTokApiException("TikTok " + operation + " failed: " + code
                + (error.message() != null && !error.message().isBlank() ? " (" + error.message() + ")" : ""),
                code, retryable);
    }

    /**
     * Streams a chunk without letting the HTTP layer measure it by draining it first —
     * {@code InputStreamResource} inherits a {@code contentLength()} that reads the whole stream to
     * count bytes, which would consume the very bytes about to be sent.
     */
    private static final class ChunkResource extends InputStreamResource {

        private final long length;

        private ChunkResource(InputStream inputStream, long length) {
            super(inputStream);
            this.length = length;
        }

        @Override
        public long contentLength() {
            return length;
        }
    }

    // ---- wire shapes ----

    record InboxInitRequest(@JsonProperty("source_info") SourceInfoPayload sourceInfo) {}

    record VideoInitRequest(@JsonProperty("post_info") PostInfoPayload postInfo,
                            @JsonProperty("source_info") SourceInfoPayload sourceInfo) {}

    record PostInfoPayload(@JsonProperty("title") String title,
                           @JsonProperty("privacy_level") String privacyLevel,
                           @JsonProperty("disable_comment") boolean disableComment,
                           @JsonProperty("disable_duet") boolean disableDuet,
                           @JsonProperty("disable_stitch") boolean disableStitch,
                           @JsonProperty("brand_content_toggle") boolean brandContentToggle,
                           @JsonProperty("brand_organic_toggle") boolean brandOrganicToggle,
                           @JsonInclude(JsonInclude.Include.NON_NULL)
                           @JsonProperty("is_aigc") Boolean isAigc,
                           @JsonInclude(JsonInclude.Include.NON_NULL)
                           @JsonProperty("video_cover_timestamp_ms") Long videoCoverTimestampMs) {}

    record SourceInfoPayload(@JsonProperty("source") String source,
                             @JsonProperty("video_size") long videoSize,
                             @JsonProperty("chunk_size") long chunkSize,
                             @JsonProperty("total_chunk_count") int totalChunkCount) {}

    record PhotoInitRequest(@JsonProperty("post_info") PhotoPostInfoPayload postInfo,
                            @JsonProperty("source_info") PhotoSourceInfoPayload sourceInfo,
                            @JsonProperty("post_mode") String postMode,
                            @JsonProperty("media_type") String mediaType) {}

    record PhotoPostInfoPayload(@JsonProperty("title") String title,
                                @JsonProperty("description") String description,
                                @JsonProperty("privacy_level") String privacyLevel,
                                @JsonProperty("disable_comment") boolean disableComment,
                                @JsonProperty("brand_content_toggle") boolean brandContentToggle,
                                @JsonProperty("brand_organic_toggle") boolean brandOrganicToggle,
                                @JsonInclude(JsonInclude.Include.NON_NULL)
                                @JsonProperty("auto_add_music") Boolean autoAddMusic) {}

    record PhotoSourceInfoPayload(@JsonProperty("source") String source,
                                  @JsonProperty("photo_cover_index") int photoCoverIndex,
                                  @JsonProperty("photo_images") List<String> photoImages) {}

    record StatusFetchRequest(@JsonProperty("publish_id") String publishId) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record VideoInitResponse(@JsonProperty("data") VideoInitData data,
                             @JsonProperty("error") ErrorEnvelope error) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record VideoInitData(@JsonProperty("publish_id") String publishId,
                         @JsonProperty("upload_url") String uploadUrl) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record PublishStatusResponse(@JsonProperty("data") PublishStatusData data,
                                 @JsonProperty("error") ErrorEnvelope error) {}

    /**
     * {@code publicaly_available_post_id} is TikTok's own spelling in the published API; the corrected
     * spelling is read too so a future fix on their side does not silently drop the post id.
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    record PublishStatusData(@JsonProperty("status") String status,
                             @JsonProperty("fail_reason") String failReason,
                             @JsonProperty("share_url") String shareUrl,
                             @JsonProperty("downloaded_bytes") Long downloadedBytes,
                             @JsonProperty("uploaded_bytes") Long uploadedBytes,
                             @JsonProperty("publicaly_available_post_id") List<String> publicalyAvailablePostId,
                             @JsonProperty("publicly_available_post_id") List<String> publiclyAvailablePostId) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record CreatorInfoResponse(@JsonProperty("data") CreatorInfoData data,
                               @JsonProperty("error") ErrorEnvelope error) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record CreatorInfoData(@JsonProperty("creator_nickname") String creatorNickname,
                           @JsonProperty("creator_username") String creatorUsername,
                           @JsonProperty("privacy_level_options") List<String> privacyLevelOptions,
                           @JsonProperty("max_video_post_duration_sec") Integer maxVideoPostDurationSec,
                           @JsonProperty("comment_disabled") Boolean commentDisabled,
                           @JsonProperty("duet_disabled") Boolean duetDisabled,
                           @JsonProperty("stitch_disabled") Boolean stitchDisabled,
                           @JsonProperty("creator_avatar_url") String creatorAvatarUrl) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ErrorEnvelope(@JsonProperty("code") String code,
                         @JsonProperty("message") String message,
                         @JsonProperty("log_id") String logId) {}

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
