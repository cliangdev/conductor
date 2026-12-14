package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionConnector;
import com.conductor.integration.ActionResult;
import com.conductor.integration.ChannelMetricPoint;
import com.conductor.integration.ChannelMetricsSource;
import com.conductor.integration.MetricChannel;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorCategory;
import com.conductor.integration.ConnectorConfigField;
import com.conductor.integration.ConnectorMetadata;
import com.conductor.integration.ConnectorSpec;
import com.conductor.integration.FieldType;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.media.AssetPublishMediaResolver;
import com.conductor.integration.media.PublishMediaResolver;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import com.conductor.integration.connector.pinterest.model.PinterestBoard;
import com.conductor.integration.connector.pinterest.model.PinterestUserAccount;
import com.conductor.repository.AssetRepository;
import com.conductor.service.StorageService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Pinterest connector: one connected Pinterest account per connection, via API v5. OAuth, account and
 * boards, plus organic image and carousel Pin publishing ({@link PinterestPublishAction}); metrics build
 * on it, and the two metrics feeds: account stats for the Social overview ({@link ChannelMetricsSource},
 * see {@link PinterestChannelMetrics}) and per-Pin numbers for insights ({@link PinterestPostMetrics}).
 *
 * <p><b>Boards are cached on the connection.</b> {@link #completeAuthorization} stores the account's
 * boards ({@code id}, {@code name}, {@code privacy}) under {@link #CONFIG_BOARDS}, so the target picker can
 * offer a board dropdown and the approval gate can check a chosen board without a network call. Pinterest
 * boards change independently of Conductor, so {@code PinterestBoardsService} refreshes the cache on demand.
 * A board-listing failure at connect time never fails the connect: the cache stays empty and the gate then
 * does not refuse on membership.
 *
 * <p>A non-Google {@link OAuth2Connector} that overrides the endpoint methods rather than inheriting
 * Google's defaults. The app is Conductor's own ({@link #appOwnership()} is
 * {@link OAuth2Connector.AppOwnership#DEPLOYMENT_ONLY}): Pinterest reviews the app once and every
 * workspace authorizes its own account through it.
 *
 * <p><b>Pinterest's deviations from the Google defaults</b>, each named here rather than patched into the
 * shared flow: the token endpoint wants HTTP Basic client authentication
 * ({@link #tokenEndpointAuth()}), scopes are comma-separated ({@link #scopeDelimiter()}), and there is no
 * {@code access_type}/{@code prompt} on the consent URL ({@link #extraAuthorizationParams()}). Pinterest
 * also <b>rotates the refresh token on every refresh</b>; the shared flow persists the new one, nothing
 * connector-specific is needed.
 *
 * <p>Deliberately <b>not</b> {@code singleInstance}: a project may publish to several Pinterest accounts.
 * Pinterest has no webhooks for organic content, so this connector is pull/action only.
 */
@Component
@Profile("!local")
public class PinterestConnector implements OAuth2Connector, ActionConnector, ChannelMetricsSource {

    static final String CONFIG_ACCOUNT_ID = "accountId";
    static final String CONFIG_USERNAME = "username";
    static final String CONFIG_ACCOUNT_TYPE = "accountType";
    static final String CONFIG_BUSINESS_NAME = "businessName";
    static final String CONFIG_PROFILE_IMAGE = "profileImage";
    /** The account's boards as {@code [{id, name, privacy}]}; mirrored by the validators' own constant. */
    static final String CONFIG_BOARDS = "boards";

    static final String ACTION_LIST_BOARDS = "list_boards";
    static final String ACTION_GET_ACCOUNT = "get_account";

    /**
     * {@code boards:write} and {@code pins:write} are requested alongside the read scopes because
     * Pinterest's Create Pin endpoint requires all four boards/pins scopes, even though Conductor never
     * creates boards.
     */
    static final List<String> SCOPES = List.of(
            "user_accounts:read", "boards:read", "boards:write", "pins:read", "pins:write");

    static final String BUSINESS_ACCOUNT_REQUIRED =
            "This Pinterest account is a personal account, and Pinterest only lets this app use business "
                    + "accounts. Convert it to a free Pinterest business account, then connect again.";

    /**
     * A Pin create waits on Pinterest fetching the image(s), then on the answer; the client's own read
     * deadline is 30 seconds, so this is the margin above it. Overrunning it is terminal-ambiguous and
     * dead-lettered with no retry, which is exactly right for a call that has no idempotency key.
     */
    static final Duration PUBLISH_TIMEOUT = Duration.ofSeconds(60);

    private static final Logger log = LoggerFactory.getLogger(PinterestConnector.class);

    private final PinterestClient client;
    private final PinterestPublishAction publishAction;
    private final PinterestChannelMetrics channelMetrics;
    private final PinterestPostMetrics postMetrics;

    // @Autowired is load-bearing with several constructors: without it Spring looks for a no-arg
    // constructor and the context fails at deploy only, since @Profile("!local") beans never
    // instantiate in tests.
    @Autowired
    public PinterestConnector(AssetRepository assetRepository, StorageService storageService) {
        this(new PinterestClient(), new AssetPublishMediaResolver(assetRepository, storageService));
    }

    PinterestConnector(PinterestClient client) {
        this(client, workItemId -> List.of());
    }

    PinterestConnector(PinterestClient client, PublishMediaResolver mediaResolver) {
        this(client, mediaResolver, Clock.systemUTC());
    }

    PinterestConnector(PinterestClient client, PublishMediaResolver mediaResolver, Clock clock) {
        this.client = client;
        this.publishAction = new PinterestPublishAction(client, mediaResolver);
        this.channelMetrics = new PinterestChannelMetrics(client);
        this.postMetrics = new PinterestPostMetrics(client, clock);
    }

    @Override
    public String getId() { return "pinterest"; }

    @Override
    public ConnectorMetadata getMetadata() {
        return new ConnectorMetadata("pinterest", "Pinterest", ConnectorCategory.MARKETING,
                "Publish Pins to a connected Pinterest business account", "PI");
    }

    @Override
    public ConnectorSpec getSpec() {
        // singleInstance=false: a project may connect several Pinterest accounts, each its own connection.
        return ConnectorSpec.oauth2(false, List.of(
                ConnectorConfigField.generated(CONFIG_USERNAME, "Username",
                        "Username of the connected Pinterest account", FieldType.STRING),
                ConnectorConfigField.generated(CONFIG_ACCOUNT_TYPE, "Account type",
                        "BUSINESS or PINNER (personal), as reported by Pinterest at connect time", FieldType.STRING),
                ConnectorConfigField.generated(CONFIG_BUSINESS_NAME, "Business name",
                        "Business name of the connected Pinterest account", FieldType.STRING)
        ));
    }

    @Override
    public List<String> oauthScopes() {
        return SCOPES;
    }

    @Override
    public String authorizationUrl() {
        return "https://www.pinterest.com/oauth/";
    }

    @Override
    public String tokenUrl() {
        return PinterestClient.API_BASE + "/oauth/token";
    }

    @Override
    public String clientIdProperty() {
        return "PINTEREST_APP_ID";
    }

    @Override
    public String clientSecretProperty() {
        return "PINTEREST_APP_SECRET";
    }

    /** Pinterest reviews Conductor's app once; every workspace authorizes through it. */
    @Override
    public AppOwnership appOwnership() {
        return AppOwnership.DEPLOYMENT_ONLY;
    }

    /**
     * Pinterest's token endpoint reports failures as {@code Pinterest.Lib.Error} ({@code {code, message}}),
     * never as an RFC 6749 {@code invalid_grant} (its OpenAPI spec lists 400, 401, 403, 404 and 429 for
     * {@code /oauth/token}). A 400 or 401 from the refresh grant means the refresh token (or the client)
     * was refused, which retrying cannot fix. 403 and 404 are left transient: they describe the app or the
     * endpoint, not this token, and a wrong reconnect prompt costs the user more than one more attempt.
     */
    @Override
    public boolean isRefreshTokenRejected(int status, String body) {
        return status == 400 || status == 401;
    }

    /** Pinterest's token endpoint authenticates the client with HTTP Basic, not form fields. */
    @Override
    public TokenEndpointAuth tokenEndpointAuth() {
        return TokenEndpointAuth.CLIENT_SECRET_BASIC;
    }

    @Override
    public String scopeDelimiter() {
        return ",";
    }

    /** No {@code access_type}/{@code prompt}: Pinterest issues a refresh token without being asked. */
    @Override
    public Map<String, String> extraAuthorizationParams() {
        return Map.of();
    }

    /**
     * Reads the account behind the fresh token and records its non-secret facts. A personal (PINNER)
     * account still connects, because Pinterest only restricts them for apps registered after
     * Sep 14 2026; its type is stored so later phases can warn. The tokens are kept as exchanged.
     */
    @Override
    public OAuthCompletion completeAuthorization(OAuthCompletionRequest request) {
        String accessToken = request == null ? null : request.accessToken();
        if (accessToken == null || accessToken.isBlank()) {
            throw new IllegalStateException("Pinterest authorization returned no access token");
        }
        PinterestUserAccount account;
        try {
            account = client.getUserAccount(accessToken);
        } catch (PinterestApiException e) {
            if (e.isPinnerDataAccessDenied()) {
                throw new IllegalStateException(BUSINESS_ACCOUNT_REQUIRED, e);
            }
            throw e;
        }

        Map<String, Object> config = new LinkedHashMap<>();
        putIfPresent(config, CONFIG_ACCOUNT_ID, account.id());
        putIfPresent(config, CONFIG_USERNAME, account.username());
        putIfPresent(config, CONFIG_ACCOUNT_TYPE, account.accountType());
        putIfPresent(config, CONFIG_BUSINESS_NAME, account.businessName());
        putIfPresent(config, CONFIG_PROFILE_IMAGE, account.profileImage());

        cacheBoards(accessToken, config);

        if (!account.isBusiness()) {
            log.warn("Pinterest account {} connected as a non-business account (type={}); Pinterest may deny "
                    + "this app access to personal accounts", account.username(), account.accountType());
        }
        String label = account.username() == null || account.username().isBlank() ? null : "@" + account.username();
        return new OAuthCompletion(null, null, label, config);
    }

    /** Best-effort: the picker and gate degrade gracefully without the cache, so a failure here never blocks connecting. */
    private void cacheBoards(String accessToken, Map<String, Object> config) {
        try {
            config.put(CONFIG_BOARDS, boardRows(client.listBoards(accessToken)));
        } catch (RuntimeException e) {
            log.warn("Could not cache Pinterest boards at connect time: {}", e.getMessage());
        }
    }

    /** The cached shape of a board list: non-secret, and only what a picker and the gate need. */
    static List<Map<String, Object>> boardRows(List<PinterestBoard> boards) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (PinterestBoard board : boards) {
            if (board.id() == null || board.id().isBlank()) {
                continue;
            }
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", board.id());
            row.put("name", board.name());
            row.put("privacy", board.privacy());
            rows.add(row);
        }
        return rows;
    }

    /** {@inheritDoc} See {@link #PUBLISH_TIMEOUT}. */
    @Override
    public Optional<Duration> getInvocationTimeout() {
        return Optional.of(PUBLISH_TIMEOUT);
    }

    /**
     * A Pinterest user id is global rather than app-scoped, so it identifies the account across an app
     * change (unlike TikTok's per-app open_id).
     */
    @Override
    public Optional<String> accountIdentity(Map<String, Object> config) {
        if (config == null || !(config.get(CONFIG_ACCOUNT_ID) instanceof String id) || id.isBlank()) {
            return Optional.empty();
        }
        return Optional.of(id);
    }

    @Override
    public ActionResult invoke(String actionId, Map<String, Object> input, ConnectionContext ctx) {
        if (PinterestPublishAction.ACTION_PUBLISH.equals(actionId)) {
            return publishAction.publish(input, ctx);
        }
        if (PinterestPublishAction.ACTION_GET_PIN.equals(actionId)) {
            return publishAction.getPin(input, ctx);
        }
        if (PinterestPostMetrics.ACTION_GET_PIN_METRICS.equals(actionId)) {
            return postMetrics.get(input, ctx);
        }
        if (!ACTION_LIST_BOARDS.equals(actionId) && !ACTION_GET_ACCOUNT.equals(actionId)) {
            // A returned error is PERMANENT per the ActionConnector contract.
            return ActionResult.error("Unknown Pinterest action: " + actionId);
        }
        if (ctx == null || ctx.accessToken() == null || ctx.accessToken().isBlank()) {
            return ActionResult.error("This Pinterest connection has no access token; reconnect the account");
        }
        try {
            return ACTION_LIST_BOARDS.equals(actionId)
                    ? listBoards(ctx.accessToken())
                    : getAccount(ctx.accessToken());
        } catch (PinterestApiException e) {
            if (e.isTransient()) {
                throw e;
            }
            return ActionResult.error(permanentMessage(e));
        }
    }

    private ActionResult listBoards(String accessToken) {
        return ActionResult.ok(Map.of("boards", boardRows(client.listBoards(accessToken))));
    }

    private ActionResult getAccount(String accessToken) {
        PinterestUserAccount account = client.getUserAccount(accessToken);
        Map<String, Object> out = new LinkedHashMap<>();
        putIfPresent(out, CONFIG_ACCOUNT_ID, account.id());
        putIfPresent(out, CONFIG_USERNAME, account.username());
        putIfPresent(out, CONFIG_ACCOUNT_TYPE, account.accountType());
        putIfPresent(out, CONFIG_BUSINESS_NAME, account.businessName());
        putIfPresent(out, CONFIG_PROFILE_IMAGE, account.profileImage());
        putIfPresent(out, "followerCount", account.followerCount());
        return ActionResult.ok(out);
    }

    private static String permanentMessage(PinterestApiException e) {
        if (e.isPinnerDataAccessDenied()) {
            return BUSINESS_ACCOUNT_REQUIRED;
        }
        return PinterestErrors.permanentMessage(e, "missing scope or account not permitted");
    }

    // ---- ChannelMetricsSource: account stats for the Social overview ----------------------------------

    @Override
    public MetricChannel channel() { return MetricChannel.SOCIAL; }

    /**
     * Pinterest serves 90 days of history, so the first pull fills the overview's trailing window at once
     * (one less than the API's limit; see {@link PinterestChannelMetrics#BACKFILL_DAYS}).
     */
    @Override
    public int backfillDays() { return PinterestChannelMetrics.BACKFILL_DAYS; }

    /**
     * Data lands one to two days late, and a day can become READY later still, so the last five days are
     * re-read until Pinterest marks them ready.
     */
    @Override
    public int trailingDays() { return 5; }

    /** One chunk covers the whole 90 day window the API allows. */
    @Override
    public int maxDaysPerPull() { return PinterestChannelMetrics.MAX_WINDOW_DAYS; }

    /** Platforms are a closed set; a platform skipped this pull keeps the value stored earlier. */
    @Override
    public boolean prunesMissingDimensions() { return false; }

    /** Followers is the reading at pull time; every other metric is a daily flow Pinterest finalises. */
    @Override
    public boolean snapshot(String metric) { return PinterestChannelMetrics.FOLLOWERS.equals(metric); }

    /**
     * Organic daily analytics (final days only) plus today's follower count; see
     * {@link PinterestChannelMetrics} for the mapping. Every pull also exercises the access token, so the
     * OAuth refresh runs well inside the 60 days an unused Pinterest refresh token lives.
     */
    @Override
    public List<ChannelMetricPoint> pullDaily(ConnectionContext ctx, LocalDate from, LocalDate to) {
        return channelMetrics.pullDaily(ctx, from, to);
    }

    private static void putIfPresent(Map<String, Object> target, String key, Object value) {
        if (value != null && !(value instanceof String s && s.isBlank())) {
            target.put(key, value);
        }
    }
}
