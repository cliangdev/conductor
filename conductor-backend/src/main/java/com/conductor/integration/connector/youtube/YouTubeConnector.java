package com.conductor.integration.connector.youtube;

import com.conductor.integration.ActionConnector;
import com.conductor.integration.ActionResult;
import com.conductor.integration.ChannelMetricPoint;
import com.conductor.integration.ChannelMetricsSource;
import com.conductor.integration.ChannelMetricsSourceException;
import com.conductor.integration.MetricChannel;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorCategory;
import com.conductor.integration.ConnectorConfigField;
import com.conductor.integration.ConnectorMetadata;
import com.conductor.integration.ConnectorSpec;
import com.conductor.integration.FieldType;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.connector.youtube.YouTubePublishAction.AssetMediaLocator;
import com.conductor.integration.connector.youtube.YouTubePublishAction.AssetThumbnailLocator;
import com.conductor.integration.connector.youtube.YouTubePublishAction.InvocationCheckpoints;
import com.conductor.integration.connector.youtube.YouTubePublishAction.UploadCheckpoints;
import com.conductor.repository.AssetRepository;
import com.conductor.repository.PostPublishTargetRepository;
import com.conductor.service.ActionInvocationService;
import com.conductor.service.StorageService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * YouTube publishing connector: uploads videos to one YouTube channel.
 *
 * <p>A Google-backed {@link OAuth2Connector} that inherits Google's <i>flow</i> and owns its <i>client</i>.
 * It does not re-declare the flow: {@code accounts.google.com} consent, {@code oauth2.googleapis.com}
 * token exchange, and {@code access_type=offline}+{@code prompt=consent} (which is what yields the
 * refresh token an upload weeks later depends on) all come from {@link OAuth2Connector}, so a change
 * to Google's shared flow reaches this connector without an edit. What it does override is
 * {@link #oauthScopes()}, {@link #clientIdProperty()}, {@link #clientSecretProperty()} and
 * {@link #appOwnership()}.
 *
 * <p><b>The client is Conductor's own, like Meta and TikTok.</b> {@link #appOwnership()} is
 * {@link OAuth2Connector.AppOwnership#DEPLOYMENT_ONLY} and the credentials are
 * {@code YOUTUBE_OAUTH_CLIENT_ID}/{@code YOUTUBE_OAUTH_CLIENT_SECRET}: one Google Cloud project that
 * Conductor registers once, and every workspace authorizes its own channel through it. Deliberately
 * <i>not</i> the {@code GOOGLE_OAUTH_*} client that GSC and GCP Billing share, so YouTube's OAuth
 * verification and API audit stay separate from theirs and neither can hold up the other. Why one
 * Conductor-owned project rather than a project per workspace:
 * <ul>
 *   <li><b>The upload lock is per API project.</b> Google forces videos uploaded through an unaudited
 *       API project (one created after 28 July 2020) to private, so a workspace-owned project would
 *       each need its own YouTube API audit. One Conductor project needs one audit, and one
 *       sensitive-scope OAuth verification, for every workspace.</li>
 *   <li><b>YouTube Developer Policies III.D.1.c</b> require exactly one API project per API client, so
 *       the one client maps to the one project that is audited.</li>
 *   <li><b>The old quota argument is stale.</b> Since 2025-12, {@code videos.insert} costs about one
 *       unit, and since 2026-06 it draws on its own bucket of 100 uploads per day per project, which
 *       the audit can raise. Sharing a project no longer means draining a general quota.</li>
 * </ul>
 * Because the connector is {@code DEPLOYMENT_ONLY}, {@code OAuthFlowService.oauthCallbackUri} gives it
 * the branded {@code OAUTH_CALLBACK_BASE_URL} callback ({@code https://conductor.rexipe.io/api/v1/oauth/callback}
 * in production), a domain Conductor can verify for Google's consent screen, unlike the backend's
 * {@code run.app} host. A project can store no app of its own for this connector.
 *
 * <p><b>Post-callback completion.</b> The shared {@code OAuthFlowService} only swaps a code for a
 * token; the channel identity has to be read afterwards, which is what
 * {@link #completeAuthorization(String)} does — {@code channels.list?part=snippet&mine=true}. The
 * returned {@link YouTubeAuthorization} splits the results the way they must be persisted:
 * {@link YouTubeAuthorization#accessToken()} goes through {@code ConnectionService.storeTokens}
 * (per-connection DEK envelope encryption), while {@link YouTubeAuthorization#config()} carries only
 * the non-secret channel id and title — config is plaintext JSON and never holds a credential.
 *
 * <p>Deliberately <b>not</b> {@code singleInstance}: {@code mine=true} resolves the single channel the
 * consenting identity owns, so a project that publishes to several channels connects each one
 * separately (consenting as that channel's Brand Account), one connection per channel.
 *
 * <p><b>Launch gates that silently degrade behavior.</b> None of these surface as an API error at
 * connect time, so they have to be checked against the Google Cloud project before anyone relies on
 * this connector:
 * <ul>
 *   <li><b>Unaudited API project locks uploads to private.</b> Until the API project passes YouTube's
 *       compliance audit, every video it uploads is forced to {@code private} and stays there
 *       regardless of the requested {@code privacyStatus}. That silently breaks {@code publishAt}:
 *       the scheduled publish never flips the video public, and the upload call still returns 200.</li>
 *   <li><b>{@code youtube.upload} is a sensitive scope.</b> It requires Google OAuth verification of
 *       the app; until that passes, the consent screen is capped at 100 test users, so anyone outside
 *       that list cannot connect at all. {@code youtube.readonly} is sensitive as well; the Cloud Console
 *       lists {@code yt-analytics.readonly} as non-sensitive (checked 2026-10-05). That scope only gates
 *       the retention half of {@link #getVideoStatistics}: a connection made before this scope was added
 *       still reads its Data API view/like/comment counts, it just can't reach the Analytics API for
 *       watch time until reconnected.</li>
 *   <li><b>Quota.</b> The default YouTube Data API allocation is roughly 100 uploads/day (an upload
 *       costs ~1600 units against a 10,000-unit/day default), and exceeding it fails the upload
 *       rather than queueing it.</li>
 * </ul>
 *
 * <h2>Actions</h2>
 * <ul>
 *   <li>{@code publish_video} — the resumable, checkpointed upload, in {@link YouTubePublishAction}.</li>
 *   <li>{@code unpublish_video} — re-privatizes an upload and clears its {@code publishAt}, which is how
 *       {@code NativeHandoffService} takes back a scheduled post. It strands the video harmlessly rather
 *       than destroying something a human may still want.</li>
 *   <li>{@code get_video_status} — the read-back the native lane's confirmation poller uses to tell a
 *       scheduled publish that actually fired from one still sitting private.</li>
 * </ul>
 *
 * <p>Failure classification is centralized in {@link #invoke}: a 4xx comes back as a permanent
 * {@link ActionResult#error}, while a 5xx or IO failure propagates as the transient signal that earns a
 * retry — and, for an upload, a retry that resumes from its checkpoint.
 */
@Component
@Profile("!local")
public class YouTubeConnector implements OAuth2Connector, ActionConnector, ChannelMetricsSource {

    private static final Logger log = LoggerFactory.getLogger(YouTubeConnector.class);

    static final String CONFIG_CHANNEL_ID = "channelId";
    static final String CONFIG_CHANNEL_TITLE = "channelTitle";

    private static final String ACTION_PUBLISH_VIDEO = "publish_video";
    private static final String ACTION_UNPUBLISH_VIDEO = "unpublish_video";
    private static final String ACTION_GET_VIDEO_STATUS = "get_video_status";
    private static final String ACTION_GET_VIDEO_STATISTICS = "get_video_statistics";

    /** Privacy a revoked upload is parked at, and the default a publish is created with. */
    private static final String PRIVATE = "private";

    /**
     * How long the framework waits for one {@link #invoke}. Two hours, against a 10-second default that
     * exists for webhook-shaped calls: this connector streams the whole video through the backend, so its
     * deadline has to cover a multi-gigabyte transfer on an unremarkable uplink. An attempt that runs past
     * it is dead-lettered without a retry (a timeout is terminal-ambiguous), which is precisely why the
     * upload checkpoints as it goes rather than relying on the deadline being generous enough.
     */
    static final Duration INVOCATION_TIMEOUT = Duration.ofHours(2);

    private final YouTubeDataClient dataClient;
    private final YouTubePublishAction publishAction;

    @Autowired
    public YouTubeConnector(AssetRepository assetRepository,
                            StorageService storageService,
                            PostPublishTargetRepository targetRepository,
                            ObjectProvider<ActionInvocationService> actionInvocations,
                            ObjectMapper objectMapper) {
        this.dataClient = new YouTubeDataClient();
        // ObjectProvider, not the service itself: ActionInvocationService reaches every ActionConnector
        // through the registry, so injecting it eagerly here would close a bean cycle.
        this.publishAction = new YouTubePublishAction(dataClient,
                new AssetMediaLocator(assetRepository, storageService,
                        com.conductor.integration.ConnectorHttp.restTemplate(YouTubeDataClient.REQUEST_TIMEOUT)),
                new InvocationCheckpoints(actionInvocations::getObject, targetRepository, objectMapper),
                new AssetThumbnailLocator(assetRepository, storageService));
    }

    YouTubeConnector(YouTubeDataClient dataClient) {
        this(dataClient, new YouTubePublishAction(dataClient, input -> null, UploadCheckpoints.none()));
    }

    YouTubeConnector(YouTubeDataClient dataClient, YouTubePublishAction publishAction) {
        this.dataClient = dataClient;
        this.publishAction = publishAction;
    }

    /**
     * Everything the OAuth callback needs to persist. {@code accessToken} is a credential and belongs
     * in the encrypted token slot; {@code config} holds only non-secret channel identifiers.
     */
    public record YouTubeAuthorization(String accessToken, Map<String, Object> config) {}

    @Override
    public String getId() { return "youtube"; }

    @Override
    public ConnectorMetadata getMetadata() {
        return new ConnectorMetadata("youtube", "YouTube", ConnectorCategory.MARKETING,
                "Publish videos to a YouTube channel", "YT");
    }

    @Override
    public ConnectorSpec getSpec() {
        // singleInstance=false: a project may connect several channels, each as its own connection.
        return ConnectorSpec.oauth2(false, List.of(
            ConnectorConfigField.generated(CONFIG_CHANNEL_ID, "Channel ID",
                "YouTube channel resolved from the connected Google account", FieldType.STRING),
            ConnectorConfigField.generated(CONFIG_CHANNEL_TITLE, "Channel name",
                "Display name of the connected YouTube channel", FieldType.STRING)
        ));
    }

    /**
     * {@code youtube.upload} to publish, {@code youtube.readonly} to resolve the channel identity and
     * to read back a published video, {@code yt-analytics.readonly} to read watch time and retention for
     * the {@code post_metrics} feed ({@link #getVideoStatistics}), and {@code youtube.force-ssl} for the
     * two writes the first two don't permit: {@code videos.update} ({@code unpublish_video}, which is how
     * Unschedule keeps a cancelled video from going public at its {@code publishAt}) and
     * {@code playlistItems.insert} (the {@code playlistIds} option). Google's reference accepts only
     * {@code youtube}, {@code youtube.force-ssl} or {@code youtubepartner} for those two, and
     * {@code force-ssl} is the narrowest. It also covers upload and read, so {@code youtube.upload} and
     * {@code youtube.readonly} are likely redundant now; they stay until a connection holding only
     * {@code force-ssl} + analytics is shown to resolve its channel. All but {@code yt-analytics.readonly}
     * are sensitive (Cloud Console, 2026-10-05); none is restricted, so no CASA assessment.
     */
    @Override
    public List<String> oauthScopes() {
        return List.of(
                "https://www.googleapis.com/auth/youtube.upload",
                "https://www.googleapis.com/auth/youtube.readonly",
                "https://www.googleapis.com/auth/yt-analytics.readonly",
                "https://www.googleapis.com/auth/youtube.force-ssl");
    }

    /** Conductor's own Google client for YouTube, not the {@code GOOGLE_OAUTH_CLIENT_ID} GSC and GCP Billing share. */
    @Override
    public String clientIdProperty() {
        return "YOUTUBE_OAUTH_CLIENT_ID";
    }

    /** Secret half of {@link #clientIdProperty()}; likewise separate from {@code GOOGLE_OAUTH_CLIENT_SECRET}. */
    @Override
    public String clientSecretProperty() {
        return "YOUTUBE_OAUTH_CLIENT_SECRET";
    }

    /**
     * Conductor registers one Google app for YouTube, audits it once, and every workspace connects its
     * channel through it — see the class javadoc on why the audit and verification are per project.
     * Nothing a workspace stores is ever read for this connector.
     */
    @Override
    public AppOwnership appOwnership() {
        return AppOwnership.DEPLOYMENT_ONLY;
    }

    /**
     * The shared completion seam {@code OAuthFlowService} calls after the code exchange. It is a thin
     * bridge onto {@link #completeAuthorization(String)}: Java has no structural typing, so without
     * this override the connector-specific method below would <b>not</b> satisfy
     * {@link OAuth2Connector#completeAuthorization(OAuthCompletionRequest)} and the flow would
     * silently fall through to the interface's no-op default, persisting a connection with no channel
     * identity at all.
     *
     * <p>The grant resolves exactly one channel ({@code mine=true}), so there is nothing for a human
     * to pick — {@link #requiresAccountSelection()} stays false and completion happens in the callback.
     *
     * <p>The refresh token is passed straight back through: it comes from Google's code exchange
     * ({@code access_type=offline}) and the channel read neither produces nor invalidates one, but it
     * is what an upload weeks later depends on, so dropping it here would silently break re-auth.
     */
    @Override
    public OAuthCompletion completeAuthorization(OAuthCompletionRequest request) {
        YouTubeAuthorization authorization = completeAuthorization(request.accessToken());
        Object channelTitle = authorization.config().get(CONFIG_CHANNEL_TITLE);
        return new OAuthCompletion(authorization.accessToken(), request.refreshToken(),
                channelTitle != null ? channelTitle.toString() : null, authorization.config());
    }

    /**
     * Completes the YouTube connect flow after the shared Google authorization-code exchange, by
     * resolving the channel the consenting identity owns. Fails rather than returning a half-built
     * connection when the account owns no channel — a connection with no channel id can never publish.
     *
     * @param accessToken the {@code access_token} the code exchange returned
     */
    public YouTubeAuthorization completeAuthorization(String accessToken) {
        if (accessToken == null || accessToken.isBlank()) {
            throw new IllegalStateException("YouTube authorization requires an access token");
        }
        List<YouTubeDataClient.Channel> channels = dataClient.listMyChannels(accessToken);
        if (channels.isEmpty()) {
            throw new IllegalStateException("This Google account owns no YouTube channel. Create a "
                    + "channel (or re-connect choosing the Brand Account that owns one) and try again.");
        }
        // mine=true is scoped to the consenting identity, so this is that identity's channel; a project
        // publishing to several channels connects each one separately.
        YouTubeDataClient.Channel channel = channels.get(0);
        if (channel.id() == null || channel.id().isBlank()) {
            throw new IllegalStateException("YouTube returned a channel without an id");
        }

        Map<String, Object> config = new LinkedHashMap<>();
        config.put(CONFIG_CHANNEL_ID, channel.id());
        if (channel.title() != null && !channel.title().isBlank()) {
            config.put(CONFIG_CHANNEL_TITLE, channel.title());
        }
        return new YouTubeAuthorization(accessToken, Map.copyOf(config));
    }

    /**
     * A whole video's upload can outlast the framework's webhook-shaped default many times over, so this
     * connector declares its own deadline. See {@link #INVOCATION_TIMEOUT}.
     */
    @Override
    public Optional<Duration> getInvocationTimeout() {
        return Optional.of(INVOCATION_TIMEOUT);
    }

    /**
     * One place where the transient/permanent split is decided for every action: a 4xx is YouTube
     * rejecting the request as invalid, which no number of retries will fix, so it returns an error and
     * dead-letters. Everything else — 5xx, connection resets, read timeouts — propagates and is retried.
     */
    @Override
    public ActionResult invoke(String actionId, Map<String, Object> input, ConnectionContext ctx) {
        if (ctx == null || ctx.accessToken() == null || ctx.accessToken().isBlank()) {
            return ActionResult.error("This YouTube connection has no access token; reconnect the channel");
        }
        try {
            return switch (actionId == null ? "" : actionId) {
                case ACTION_PUBLISH_VIDEO -> publishAction.publish(input, ctx);
                case ACTION_UNPUBLISH_VIDEO -> unpublishVideo(input, ctx);
                case ACTION_GET_VIDEO_STATUS -> getVideoStatus(input, ctx);
                case ACTION_GET_VIDEO_STATISTICS -> getVideoStatistics(input, ctx);
                default -> ActionResult.error("Unknown YouTube action: " + actionId);
            };
        } catch (HttpClientErrorException e) {
            // PERMANENT: YouTube has already rejected this request; retrying it wastes attempts.
            return ActionResult.error(describeClientError(actionId, e));
        }
    }

    /** YouTube's reason code when a channel has hit its upload cap. Returned as a 400, not a 403 quota error. */
    static final String REASON_UPLOAD_LIMIT_EXCEEDED = "uploadLimitExceeded";

    private static final ObjectMapper ERROR_MAPPER = new ObjectMapper();

    /**
     * The 4xx as a person can act on it. The status line alone ("400 Bad Request") says nothing: YouTube
     * puts the reason in the body ({@code error.errors[0].reason} plus a message), and a bad title, a
     * past {@code publishAt} and an exhausted upload cap all arrive as the same 400.
     */
    static String describeClientError(String actionId, HttpClientErrorException e) {
        String prefix = "YouTube rejected the " + actionId + " request: " + e.getStatusCode().value() + " "
                + e.getStatusText();
        String reason = null;
        String message = null;
        try {
            JsonNode error = ERROR_MAPPER.readTree(e.getResponseBodyAsString()).path("error");
            JsonNode first = error.path("errors").path(0);
            reason = textOrNull(first.path("reason"));
            message = textOrNull(error.path("message"));
            if (message == null) {
                message = textOrNull(first.path("message"));
            }
        } catch (Exception ignored) {
            // Not JSON (or no body): fall back to the status line.
        }
        if (REASON_UPLOAD_LIMIT_EXCEEDED.equals(reason)) {
            return prefix + " (" + reason + "). This YouTube channel has hit its upload limit, which YouTube "
                    + "sets per channel over a rolling 24 hours. Retry this destination after the limit clears, "
                    + "or verify the channel in YouTube Studio to raise it.";
        }
        if (reason == null && message == null) {
            return prefix;
        }
        StringBuilder text = new StringBuilder(prefix);
        if (reason != null) {
            text.append(" (").append(reason).append(")");
        }
        if (message != null) {
            text.append(": ").append(message);
        }
        return text.toString();
    }

    private static String textOrNull(JsonNode node) {
        if (node == null || !node.isTextual() || node.asText().isBlank()) {
            return null;
        }
        return node.asText().trim();
    }

    /**
     * Takes a scheduled upload back: re-privatizes it and clears {@code publishAt}. The cleared field is
     * the point — an omitted {@code publishAt} would leave the scheduled publish standing, and the video
     * would go live at the time a human just cancelled. A null {@code publish_at} in the payload is
     * therefore honoured as "clear it", not read as "unspecified".
     */
    private ActionResult unpublishVideo(Map<String, Object> input, ConnectionContext ctx) {
        String videoId = YouTubePublishAction.stringValue(input, "video_id");
        if (videoId == null) {
            return ActionResult.error("unpublish_video requires a video_id");
        }
        String privacyStatus = YouTubePublishAction.stringValue(input, "privacy_status");
        Instant publishAt;
        try {
            publishAt = YouTubePublishAction.instantValue(input, "publish_at");
        } catch (Exception e) {
            return ActionResult.error("publish_at is not an ISO-8601 instant: " + input.get("publish_at"));
        }

        YouTubeDataClient.VideoStatus status = dataClient.updateVideoStatus(ctx.accessToken(), videoId,
                privacyStatus == null ? PRIVATE : privacyStatus, publishAt);
        return ActionResult.ok(describe(status != null ? status
                : new YouTubeDataClient.VideoStatus(videoId, null, PRIVATE, publishAt)));
    }

    /** Whether the upload has actually gone public yet, for the native lane's confirmation poller. */
    /**
     * The public counters of a batch of videos — the {@code post_metrics} feed's read. One
     * {@code videos.list} call for counts (a single quota unit however many ids it carries), plus one
     * Analytics API {@code reports} call for watch time and retention. The two are independent reads: a
     * connection missing {@code yt-analytics.readonly} still gets counts from the first call, just with
     * the retention fields left null — see {@link YouTubeDataClient#listVideoAnalytics}. Per video it also
     * makes one best-effort audience (age/gender, country) reports call, skipped once the Analytics API
     * is known to be forbidden for the batch or has refused an audience read.
     */
    private ActionResult getVideoStatistics(Map<String, Object> input, ConnectionContext ctx) {
        Object raw = input == null ? null : input.get("post_ids");
        List<String> ids = new java.util.ArrayList<>();
        if (raw instanceof java.util.Collection<?> items) {
            items.forEach(item -> {
                if (item != null && !String.valueOf(item).isBlank()) {
                    ids.add(String.valueOf(item).trim());
                }
            });
        }
        if (ids.isEmpty()) {
            return ActionResult.error(ACTION_GET_VIDEO_STATISTICS + " requires 'post_ids'");
        }
        Map<String, YouTubeDataClient.VideoAnalytics> analyticsById = new LinkedHashMap<>();
        boolean analyticsForbidden = false;
        boolean audienceForbidden = false;
        for (YouTubeDataClient.VideoAnalytics analytics : dataClient.listVideoAnalytics(ctx.accessToken(), ids, null)) {
            analyticsById.put(analytics.id(), analytics);
            analyticsForbidden = analyticsForbidden || analytics.forbidden();
        }
        List<Map<String, Object>> rows = new java.util.ArrayList<>();
        for (YouTubeDataClient.VideoStatistics stats : dataClient.listVideoStatistics(ctx.accessToken(), ids)) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("post_id", stats.id());
            row.put("unavailable", stats.unavailable());
            if (stats.views() != null) row.put("views", stats.views());
            if (stats.likes() != null) row.put("likes", stats.likes());
            if (stats.comments() != null) row.put("comments", stats.comments());
            YouTubeDataClient.VideoAnalytics analytics = stats.unavailable() ? null : analyticsById.get(stats.id());
            if (analytics != null) {
                if (analytics.estimatedMinutesWatched() != null) {
                    row.put("watch_time_seconds", Math.round(analytics.estimatedMinutesWatched() * 60));
                }
                if (analytics.averageViewPercentage() != null) {
                    row.put("avg_view_pct", analytics.averageViewPercentage());
                }
                if (analytics.averageViewDurationSeconds() != null) {
                    row.put("avg_view_duration_s", analytics.averageViewDurationSeconds());
                }
                if (analytics.engagedViews() != null) {
                    row.put("engaged_views", Math.round(analytics.engagedViews()));
                }
            }
            if (!stats.unavailable() && !analyticsForbidden && !audienceForbidden) {
                try {
                    YouTubeDataClient.VideoAudience audience = dataClient.listVideoAudience(ctx.accessToken(), stats.id());
                    if (audience != null) {
                        row.put("audience", audienceMap(audience));
                    }
                } catch (HttpClientErrorException e) {
                    // Never costs the counts: a 403 stops audience reads for the batch; the reconnect hint
                    // comes only from the analytics read itself, so this one is just logged.
                    if (e.getStatusCode().value() == 403) {
                        audienceForbidden = true;
                        logAudienceSkipped(stats.id(), e);
                    } else {
                        logAudienceSkipped(stats.id(), e);
                    }
                } catch (RuntimeException e) {
                    logAudienceSkipped(stats.id(), e);
                }
            }
            rows.add(row);
        }
        // Counts still flow even when the Analytics API is forbidden (a connection that predates
        // yt-analytics.readonly) — this stays a success, just with a hint attached, never the setup-
        // required failure that would stop the counts from being recorded at all.
        String message = analyticsForbidden
                ? "Reconnect YouTube to read watch time and retention (missing the yt-analytics.readonly permission)"
                : null;
        return new ActionResult(true, message, Map.of("metrics", rows));
    }

    private static Map<String, Object> audienceMap(YouTubeDataClient.VideoAudience audience) {
        List<Map<String, Object>> ageGender = new java.util.ArrayList<>();
        for (YouTubeDataClient.AgeGender cell : audience.ageGender()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("ageGroup", cell.ageGroup());
            m.put("gender", cell.gender());
            m.put("pct", cell.pct());
            ageGender.add(m);
        }
        List<Map<String, Object>> countries = new java.util.ArrayList<>();
        for (YouTubeDataClient.CountryViews c : audience.countries()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("country", c.country());
            m.put("views", c.views());
            countries.add(m);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ageGender", ageGender);
        out.put("countries", countries);
        return out;
    }

    private static void logAudienceSkipped(String videoId, Exception e) {
        log.warn("YouTube audience read skipped for video {}: {}", videoId, e.getMessage());
    }

    private ActionResult getVideoStatus(Map<String, Object> input, ConnectionContext ctx) {
        String videoId = YouTubePublishAction.stringValue(input, "video_id");
        if (videoId == null) {
            return ActionResult.error("get_video_status requires a video_id");
        }
        YouTubeDataClient.VideoStatus status = dataClient.getVideo(ctx.accessToken(), videoId);
        if (status == null) {
            // PERMANENT: the channel no longer holds this video, and polling again will not bring it back.
            return ActionResult.error("YouTube holds no video " + videoId + " on this channel");
        }
        return ActionResult.ok(describe(status));
    }

    private Map<String, Object> describe(YouTubeDataClient.VideoStatus status) {
        Map<String, Object> output = new LinkedHashMap<>();
        output.put("video_id", status.id());
        output.put("privacy_status", status.privacyStatus());
        output.put("is_public", status.isPublic());
        output.put("permalink", YouTubeDataClient.WATCH_URL_PREFIX + status.id());
        if (status.publishAt() != null) {
            output.put("publish_at", status.publishAt().toString());
        }
        if (status.title() != null) {
            output.put("title", status.title());
        }
        return output;
    }

    /** Account identity for re-authorization: the YouTube channel id. */
    @Override
    public Optional<String> accountIdentity(Map<String, Object> config) {
        return config != null && config.get(CONFIG_CHANNEL_ID) instanceof String value && !value.isBlank()
                ? Optional.of(value) : Optional.empty();
    }

    /** Google's token revocation endpoint; see {@link OAuth2Connector#revocationUrl()}. */
    @Override
    public Optional<String> revocationUrl() {
        return Optional.of("https://oauth2.googleapis.com/revoke");
    }

    /** The grant's account is the channel, so another connection to the same channel shares the grant. */
    @Override
    public Optional<String> accountIdentityConfigKey() {
        return Optional.of(CONFIG_CHANNEL_ID);
    }

    // ---- ChannelMetricsSource: account-level social stats -------------------------------------------

    @Override
    public MetricChannel channel() { return MetricChannel.SOCIAL; }

    /** The Data API reports current totals only, so nothing is back-filled. */
    @Override
    public int backfillDays() { return 0; }

    @Override
    public int trailingDays() { return 1; }

    /** Platforms are a closed set; a platform skipped this pull keeps the value stored earlier. */
    @Override
    public boolean prunesMissingDimensions() { return false; }

    /** Levels are final readings for the day they were taken. */
    @Override
    public boolean snapshot(String metric) { return true; }

    @Override
    public List<ChannelMetricPoint> pullDaily(ConnectionContext ctx, LocalDate from, LocalDate to) {
        String token = ctx == null ? null : ctx.accessToken();
        if (token == null || token.isBlank()) {
            throw ChannelMetricsSourceException.setupRequired("Reconnect YouTube to read channel stats");
        }
        Object channelId = ctx.configValue(CONFIG_CHANNEL_ID);
        YouTubeDataClient.ChannelStatistics stats;
        try {
            stats = dataClient.getChannelStatistics(token, channelId == null ? null : channelId.toString());
        } catch (HttpClientErrorException e) {
            if (e.getStatusCode().value() == 429) {
                throw ChannelMetricsSourceException.degraded("YouTube channel stats rate limited");
            }
            throw ChannelMetricsSourceException.setupRequired("YouTube refused the channel stats read ("
                    + e.getStatusCode().value() + "). Reconnect YouTube and grant the requested permissions");
        } catch (org.springframework.web.client.RestClientException e) {
            throw ChannelMetricsSourceException.degraded("YouTube channel stats unavailable: " + e.getMessage());
        }
        if (stats == null) {
            throw ChannelMetricsSourceException.setupRequired("The connected Google account has no YouTube channel");
        }
        List<ChannelMetricPoint> points = new java.util.ArrayList<>();
        if (stats.subscribers() != null) {
            points.add(ChannelMetricPoint.of("followers", "youtube", to, stats.subscribers()));
        }
        if (stats.videos() != null) {
            points.add(ChannelMetricPoint.of("media_count", "youtube", to, stats.videos()));
        }
        if (stats.views() != null) {
            points.add(ChannelMetricPoint.of("channel_views", "youtube", to, stats.views()));
        }
        return points;
    }
}
