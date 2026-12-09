package com.conductor.integration.connector.youtube;

import com.conductor.integration.ConnectorHttp;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.UriComponentsBuilder;

import java.net.URI;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Set;
import java.util.Locale;
import java.net.URISyntaxException;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Every YouTube Data API call the YouTube connector makes, behind one seam so {@code YouTubeConnector}
 * is unit-testable against a stub. Anti-corruption layer: Data API vocabulary (resource {@code part}s,
 * the {@code items[].snippet} envelope, the resumable-upload {@code Content-Range} dance) stops here —
 * the connector above only ever sees the records declared on this class.
 *
 * <p><b>Failure classification is the caller's, and this client preserves it.</b> Spring's
 * {@link RestTemplate} throws {@code HttpClientErrorException} for a 4xx and
 * {@code HttpServerErrorException} for a 5xx, and nothing here catches either: the connector maps 4xx
 * to a permanent {@code ActionResult.error} and lets 5xx/IO failures propagate as the transient signal
 * {@code ActionConnector} defines. Swallowing a status here would erase that distinction.
 *
 * <p>API references:
 * <ul>
 *   <li>https://developers.google.com/youtube/v3/docs/channels/list</li>
 *   <li>https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol</li>
 *   <li>https://developers.google.com/youtube/v3/docs/videos/update</li>
 * </ul>
 */
public class YouTubeDataClient {

    private static final Logger log = LoggerFactory.getLogger(YouTubeDataClient.class);

    static final String API_BASE = "https://www.googleapis.com/youtube/v3";
    static final String UPLOAD_BASE = "https://www.googleapis.com/upload/youtube/v3";
    static final String ANALYTICS_BASE = "https://youtubeanalytics.googleapis.com/v2";

    /** {@code startDate} floor for an analytics report when the caller has no better one. */
    private static final String ANALYTICS_EPOCH_START = "2000-01-01";

