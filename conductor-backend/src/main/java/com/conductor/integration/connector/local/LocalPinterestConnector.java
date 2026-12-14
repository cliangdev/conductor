package com.conductor.integration.connector.local;

import com.conductor.integration.ActionConnector;
import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorCategory;
import com.conductor.integration.ConnectorConfigField;
import com.conductor.integration.ConnectorMetadata;
import com.conductor.integration.ConnectorSpec;
import com.conductor.integration.FieldType;
import com.conductor.integration.OAuth2Connector;
import org.springframework.context.annotation.Primary;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * The {@code local} profile's stand-in for {@code PinterestConnector}: same connector id, same non-secret
 * config keys, canned data, and <b>nothing here touches the network</b> (no {@code PinterestClient}, no
 * {@code RestTemplate}). {@link #usesStubAuthorization()} sends the browser straight back to the callback
 * with a canned token exchange, so the connect flow runs without a Pinterest app.
 *
 * <p>The OAuth declarations mirror the real connector's (HTTP Basic client auth, comma-separated scopes,
 * no extra consent params). They are inert here, but keep a locally built consent URL faithful.
 */
@Component
@Profile("local")
@Primary
public class LocalPinterestConnector implements OAuth2Connector, ActionConnector {

    static final String CONFIG_ACCOUNT_ID = "accountId";
    static final String CONFIG_USERNAME = "username";
    static final String CONFIG_ACCOUNT_TYPE = "accountType";
    static final String CONFIG_BUSINESS_NAME = "businessName";
    static final String CONFIG_PROFILE_IMAGE = "profileImage";

    static final String LOCAL_ACCOUNT_ID = "local-pinterest-1";
    static final String LOCAL_USERNAME = "local-pinterest";
    static final String LOCAL_BUSINESS_NAME = "Local Pinterest";
    static final long LOCAL_FOLLOWER_COUNT = 1280L;

    private static final String ACTION_LIST_BOARDS = "list_boards";
    private static final String ACTION_GET_ACCOUNT = "get_account";

    /** Three boards, one per privacy level Pinterest reports. */
    static final List<Map<String, Object>> BOARDS = List.of(
            board("local-board-1", "Weeknight dinners", "PUBLIC"),
            board("local-board-2", "Meal prep ideas", "PUBLIC"),
            board("local-board-3", "Drafts", "SECRET"));

    @Override
    public String getId() { return "pinterest"; }

    @Override
    public ConnectorMetadata getMetadata() {
        return new ConnectorMetadata("pinterest", "Pinterest", ConnectorCategory.MARKETING,
                "Publish Pins to a connected Pinterest business account", "PI");
    }

    @Override
    public ConnectorSpec getSpec() {
        // Field-for-field the real connector's spec, so the hub renders a local connection identically.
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
        return List.of("user_accounts:read", "boards:read", "boards:write", "pins:read", "pins:write");
    }

    @Override
    public String authorizationUrl() { return "https://www.pinterest.com/oauth/"; }

    @Override
    public String tokenUrl() { return "https://api.pinterest.com/v5/oauth/token"; }

    @Override
    public String clientIdProperty() { return "PINTEREST_APP_ID"; }

    @Override
    public String clientSecretProperty() { return "PINTEREST_APP_SECRET"; }

    @Override
    public TokenEndpointAuth tokenEndpointAuth() { return TokenEndpointAuth.CLIENT_SECRET_BASIC; }

    @Override
    public String scopeDelimiter() { return ","; }

    @Override
    public Map<String, String> extraAuthorizationParams() { return Map.of(); }

    @Override
    public boolean usesStubAuthorization() { return true; }

    @Override
    public AppOwnership appOwnership() { return AppOwnership.DEPLOYMENT_ONLY; }

    /** Reads the fake account without a call out; the token is passed through untouched. */
    @Override
    public OAuthCompletion completeAuthorization(OAuthCompletionRequest request) {
        Map<String, Object> config = new LinkedHashMap<>();
        config.put(CONFIG_ACCOUNT_ID, LOCAL_ACCOUNT_ID);
        config.put(CONFIG_USERNAME, LOCAL_USERNAME);
        config.put(CONFIG_ACCOUNT_TYPE, "BUSINESS");
        config.put(CONFIG_BUSINESS_NAME, LOCAL_BUSINESS_NAME);
        return new OAuthCompletion(request != null ? request.accessToken() : null,
                request != null ? request.refreshToken() : null, "@" + LOCAL_USERNAME, config);
    }

    @Override
    public Optional<String> accountIdentity(Map<String, Object> config) {
        if (config == null || !(config.get(CONFIG_ACCOUNT_ID) instanceof String id) || id.isBlank()) {
            return Optional.empty();
        }
        return Optional.of(id);
    }

    @Override
    public ActionResult invoke(String actionId, Map<String, Object> input, ConnectionContext ctx) {
        if (ACTION_LIST_BOARDS.equals(actionId)) {
            return ActionResult.ok(Map.of("boards", BOARDS));
        }
        if (ACTION_GET_ACCOUNT.equals(actionId)) {
            Map<String, Object> out = new LinkedHashMap<>();
            out.put(CONFIG_ACCOUNT_ID, LOCAL_ACCOUNT_ID);
            out.put(CONFIG_USERNAME, LOCAL_USERNAME);
            out.put(CONFIG_ACCOUNT_TYPE, "BUSINESS");
            out.put(CONFIG_BUSINESS_NAME, LOCAL_BUSINESS_NAME);
            out.put("followerCount", LOCAL_FOLLOWER_COUNT);
            return ActionResult.ok(out);
        }
        return ActionResult.error("Unknown Pinterest action: " + actionId);
    }

    private static Map<String, Object> board(String id, String name, String privacy) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", id);
        row.put("name", name);
        row.put("privacy", privacy);
        return row;
    }
}
