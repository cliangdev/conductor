package com.conductor.integration.connector.tiktok;

import com.conductor.integration.ConnectionEnvironment;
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
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * TikTok publishing connector: one connected creator account, via the Content Posting API.
 *
 * <p>A non-Google {@link OAuth2Connector}, so it overrides all five endpoint methods rather than
 * inheriting the Google defaults ({@link #authorizationUrl()}, {@link #tokenUrl()},
 * {@link #clientIdProperty()}, {@link #clientSecretProperty()}, {@link #extraAuthorizationParams()}).
 * The client key/secret are <b>Conductor's own</b> ({@link #appOwnership()} is
 * {@link OAuth2Connector.AppOwnership#DEPLOYMENT_ONLY}): Conductor registers one TikTok app, carries
 * it through TikTok's content-posting audit once, and every workspace's creators authorize through
 * that same app. There is no per-project app to store or clear.
 *
 * <p><b>TikTok deviates from RFC 6749 in two ways, both named by the connector rather than patched
 * into the shared flow.</b> It calls the client identifier {@code client_key}
 * ({@link #clientIdParamName()}), on the consent URL and in the token-exchange and refresh bodies
 * alike, and its authorize endpoint takes a comma-separated scope list ({@link #scopeDelimiter()}).
 *
 * <p><b>Post-callback completion.</b> {@link #completeAuthorization(OAuthCompletionRequest)} is the
 * shared seam the flow service calls after the authorization-code exchange; it delegates to
 * {@link #completeAuthorization(String)}, which reads the creator profile once so the connection
 * carries the per-creator facts publishing depends on. The returned {@link TikTokAuthorization} splits the
 * results the way they must be persisted: {@link TikTokAuthorization#accessToken()} goes through
 * {@code ConnectionService.storeTokens} (per-connection DEK envelope encryption — never into config,
 * which is plaintext JSON), while {@link TikTokAuthorization#config()} carries only the non-secret
 * creator identifiers and capabilities. A creator_info failure fails the whole connect rather than
 * leaving a connection whose duration cap and privacy options are unknown.
 *
 * <p>Deliberately <b>not</b> {@code singleInstance}: a project routinely publishes as several
 * creators, so it must be able to hold one TikTok connection per creator account.
 *
 * <p><b>Launch gate.</b> Until TikTok's content-posting audit passes, this app is unaudited: every
 * post it creates is forced to {@code SELF_ONLY} visibility, and at most 5 distinct posting users are
 * allowed per rolling 24 hours. Both limits are TikTok's, enforced server-side regardless of what we
 * send, and both lift once the audit is granted.
 *
 * <p><b>Publishing.</b> {@code publish_video} is delegated wholesale to {@link TikTokPublishAction},
 * which uploads the video to TikTok in chunks ({@code FILE_UPLOAD}) and waits for the post to go live.
 * Because that can take far longer than the framework's webhook-shaped default deadline, this connector
 * declares its own via {@link #getInvocationTimeout()}.
 */
@Component
@Profile("!local")
public class TikTokConnector implements OAuth2Connector, ActionConnector, ChannelMetricsSource {

    static final String CONFIG_CREATOR_NICKNAME = "creatorNickname";
    static final String CONFIG_CREATOR_USERNAME = "creatorUsername";
    static final String CONFIG_PRIVACY_LEVEL_OPTIONS = "privacyLevelOptions";
    static final String CONFIG_MAX_VIDEO_DURATION_SEC = "maxVideoPostDurationSec";
    /** The creator's interaction switches, as TikTok last reported them (creator_info refresh). */
    static final String CONFIG_COMMENT_DISABLED = "commentDisabled";
    static final String CONFIG_DUET_DISABLED = "duetDisabled";
    static final String CONFIG_STITCH_DISABLED = "stitchDisabled";

    private static final String ACTION_PUBLISH_VIDEO = "publish_video";
    private static final String ACTION_QUERY_VIDEO_METRICS = "query_video_metrics";

    /**
     * How long the framework waits for a {@code publish_video} call. A 4 GB video cut into 10 MB chunks
     * is hundreds of sequential PUTs followed by however long TikTok takes to process the result, so the
     * shared 10-second default would kill every upload that mattered. Nothing else about failure handling
     * changes: overrunning this is still terminal-ambiguous and still dead-lettered — but a retry under
     * the same idempotency key resumes from {@link TikTokPublishAction}'s chunk checkpoint.
     */
    static final Duration PUBLISH_TIMEOUT = Duration.ofMinutes(45);

    /** Scopes Conductor's TikTok app was reviewed with; every environment requests all of them. */
    private static final List<String> APPROVED_SCOPES =
            List.of("user.info.basic", "video.publish", "video.upload", "video.list");

    /**
     * The scope behind follower, video and like counts. Declared pending: Sandbox requests it, Production
     * only once the deployment lists it in {@code conductor.integrations.tiktok.production-approved-scopes},
     * because a scope the TikTok app is not approved for can make TikTok reject the whole consent request.
     */
    static final String STATS_SCOPE = "user.info.stats";

    /** Every scope beyond {@link #APPROVED_SCOPES} this connector knows; the only names the override may promote. */
    private static final List<String> PENDING_SCOPES = List.of(STATS_SCOPE);

    /** Shown on the stats feed when stats are requested but this connection's token does not carry {@link #STATS_SCOPE}. */
    static final String RECONNECT_FOR_STATS = "Reconnect TikTok to share follower counts";

    private static final Logger log = LoggerFactory.getLogger(TikTokConnector.class);

    private final TikTokClient client;
    private final TikTokPublishAction publishAction;
    private final List<String> productionScopes;
    private final List<String> sandboxScopes;

    public TikTokConnector() {
        this(new TikTokClient(), null);
    }

    TikTokConnector(TikTokClient client) {
        this(client, null);
    }

    @Autowired
    public TikTokConnector(TikTokPublishAction publishAction,
                           @Value("${conductor.integrations.tiktok.production-approved-scopes:}")
                           String productionApprovedScopes) {
        this(new TikTokClient(), publishAction, productionApprovedScopes);
    }

    TikTokConnector(TikTokClient client, TikTokPublishAction publishAction) {
        this(client, publishAction, "");
    }

    TikTokConnector(TikTokClient client, TikTokPublishAction publishAction, String productionApprovedScopes) {
        this.client = client;
        this.publishAction = publishAction;
        List<String> production = new ArrayList<>(APPROVED_SCOPES);
        for (String scope : parseScopes(productionApprovedScopes)) {
            if (!PENDING_SCOPES.contains(scope)) {
                log.warn("Ignoring unknown TikTok scope '{}' in production-approved-scopes", scope);
            } else if (!production.contains(scope)) {
                production.add(scope);
            }
        }
        this.productionScopes = List.copyOf(production);
        List<String> sandbox = new ArrayList<>(APPROVED_SCOPES);
        sandbox.addAll(PENDING_SCOPES);
        this.sandboxScopes = List.copyOf(sandbox);
    }

    private static List<String> parseScopes(String raw) {
        if (raw == null) {
            return List.of();
        }
        return java.util.Arrays.stream(raw.split("[,\\s]+")).filter(t -> !t.isBlank()).distinct().toList();
    }

    /**
     * Everything the OAuth callback needs to persist. {@code accessToken} is a credential and belongs
     * in the encrypted token slot; {@code config} holds only non-secret creator facts.
     */
    public record TikTokAuthorization(String accessToken, Map<String, Object> config) {}

    @Override
    public String getId() { return "tiktok"; }

    @Override
    public ConnectorMetadata getMetadata() {
        return new ConnectorMetadata("tiktok", "TikTok", ConnectorCategory.MARKETING,
                "Publish videos to a connected TikTok creator account", "TT");
    }

    @Override
    public ConnectorSpec getSpec() {
        // singleInstance=false: a project may connect several creator accounts, each its own connection.
        return ConnectorSpec.oauth2(false, List.of(
            ConnectorConfigField.generated(CONFIG_CREATOR_NICKNAME, "Creator",
                "Display name of the connected TikTok creator", FieldType.STRING),
            ConnectorConfigField.generated(CONFIG_CREATOR_USERNAME, "Username",
                "Handle of the connected TikTok creator", FieldType.STRING),
            ConnectorConfigField.generated(CONFIG_PRIVACY_LEVEL_OPTIONS, "Privacy levels",
                "Visibility options this creator's account allows for a post", FieldType.MULTISELECT),
            ConnectorConfigField.generated(CONFIG_MAX_VIDEO_DURATION_SEC, "Max video length (seconds)",
                "Longest video this creator may post, as reported by TikTok at connect time",
                FieldType.STRING)
        ));
    }

    /** The production scopes: the safe answer for any caller that does not name an environment. */
    @Override
    public List<String> oauthScopes() {
        return productionScopes;
    }

    /**
     * video.list is what the post_metrics feed reads counters with; a connection made before it was
     * requested answers that read with a scope error until the creator reconnects. An unrecognised
     * environment throws: it must never be read as production, nor given the pending scopes.
     */
    @Override
    public List<String> oauthScopes(String environment) {
        if (ENVIRONMENT_PRODUCTION.equals(environment)) {
            return productionScopes;
        }
        if (ENVIRONMENT_SANDBOX.equals(environment)) {
            return sandboxScopes;
        }
        throw new IllegalArgumentException("Unknown app environment '" + environment + "'");
    }

    @Override
    public String authorizationUrl() {
        return "https://www.tiktok.com/v2/auth/authorize/";
    }

    @Override
    public String tokenUrl() {
        return TikTokClient.API_BASE + "/oauth/token/";
    }

    @Override
    public String clientIdProperty() {
        return "TIKTOK_CLIENT_KEY";
    }

    @Override
    public String clientSecretProperty() {
        return "TIKTOK_CLIENT_SECRET";
    }

    @Override
    public String sandboxClientIdProperty() {
        return "TIKTOK_SANDBOX_CLIENT_KEY";
    }

    @Override
    public String sandboxClientSecretProperty() {
        return "TIKTOK_SANDBOX_CLIENT_SECRET";
    }

    /**
     * TikTok's content-posting audit reviews the app, not any one workspace's use of it, so one
     * reviewed app can carry every workspace's traffic. Conductor's own app, named by the properties
     * above, is therefore the only app this connector ever authenticates as; there is nothing for a
     * project to bring of its own.
     */
    @Override
    public AppOwnership appOwnership() {
        return AppOwnership.DEPLOYMENT_ONLY;
    }

    /**
     * TikTok names the client identifier {@code client_key}, not {@code client_id} — on the consent
     * URL and in the token-exchange and refresh bodies alike. The flow service reads this name from
     * the connector, so the identifier is emitted once, under the right name, in all three places.
     */
    @Override
    public String clientIdParamName() {
        return "client_key";
    }

    /**
     * TikTok's {@code /v2/auth/authorize/} takes a comma-separated scope list, not RFC 6749's
     * space-separated one. A space-joined list is not rejected outright — it is partially granted,
     * which would surface much later as an unexplained permission failure at publish time.
     */
    @Override
    public String scopeDelimiter() {
        return ",";
    }

    /**
     * TikTok's consent params, not Google's. There is no {@code access_type=offline}/{@code
     * prompt=consent}: TikTok always returns a refresh token for an approved grant, so neither has a
     * TikTok equivalent to request. The empty map is the point — inheriting the Google default would
     * put both on TikTok's consent URL.
     */
    @Override
    public Map<String, String> extraAuthorizationParams() {
        return Map.of();
    }

    /**
     * The grant resolves exactly one creator, so there is nothing for a human to pick — the
     * completion hook establishes the account identity on its own.
     */
    @Override
    public OAuthCompletion completeAuthorization(OAuthCompletionRequest request) {
        TikTokAuthorization authorization = completeAuthorization(request.accessToken());
        Object nickname = authorization.config().get(CONFIG_CREATOR_NICKNAME);
        return new OAuthCompletion(authorization.accessToken(), request.refreshToken(),
                nickname != null ? nickname.toString() : null, authorization.config());
    }

    /**
     * Completes the TikTok connect flow after the shared authorization-code exchange: reads the
     * creator profile and turns it into the connection's non-secret config.
     *
     * <p>The creator's {@code max_video_post_duration_sec} and privacy-level options are per-account
     * and only knowable from this call, so both are required — a connect that cannot establish them
     * fails here rather than persisting a connection whose publish-time validation would have nothing
     * to check against.
     *
     * @param accessToken the {@code access_token} the code exchange returned
     */
    public TikTokAuthorization completeAuthorization(String accessToken) {
        if (accessToken == null || accessToken.isBlank()) {
            throw new IllegalStateException("TikTok authorization returned no access token");
        }
        TikTokClient.CreatorInfo creatorInfo = client.queryCreatorInfo(accessToken);
        if (!creatorInfo.canPost()) {
            throw new IllegalStateException(creatorInfo.cannotPostReason());
        }

        if (creatorInfo.privacyLevelOptions() == null || creatorInfo.privacyLevelOptions().isEmpty()) {
            throw new IllegalStateException("TikTok reported no privacy level options for this creator — "
                    + "the account cannot be connected until TikTok returns them.");
        }
        Integer maxDuration = creatorInfo.maxVideoPostDurationSec();
        if (maxDuration == null || maxDuration <= 0) {
            throw new IllegalStateException("TikTok reported no max_video_post_duration_sec for this "
                    + "creator — the account cannot be connected without its video length cap.");
        }

        Map<String, Object> config = new LinkedHashMap<>();
        if (creatorInfo.nickname() != null && !creatorInfo.nickname().isBlank()) {
            config.put(CONFIG_CREATOR_NICKNAME, creatorInfo.nickname());
        }
        if (creatorInfo.username() != null && !creatorInfo.username().isBlank()) {
            config.put(CONFIG_CREATOR_USERNAME, creatorInfo.username());
        }
        config.put(CONFIG_PRIVACY_LEVEL_OPTIONS, List.copyOf(creatorInfo.privacyLevelOptions()));
        config.put(CONFIG_MAX_VIDEO_DURATION_SEC, maxDuration);
        return new TikTokAuthorization(accessToken, Map.copyOf(config));
    }

    /** {@inheritDoc} See {@link #PUBLISH_TIMEOUT} for why a chunked video upload needs its own. */
    @Override
    public Optional<Duration> getInvocationTimeout() {
        return Optional.of(PUBLISH_TIMEOUT);
    }

    @Override
    public ActionResult invoke(String actionId, Map<String, Object> input, ConnectionContext ctx) {
        if (ACTION_QUERY_VIDEO_METRICS.equals(actionId)) {
            return queryVideoMetrics(input, ctx);
        }
        // A returned error is PERMANENT per the ActionConnector contract, so an unknown action
        // dead-letters instead of burning retries on something that will never resolve.
        if (!ACTION_PUBLISH_VIDEO.equals(actionId)) {
            return ActionResult.error("Unknown TikTok action: " + actionId);
        }
        if (publishAction == null) {
            return ActionResult.error("TikTok publishing is not available on this deployment");
        }
        return publishAction.publish(input, ctx);
    }

    /**
     * The public counters of a batch of videos — the {@code post_metrics} feed's read. A scope error is
     * returned as a permanent error naming the fix (reconnect), so the feed reports setup required rather
     * than retrying a read that cannot succeed until a human acts.
     */
    private ActionResult queryVideoMetrics(Map<String, Object> input, ConnectionContext ctx) {
        if (ctx == null || ctx.accessToken() == null || ctx.accessToken().isBlank()) {
            return ActionResult.error("This TikTok connection has no access token; reconnect the account");
        }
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
            return ActionResult.error(ACTION_QUERY_VIDEO_METRICS + " requires 'post_ids'");
        }
        List<TikTokClient.VideoMetrics> read;
        try {
            read = client.queryVideoMetrics(ctx.accessToken(), ids);
        } catch (TikTokClient.TikTokApiException e) {
            if (e.isTransient()) {
                throw e;
            }
            return ActionResult.error("TikTok refused the metrics read (" + e.code() + "): " + e.getMessage()
                    + " — if this names a scope, reconnect the account to grant video.list");
        }
        List<Map<String, Object>> rows = new java.util.ArrayList<>();
        for (TikTokClient.VideoMetrics m : read) {
            Map<String, Object> row = new java.util.LinkedHashMap<>();
            row.put("post_id", m.id());
            row.put("unavailable", m.unavailable());
            if (m.views() != null) row.put("views", m.views());
            if (m.likes() != null) row.put("likes", m.likes());
            if (m.comments() != null) row.put("comments", m.comments());
            if (m.shares() != null) row.put("shares", m.shares());
            rows.add(row);
        }
        return ActionResult.ok(Map.of("metrics", rows));
    }

    /**
     * Account identity for re-authorization: the creator's username (open_id differs per OAuth app while the
     * username does not), kept apart per app environment so a Sandbox authorization of an account never merges
     * into its Production connection. No stored environment reads as production, so existing connections keep
     * their identity; an unrecognised value has none, so it can never merge into anything.
     */
    @Override
    public Optional<String> accountIdentity(Map<String, Object> config) {
        if (config == null || !(config.get(CONFIG_CREATOR_USERNAME) instanceof String value) || value.isBlank()) {
            return Optional.empty();
        }
        return switch (ConnectionEnvironment.of(config)) {
            case PRODUCTION -> Optional.of(value);
            case SANDBOX -> Optional.of(ENVIRONMENT_SANDBOX + ":" + value);
            case UNKNOWN -> Optional.empty();
        };
    }

    // ---- ChannelMetricsSource: account-level social stats -------------------------------------------

    @Override
    public MetricChannel channel() { return MetricChannel.SOCIAL; }

    /** TikTok only reports today's totals, so nothing is back-filled. */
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

    /**
     * Follower, video and like totals for today. They need the {@code user.info.stats} scope, which the
     * connection's environment requests (Sandbox always, Production once approved).
     *
     * <p>When the environment does not request it this reads nothing and writes nothing: the feed stays quiet
     * and the connection shows no message, because there is nothing for the creator to fix. Otherwise the token's granted
     * scopes are not persisted, so a connection made before the scope was requested is found out the only way
     * available: TikTok's scope error on the user info call (or a reply with none of the three counts) means
     * "not granted", and the feed reports {@link #RECONNECT_FOR_STATS} as setup required. That outcome touches
     * only this feed, so publishing and the {@code post_metrics} feed carry on regardless. A count TikTok
     * omits writes no point; it is never turned into zero.
     */
    @Override
    public List<ChannelMetricPoint> pullDaily(ConnectionContext ctx, LocalDate from, LocalDate to) {
        if (!oauthScopes(environmentOf(ctx)).contains(STATS_SCOPE)) {
            return List.of();
        }
        String token = ctx == null ? null : ctx.accessToken();
        if (token == null || token.isBlank()) {
            throw ChannelMetricsSourceException.setupRequired("Reconnect TikTok to read account stats");
        }
        TikTokClient.UserStats stats;
        try {
            stats = client.queryUserStats(token);
        } catch (TikTokClient.TikTokApiException e) {
            if (e.isTransient()) {
                throw ChannelMetricsSourceException.degraded("TikTok account stats unavailable: " + e.getMessage());
            }
            if (isScopeError(e.code())) {
                throw ChannelMetricsSourceException.setupRequired(RECONNECT_FOR_STATS);
            }
            throw ChannelMetricsSourceException.setupRequired(
                    "TikTok refused the account stats read (" + e.code() + "): " + e.getMessage());
        } catch (org.springframework.web.client.RestClientException e) {
            throw ChannelMetricsSourceException.degraded("TikTok account stats unavailable: " + e.getMessage());
        }
        List<ChannelMetricPoint> points = new java.util.ArrayList<>();
        addIfReported(points, "followers", to, stats.followerCount());
        addIfReported(points, "media_count", to, stats.videoCount());
        addIfReported(points, "likes", to, stats.likesCount());
        if (points.isEmpty()) {
            throw ChannelMetricsSourceException.setupRequired(RECONNECT_FOR_STATS);
        }
        return points;
    }

    /** A connection with no recorded environment predates the Sandbox switch and is production; anything unrecognised throws. */
    private static String environmentOf(ConnectionContext ctx) {
        ConnectionEnvironment env = ConnectionEnvironment.of(ctx == null ? null : ctx.config());
        if (env == ConnectionEnvironment.UNKNOWN) {
            return String.valueOf(ctx.config().get(APP_ENVIRONMENT_KEY));
        }
        return env.wire();
    }

    private static boolean isScopeError(String code) {
        return code != null && code.toLowerCase(java.util.Locale.ROOT).contains("scope");
    }

    private static void addIfReported(List<ChannelMetricPoint> points, String metric, LocalDate day, Long value) {
        if (value != null) {
            points.add(ChannelMetricPoint.of(metric, "tiktok", day, value));
        }
    }
}