    private static final DateTimeFormatter ANALYTICS_DATE =
            DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ROOT).withZone(ZoneOffset.UTC);
    /** The canonical watch URL a published video is reachable at. */
    public static final String WATCH_URL_PREFIX = "https://www.youtube.com/watch?v=";

    /**
     * Per-request deadline. Well above {@link ConnectorHttp#DEFAULT_TIMEOUT}, because one request here can
     * be a multi-megabyte upload chunk on a slow uplink rather than a JSON round trip. It bounds a single
     * chunk, not the upload: the whole transfer runs under the connector's own invocation timeout.
     */
    static final Duration REQUEST_TIMEOUT = Duration.ofMinutes(5);

    private final RestTemplate restTemplate;

    /**
     * Serializes request bodies with nulls intact. Load-bearing for {@link #updateVideoStatus}: clearing a
     * scheduled publish requires {@code "publishAt": null} to actually be on the wire — an omitted field
     * leaves the scheduled publish standing, and the video goes live at a time a human just cancelled.
     */
    private final ObjectMapper objectMapper = new ObjectMapper()
            .setSerializationInclusion(JsonInclude.Include.ALWAYS);

    public YouTubeDataClient() {
        this(ConnectorHttp.restTemplate(REQUEST_TIMEOUT));
    }

    public YouTubeDataClient(RestTemplate restTemplate) {
        this.restTemplate = restTemplate;
    }

    /** One YouTube channel owned by the authorizing identity. */
    public record Channel(String id, String title) {}

    /**
     * The {@code snippet} + {@code status} a video is created with. The three trailing fields are
     * {@code null}, not {@code false}, when a caller names none of them — YouTube's own defaults
     * ({@code notifySubscribers} defaults to true, the other two are simply omitted from {@code status})
     * stand untouched rather than being overridden by an explicit false. The four-argument constructor
     * covers every caller that predates these options.
     */
    public record VideoMetadata(String title, String description, String privacyStatus, Instant publishAt,
                                Boolean notifySubscribers, Boolean madeForKids, Boolean containsSyntheticMedia) {

        public VideoMetadata(String title, String description, String privacyStatus, Instant publishAt) {
            this(title, description, privacyStatus, publishAt, null, null, null);
        }
    }

    /**
     * What the platform said about one uploaded chunk: either it wants more bytes from
     * {@code nextOffset}, or the upload is done and the video exists under {@code videoId}.
     */
    public record ChunkOutcome(boolean complete, long nextOffset, String videoId) {

        public static ChunkOutcome incomplete(long nextOffset) {
            return new ChunkOutcome(false, nextOffset, null);
        }

        public static ChunkOutcome completed(String videoId) {
            return new ChunkOutcome(true, -1, videoId);
        }
    }

    /** A video as YouTube currently holds it — the read-back the confirmation poller asks for. */
    public record VideoStatus(String id, String title, String privacyStatus, Instant publishAt) {

        public boolean isPublic() {
            return "public".equalsIgnoreCase(privacyStatus);
        }
    }

    /**
     * The channels owned by the authorizing identity ({@code channels.list?part=snippet&mine=true}).
     * A Google account with no YouTube channel — never created one, or consented as a Brand Account
     * that has none — gets an empty list rather than an error.
     */
    public List<Channel> listMyChannels(String accessToken) {
        URI uri = UriComponentsBuilder.fromUriString(API_BASE + "/channels")
                .queryParam("part", "snippet")
                .queryParam("mine", "true")
                .build().toUri();
        ResponseEntity<ChannelListResponse> response = restTemplate.exchange(uri, HttpMethod.GET,
                new HttpEntity<>(bearer(accessToken)), ChannelListResponse.class);
        ChannelListResponse body = response.getBody();
        if (body == null || body.items() == null) {
            return List.of();
        }
        return body.items().stream()
                .map(item -> new Channel(item.id(), item.snippet() != null ? item.snippet().title() : null))
                .toList();
    }

    /**
     * Opens a resumable upload session and returns the session URI the chunks are then PUT to. YouTube has
     * no pull-from-URL, so this is the only way in: the bytes travel through us.
     *
     * <p>{@code X-Upload-Content-Length} is declared up front so the platform can reject an over-quota or
     * over-size upload before a single byte of video is sent.
     *
     * @param contentLength total size of the video object, in bytes
     * @return the session URI, which is the resumable upload's identity across attempts
     */
    public String initiateResumableUpload(String accessToken, VideoMetadata metadata, long contentLength,
                                          String contentType) {
        UriComponentsBuilder uriBuilder = UriComponentsBuilder.fromUriString(UPLOAD_BASE + "/videos")
                .queryParam("uploadType", "resumable")
                .queryParam("part", "snippet,status");
        if (metadata.notifySubscribers() != null) {
            // YouTube defaults this to true; only send it when the caller actually named a choice.
            uriBuilder.queryParam("notifySubscribers", metadata.notifySubscribers());
        }
        URI uri = uriBuilder.build().toUri();

        HttpHeaders headers = bearer(accessToken);
        headers.setContentType(MediaType.APPLICATION_JSON);
        headers.set("X-Upload-Content-Length", Long.toString(contentLength));
        if (contentType != null && !contentType.isBlank()) {
            headers.set("X-Upload-Content-Type", contentType);
        }

        Map<String, Object> snippet = new LinkedHashMap<>();
        snippet.put("title", metadata.title());
        snippet.put("description", metadata.description());
        Map<String, Object> status = new LinkedHashMap<>();
        status.put("privacyStatus", metadata.privacyStatus());
        status.put("publishAt", metadata.publishAt() == null ? null : metadata.publishAt().toString());
        if (metadata.madeForKids() != null) {
            status.put("selfDeclaredMadeForKids", metadata.madeForKids());
        }
        if (metadata.containsSyntheticMedia() != null) {
            status.put("containsSyntheticMedia", metadata.containsSyntheticMedia());
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("snippet", snippet);
        body.put("status", status);

        ResponseEntity<String> response = restTemplate.exchange(uri, HttpMethod.POST,
                new HttpEntity<>(toJson(body), headers), String.class);
        URI location = response.getHeaders().getLocation();
        if (location == null) {
            // Transient by the ActionConnector contract: without a session URI there is nothing to resume,
            // so the next attempt starts a fresh session rather than dead-lettering the upload.
            throw new IllegalStateException("YouTube accepted the upload request but returned no resumable "
                    + "session Location header");
        }
        return location.toString();
    }

    /**
     * Sends one chunk of the video into an open session. The chunk must start exactly where the platform's
     * last committed byte ended, which is why {@link ChunkOutcome#nextOffset()} — read back from the
     * response's {@code Range}, the platform's own account of what it holds — is what the caller
     * checkpoints, rather than its own arithmetic.
     *
     * @param chunk  buffer holding the chunk; only the first {@code length} bytes are sent
     * @param offset byte offset of this chunk within the whole object
     * @param totalBytes size of the whole object
     */
    public ChunkOutcome uploadChunk(String accessToken, String sessionUri, byte[] chunk, int length,
                                    long offset, long totalBytes) {
        HttpHeaders headers = bearer(accessToken);
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);
        headers.set("Content-Range", "bytes " + offset + "-" + (offset + length - 1) + "/" + totalBytes);
        // Only a short final chunk is copied; a full chunk is sent straight out of the caller's buffer.
        byte[] payload = length == chunk.length ? chunk : java.util.Arrays.copyOf(chunk, length);

        ResponseEntity<String> response = restTemplate.exchange(requireGoogleUploadUri(sessionUri),
                HttpMethod.PUT, new HttpEntity<>(payload, headers), String.class);

        if (response.getStatusCode().is2xxSuccessful()) {
            String videoId = readString(response.getBody(), "id");
            if (videoId == null) {
                throw new IllegalStateException("YouTube completed the upload but returned no video id");
            }
            return ChunkOutcome.completed(videoId);
        }
        return ChunkOutcome.incomplete(committedOffset(response.getHeaders().getFirst("Range"), offset + length));
    }

    /**
     * The video as YouTube currently holds it, or {@code null} when it holds no such video (deleted, or
     * never owned by this channel). {@code videos.list?part=snippet,status}.
     */
    public VideoStatus getVideo(String accessToken, String videoId) {
        URI uri = UriComponentsBuilder.fromUriString(API_BASE + "/videos")
                .queryParam("part", "snippet,status")
                .queryParam("id", videoId)
                .build().toUri();
        ResponseEntity<String> response = restTemplate.exchange(uri, HttpMethod.GET,
                new HttpEntity<>(bearer(accessToken)), String.class);
        JsonNode items = parse(response.getBody()).path("items");
        if (!items.isArray() || items.isEmpty()) {
            return null;
        }
        return toVideoStatus(items.get(0));
    }

    /** A channel's public totals; any field is null when YouTube hides it (hiddenSubscriberCount) or omits it. */
    public record ChannelStatistics(Long subscribers, Long videos, Long views) {}

    /**
     * The authorizing identity's channel totals ({@code channels.list?part=statistics}), one quota unit. With a
     * {@code channelId} it reads that channel (a connection may own several); otherwise {@code mine=true}.
     * Null when the account has no channel.
     */
    public ChannelStatistics getChannelStatistics(String accessToken, String channelId) {
        UriComponentsBuilder builder = UriComponentsBuilder.fromUriString(API_BASE + "/channels")
                .queryParam("part", "statistics");
        if (channelId != null && !channelId.isBlank()) {
            builder.queryParam("id", channelId);
        } else {
            builder.queryParam("mine", "true");
        }
        ResponseEntity<String> response = restTemplate.exchange(builder.build().toUri(), HttpMethod.GET,
                new HttpEntity<>(bearer(accessToken)), String.class);
        JsonNode items = parse(response.getBody()).path("items");
        if (!items.isArray() || items.isEmpty()) {
            return null;
        }
        JsonNode stats = items.get(0).path("statistics");
        boolean hidden = stats.path("hiddenSubscriberCount").asBoolean(false);
        return new ChannelStatistics(hidden ? null : count(stats, "subscriberCount"),
                count(stats, "videoCount"), count(stats, "viewCount"));
    }

    /** A video's public counters; {@code unavailable} when the channel no longer holds it. */
    public record VideoStatistics(String id, Long views, Long likes, Long comments, boolean unavailable) {}

    /**
     * The statistics of up to fifty videos in one call — {@code videos.list?part=statistics}, one quota
     * unit regardless of how many ids it carries. An id the response omits is a video the channel no longer
     * holds, recorded as {@code unavailable}.
     */
    public List<VideoStatistics> listVideoStatistics(String accessToken, List<String> videoIds) {
        if (videoIds == null || videoIds.isEmpty()) {
            return List.of();
        }
        URI uri = UriComponentsBuilder.fromUriString(API_BASE + "/videos")
                .queryParam("part", "statistics")
                .queryParam("id", String.join(",", videoIds))
                .build().toUri();
        ResponseEntity<String> response = restTemplate.exchange(uri, HttpMethod.GET,
                new HttpEntity<>(bearer(accessToken)), String.class);
        JsonNode items = parse(response.getBody()).path("items");
        java.util.Map<String, JsonNode> byId = new java.util.HashMap<>();
        if (items.isArray()) {
            items.forEach(item -> byId.put(item.path("id").asText(), item.path("statistics")));
        }
        List<VideoStatistics> result = new java.util.ArrayList<>();
        for (String id : videoIds) {
            JsonNode stats = byId.get(id);
            if (stats == null) {
                result.add(new VideoStatistics(id, null, null, null, true));
                continue;
            }
            result.add(new VideoStatistics(id, count(stats, "viewCount"), count(stats, "likeCount"),
                    count(stats, "commentCount"), false));
        }
        return result;
    }

    /**
     * One video's retention numbers from the Analytics API, or all-null with {@code forbidden} when the
     * report could not be read for this channel. {@code watchTimeSeconds} is derived from
     * {@code estimatedMinutesWatched} (the report's own unit) by the caller, not here, since rounding is a
     * once-per-row concern the caller already owns for the entity column.
     */
    public record VideoAnalytics(String id, Double estimatedMinutesWatched, Double averageViewDurationSeconds,
                                 Double averageViewPercentage, boolean forbidden, Double engagedViews) {

        public VideoAnalytics(String id, Double estimatedMinutesWatched, Double averageViewDurationSeconds,
                              Double averageViewPercentage, boolean forbidden) {
            this(id, estimatedMinutesWatched, averageViewDurationSeconds, averageViewPercentage, forbidden, null);
        }
    }

    /**
     * Reads watch time and retention for up to fifty videos in one {@code reports} call
     * ({@code dimensions=video}, filtered to the given ids) — {@code startDate} defaults to
     * {@value #ANALYTICS_EPOCH_START} when the caller has no better bound (e.g. no publish date to start
     * from), {@code endDate} is always today.
     *
     * <p>The Analytics API is a separate, newer-scoped surface from the Data API {@link #listVideoStatistics}
     * reads — a connection that predates {@code yt-analytics.readonly} gets a 403 here while the Data API
     * counts keep working. That 403 (and any other 4xx: an unrecognized video id, a malformed filter) is
     * caught rather than thrown, so the caller can keep the counts it already has and fall back to nulls
     * for retention — never failing the whole metrics batch over the newer, narrower scope. A 5xx/IO
     * failure still propagates, same as every other read in this class.
     *
     * <p>One optional addition, degrading to null without costing the rest: {@code engagedViews} rides
     * the same report (a 400 retries the report without it).
     */
    public List<VideoAnalytics> listVideoAnalytics(String accessToken, List<String> videoIds, Instant startDate) {
        if (videoIds == null || videoIds.isEmpty()) {
            return List.of();
        }
        String start = startDate != null ? ANALYTICS_DATE.format(startDate) : ANALYTICS_EPOCH_START;
        String end = ANALYTICS_DATE.format(Instant.now());
        String baseMetrics = "views,likes,comments,shares,estimatedMinutesWatched,"
                + "averageViewDuration,averageViewPercentage";
        List<VideoAnalytics> report;
        try {
            report = fetchAnalyticsReport(accessToken, videoIds, start, end, baseMetrics + ",engagedViews");
        } catch (HttpClientErrorException withEngaged) {
            if (withEngaged.getStatusCode().value() == 403) {
                return forbiddenAnalytics(videoIds, withEngaged);
            }
            // engagedViews refused (or any other 400): the report that always worked is the one that counts.
            try {
                report = fetchAnalyticsReport(accessToken, videoIds, start, end, baseMetrics);
            } catch (HttpClientErrorException e) {
                return forbiddenAnalytics(videoIds, e);
            }
        }
        return report;
    }

    /** One audience cell: share of a video's viewers in an age group and gender (YouTube's {@code viewerPercentage}). */
    public record AgeGender(String ageGroup, String gender, double pct) {
    }

    /** One country's view count for a video. */
    public record CountryViews(String country, long views) {
    }

    /** A video's audience: age/gender split plus its top countries by views. */
    public record VideoAudience(List<AgeGender> ageGender, List<CountryViews> countries) {
    }

    /**
     * Reads one video's audience from the Analytics API: the age/gender viewer split and the top ten
     * countries by views. Two reports, lifetime window. Rows with no viewers (0% or 0 views) are dropped.
     * Returns null when nothing is left (a video too small for YouTube to report demographics). Unlike {@link #listVideoAnalytics}, 4xx errors propagate so
     * the caller can tell a missing scope (403) from an empty audience.
     */
    public VideoAudience listVideoAudience(String accessToken, String videoId) {
        String end = ANALYTICS_DATE.format(Instant.now());
        JsonNode ageReport = fetchAudienceReport(accessToken, videoId, end, "ageGroup,gender", "viewerPercentage",
                null, null);
        JsonNode countryReport = fetchAudienceReport(accessToken, videoId, end, "country", "views", "-views", 10);
        List<AgeGender> ageGender = new ArrayList<>();
        List<CountryViews> countries = new ArrayList<>();
        Map<String, Integer> age = columnIndex(ageReport);
        JsonNode ageRows = ageReport.path("rows");
        if (ageRows.isArray() && age.containsKey("ageGroup") && age.containsKey("gender")
                && age.containsKey("viewerPercentage")) {
            for (JsonNode row : ageRows) {
                Double pct = numericColumn(row, age.get("viewerPercentage"));
                String group = row.path(age.get("ageGroup")).asText(null);
                String gender = row.path(age.get("gender")).asText(null);
                if (pct != null && pct > 0 && group != null && gender != null) {
                    ageGender.add(new AgeGender(group, gender, pct));
                }
            }
        }
        Map<String, Integer> geo = columnIndex(countryReport);
        JsonNode countryRows = countryReport.path("rows");
        if (countryRows.isArray() && geo.containsKey("country") && geo.containsKey("views")) {
            for (JsonNode row : countryRows) {
                Double views = numericColumn(row, geo.get("views"));
                String country = row.path(geo.get("country")).asText(null);
                // YouTube lists countries with 0 views (seen live on Rexipe's Shorts); a "0 views" row
                // tells a reader nothing, so it is dropped like an empty report.
                if (views != null && Math.round(views) > 0 && country != null) {
                    countries.add(new CountryViews(country, Math.round(views)));
                }
            }
        }
        if (ageGender.isEmpty() && countries.isEmpty()) {
            return null;
        }
        return new VideoAudience(List.copyOf(ageGender), List.copyOf(countries));
    }

    private JsonNode fetchAudienceReport(String accessToken, String videoId, String end, String dimensions,
                                         String metrics, String sort, Integer maxResults) {
        UriComponentsBuilder builder = UriComponentsBuilder.fromUriString(ANALYTICS_BASE + "/reports")
                .queryParam("ids", "channel==MINE")
                .queryParam("startDate", ANALYTICS_EPOCH_START)
                .queryParam("endDate", end)
                .queryParam("dimensions", dimensions)
                .queryParam("filters", "video==" + videoId)
                .queryParam("metrics", metrics);
        if (sort != null) {
            builder.queryParam("sort", sort);
        }
        if (maxResults != null) {
            builder.queryParam("maxResults", maxResults);
        }
        ResponseEntity<String> response = restTemplate.exchange(builder.build().toUri(), HttpMethod.GET,
                new HttpEntity<>(bearer(accessToken)), String.class);
        return parse(response.getBody());
    }

    private static Map<String, Integer> columnIndex(JsonNode report) {
        Map<String, Integer> index = new java.util.HashMap<>();
        JsonNode headers = report.path("columnHeaders");
        if (headers.isArray()) {
            for (int i = 0; i < headers.size(); i++) {
                String name = headers.get(i).path("name").asText(null);
                if (name != null) {
                    index.put(name, i);
                }
            }
        }
        return index;
    }

    private List<VideoAnalytics> forbiddenAnalytics(List<String> videoIds, HttpClientErrorException e) {
        boolean forbidden = e.getStatusCode().value() == 403;
        log.debug("YouTube analytics unavailable for {} video(s): {} {}", videoIds.size(),
                e.getStatusCode().value(), e.getResponseBodyAsString());
        return videoIds.stream().map(id -> new VideoAnalytics(id, null, null, null, forbidden)).toList();
    }

    private List<VideoAnalytics> fetchAnalyticsReport(String accessToken, List<String> videoIds, String start,
                                                      String end, String metrics) {
        URI uri = UriComponentsBuilder.fromUriString(ANALYTICS_BASE + "/reports")
                .queryParam("ids", "channel==MINE")
                .queryParam("startDate", start)
                .queryParam("endDate", end)
                .queryParam("dimensions", "video")
                .queryParam("filters", "video==" + String.join(",", videoIds))
                .queryParam("metrics", metrics)
                .build().toUri();
        ResponseEntity<String> response = restTemplate.exchange(uri, HttpMethod.GET,
                new HttpEntity<>(bearer(accessToken)), String.class);
        return parseAnalyticsReport(response.getBody());
    }

    private List<VideoAnalytics> parseAnalyticsReport(String json) {
        JsonNode body = parse(json);
        JsonNode headers = body.path("columnHeaders");
        JsonNode rows = body.path("rows");
        if (!headers.isArray() || !rows.isArray()) {
            return List.of();
        }
        List<String> columns = new ArrayList<>();
        headers.forEach(header -> columns.add(header.path("name").asText(null)));
        int videoIdx = columns.indexOf("video");
        int minutesIdx = columns.indexOf("estimatedMinutesWatched");
        int durationIdx = columns.indexOf("averageViewDuration");
        int percentIdx = columns.indexOf("averageViewPercentage");
        int engagedIdx = columns.indexOf("engagedViews");
        List<VideoAnalytics> result = new ArrayList<>();
        for (JsonNode row : rows) {
            if (!row.isArray() || videoIdx < 0 || videoIdx >= row.size()) {
                continue;
            }
            String id = row.get(videoIdx).asText(null);
            if (id == null) {
                continue;
            }
            result.add(new VideoAnalytics(id,
                    numericColumn(row, minutesIdx), numericColumn(row, durationIdx),
                    numericColumn(row, percentIdx), false, numericColumn(row, engagedIdx)));
        }
        return result;
    }

    private static Double numericColumn(JsonNode row, int index) {
        if (index < 0 || index >= row.size()) {
            return null;
        }
        JsonNode value = row.get(index);
        return value.isNumber() ? value.asDouble() : null;
    }

    private static Long count(JsonNode stats, String field) {
        JsonNode node = stats.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return null;
        }
        try {
            return Long.parseLong(node.asText());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * Rewrites a video's {@code status} part. {@code publishAt} is always sent — as an explicit JSON null
     * when {@code publishAt} is null — because omitting it leaves an existing scheduled publish standing.
     * That is exactly the difference between a revoked upload and one that quietly goes public at the time
     * a human just cancelled.
     */
    public VideoStatus updateVideoStatus(String accessToken, String videoId, String privacyStatus,
                                         Instant publishAt) {
        URI uri = UriComponentsBuilder.fromUriString(API_BASE + "/videos")
                .queryParam("part", "status")
                .build().toUri();
        HttpHeaders headers = bearer(accessToken);
        headers.setContentType(MediaType.APPLICATION_JSON);

        Map<String, Object> status = new LinkedHashMap<>();
        status.put("privacyStatus", privacyStatus);
        status.put("publishAt", publishAt == null ? null : publishAt.toString());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", videoId);
        body.put("status", status);

        ResponseEntity<String> response = restTemplate.exchange(uri, HttpMethod.PUT,
                new HttpEntity<>(toJson(body), headers), String.class);
        JsonNode video = parse(response.getBody());
        return video.hasNonNull("id") ? toVideoStatus(video)
                : new VideoStatus(videoId, null, privacyStatus, publishAt);
    }

    /**
     * Adds an already-uploaded video to one playlist — {@code playlistItems.insert?part=snippet}. Called
     * once per {@code playlist_ids} entry after a publish succeeds; the caller treats a failure here as a
     * warning rather than a failed publish, so this simply lets whatever {@link RestTemplate} throws
     * propagate rather than classifying it itself.
     */
    public void addToPlaylist(String accessToken, String playlistId, String videoId) {
        URI uri = UriComponentsBuilder.fromUriString(API_BASE + "/playlistItems")
                .queryParam("part", "snippet")
                .build().toUri();
        HttpHeaders headers = bearer(accessToken);
        headers.setContentType(MediaType.APPLICATION_JSON);

        Map<String, Object> resourceId = new LinkedHashMap<>();
        resourceId.put("kind", "youtube#video");
        resourceId.put("videoId", videoId);
        Map<String, Object> snippet = new LinkedHashMap<>();
        snippet.put("playlistId", playlistId);
        snippet.put("resourceId", resourceId);
        Map<String, Object> body = Map.of("snippet", snippet);

        restTemplate.exchange(uri, HttpMethod.POST, new HttpEntity<>(toJson(body), headers), String.class);
    }

    /**
     * Sets a video's custom thumbnail — {@code thumbnails.set?videoId=...} with the image bytes as the
     * request body. YouTube refuses this on an unverified channel, which the caller treats as a warning
     * rather than a failed publish, so — like {@link #addToPlaylist} — this does not classify the failure
     * itself.
     */
    public void setThumbnail(String accessToken, String videoId, byte[] imageBytes, String contentType) {
        URI uri = UriComponentsBuilder.fromUriString(UPLOAD_BASE + "/thumbnails/set")
                .queryParam("videoId", videoId)
                .build().toUri();
        HttpHeaders headers = bearer(accessToken);
        headers.setContentType(contentType != null && !contentType.isBlank()
                ? MediaType.parseMediaType(contentType) : MediaType.IMAGE_JPEG);
        headers.setContentLength(imageBytes.length);

        restTemplate.exchange(uri, HttpMethod.POST, new HttpEntity<>(imageBytes, headers), String.class);
    }

    // ---- internals ------------------------------------------------------------------------------

    /**
     * The last byte the platform says it holds, plus one. {@code Range: bytes=0-262143} means 262144 bytes
     * are committed. A session that reports no range at all has committed nothing beyond what we just sent,
     * so the caller's own arithmetic stands in.
     */
    private long committedOffset(String rangeHeader, long fallback) {
        if (rangeHeader == null) {
            return fallback;
        }
        int dash = rangeHeader.lastIndexOf('-');
        if (dash < 0) {
            return fallback;
        }
        try {
            return Long.parseLong(rangeHeader.substring(dash + 1).trim()) + 1;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private VideoStatus toVideoStatus(JsonNode video) {
        JsonNode status = video.path("status");
        String publishAt = status.path("publishAt").asText(null);
        return new VideoStatus(
                video.path("id").asText(null),
                video.path("snippet").path("title").asText(null),
                status.path("privacyStatus").asText(null),
                publishAt == null || publishAt.isBlank() ? null : Instant.parse(publishAt));
    }

    private String readString(String json, String field) {
        JsonNode value = parse(json).path(field);
        return value.isMissingNode() || value.isNull() ? null : value.asText();
    }

    private JsonNode parse(String json) {
        if (json == null || json.isBlank()) {
            return objectMapper.createObjectNode();
        }
        try {
            return objectMapper.readTree(json);
        } catch (Exception e) {
            throw new IllegalStateException("YouTube returned a response that is not JSON", e);
        }
    }

    private String toJson(Map<String, Object> body) {
        try {
            return objectMapper.writeValueAsString(body);
        } catch (Exception e) {
            throw new IllegalStateException("Could not serialize the YouTube request body", e);
        }
    }

    private HttpHeaders bearer(String accessToken) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(accessToken);
        return headers;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ChannelListResponse(@JsonProperty("items") List<ChannelItem> items) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ChannelItem(@JsonProperty("id") String id,
                       @JsonProperty("snippet") ChannelSnippet snippet) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ChannelSnippet(@JsonProperty("title") String title) {}

    /**
     * Hosts a resumable upload session may legitimately live on. Google returns the session URI in the
     * {@code Location} header of the initiate call, and it is checkpointed to {@code resume_checkpoint} so a
     * retried invocation can resume — which means it re-enters this client from persisted state rather than
     * straight off the wire.
     */
    private static final Set<String> UPLOAD_HOSTS =
            Set.of("www.googleapis.com", "googleapis.com", "upload.googleapis.com");

    /**
     * Validates a resumable session URI before anything is sent to it.
     *
     * <p>This request carries the video bytes AND an {@code Authorization: Bearer} header. The session URI
     * reaches us through a stored checkpoint, so treating it as trusted would mean that anything able to
     * influence that stored value could redirect an OAuth access token to a host of its choosing — a
     * server-side request forgery with credential exfiltration as the payload, not merely an unwanted
     * outbound call. Restricting the scheme and host keeps the token on Google's upload endpoints.
     */
    static URI requireGoogleUploadUri(String sessionUri) {
        URI parsed;
        try {
            parsed = new URI(sessionUri);
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException("YouTube upload session URI is not a valid URI", e);
        }
        String host = parsed.getHost() == null ? null : parsed.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equalsIgnoreCase(parsed.getScheme()) || parsed.getUserInfo() != null
                || host == null || !UPLOAD_HOSTS.contains(host)) {
            // Deliberately does not echo the URI: it is attacker-influenced in the case this guards against.
            throw new IllegalArgumentException(
                    "YouTube upload session URI must be an https Google upload endpoint");
        }
        // Rebuild from the matched CONSTANT rather than from the parsed value, so the authority the request
        // actually goes to is a literal from UPLOAD_HOSTS and cannot be anything the stored checkpoint says.
        String trustedHost = UPLOAD_HOSTS.stream().filter(host::equals).findFirst().orElseThrow();
        StringBuilder rebuilt = new StringBuilder("https://").append(trustedHost);
        if (parsed.getRawPath() != null) {
            rebuilt.append(parsed.getRawPath());
        }
        if (parsed.getRawQuery() != null) {
            rebuilt.append('?').append(parsed.getRawQuery());
        }
        return URI.create(rebuilt.toString());
    }

}
