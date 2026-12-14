package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionConnector;
import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorCategory;
import com.conductor.integration.ConnectorConfigField;
import com.conductor.integration.ConnectorMetadata;
import com.conductor.integration.ConnectorSpec;
import com.conductor.integration.FieldType;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import com.conductor.integration.connector.pinterest.model.PinterestBoard;
import com.conductor.integration.connector.pinterest.model.PinterestUserAccount;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Pinterest connector: one connected Pinterest account per connection, via API v5. This is the OAuth +
 * account + boards skeleton; publishing and metrics build on it.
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
public class PinterestConnector implements OAuth2Connector, ActionConnector {

    static final String CONFIG_ACCOUNT_ID = "accountId";
    static final String CONFIG_USERNAME = "username";
    static final String CONFIG_ACCOUNT_TYPE = "accountType";
    static final String CONFIG_BUSINESS_NAME = "businessName";
    static final String CONFIG_PROFILE_IMAGE = "profileImage";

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

    private static final Logger log = LoggerFactory.getLogger(PinterestConnector.class);

    private final PinterestClient client;

    public PinterestConnector() {
        this(new PinterestClient());
    }

    PinterestConnector(PinterestClient client) {
        this.client = client;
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

        if (!account.isBusiness()) {
            log.warn("Pinterest account {} connected as a non-business account (type={}); Pinterest may deny "
                    + "this app access to personal accounts", account.username(), account.accountType());
        }
        String label = account.username() == null || account.username().isBlank() ? null : "@" + account.username();
        return new OAuthCompletion(null, null, label, config);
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
        List<Map<String, Object>> boards = new ArrayList<>();
        for (PinterestBoard board : client.listBoards(accessToken)) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", board.id());
            row.put("name", board.name());
            row.put("privacy", board.privacy());
            boards.add(row);
        }
        return ActionResult.ok(Map.of("boards", boards));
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
        if (e.status() == 401) {
            return "Pinterest rejected the access token (expired or revoked); reconnect the account. " + e.getMessage();
        }
        if (e.status() == 403) {
            return "Pinterest denied access (missing scope or account not permitted); reconnect the account "
                    + "and grant every requested permission. " + e.getMessage();
        }
        return e.getMessage();
    }

    private static void putIfPresent(Map<String, Object> target, String key, Object value) {
        if (value != null && !(value instanceof String s && s.isBlank())) {
            target.put(key, value);
        }
    }
}
