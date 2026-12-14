package com.conductor.integration;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Implemented by connectors that authenticate via the shared OAuth2 authorization-code flow
 * ({@link com.conductor.service.OAuthFlowService}). The flow service looks the connector up in the
 * {@link ConnectorRegistry} and asks it for the scopes, endpoints, and credential config to drive the
 * consent screen and token exchange — none of that lives in the flow service itself.
 *
 * <p>The default methods describe Google's OAuth2 flow, since every connector today authenticates
 * against Google. A non-Google provider overrides {@link #authorizationUrl()}, {@link #tokenUrl()},
 * {@link #clientIdProperty()}, {@link #clientSecretProperty()}, and {@link #extraAuthorizationParams()}.
 *
 * <p><b>Every method here defaults to the exact behaviour the flow service had before it was
 * generalized.</b> That is the contract: a connector that overrides nothing produces a byte-for-byte
 * identical consent URL and token body to the pre-seam implementation, so adding a hook can never
 * perturb an existing Google connector.
 *
 * <p>Three families of hook exist beyond the endpoint declarations:
 * <ul>
 *   <li><b>Parameter naming</b> — {@link #clientIdParamName()} and {@link #scopeDelimiter()}, for
 *       providers that deviate from RFC 6749's spelling (TikTok names the client identifier
 *       {@code client_key} and requires comma-separated scopes).</li>
 *   <li><b>Post-exchange completion</b> — {@link #completeAuthorization(OAuthCompletionRequest)},
 *       where a connector does provider-specific work after the code exchange (swapping for a
 *       longer-lived token, reading the account identity) and contributes non-secret connection
 *       config.</li>
 *   <li><b>Account selection</b> — {@link #requiresAccountSelection()} and
 *       {@link #listAuthorizableAccounts(String)}, for providers whose grant covers several
 *       publishable accounts and where a human must pick one before the connection is usable.</li>
 *   <li><b>Credential ownership</b>: {@link #appOwnership()}, for whether a provider's app is
 *       registered once by the deployment or must be the workspace's own.</li>
 * </ul>
 */
public interface OAuth2Connector extends Connector {
    /** OAuth2 scopes this connector needs, e.g. {@code https://www.googleapis.com/auth/webmasters.readonly}. */
    List<String> oauthScopes();

    /**
     * Scopes to request when authorizing under {@code environment} ({@link #ENVIRONMENT_PRODUCTION} or
     * {@link #ENVIRONMENT_SANDBOX}). Defaults to {@link #oauthScopes()} for every environment.
     */
    default List<String> oauthScopes(String environment) {
        return oauthScopes();
    }

    /** Authorization endpoint the user is redirected to for consent. */
    default String authorizationUrl() {
        return "https://accounts.google.com/o/oauth2/v2/auth";
    }

    /** Token endpoint used for both the authorization-code exchange and refresh-token grant. */
    default String tokenUrl() {
        return "https://oauth2.googleapis.com/token";
    }

    /** Name of the environment/config property holding this provider's OAuth client ID. */
    default String clientIdProperty() {
        return "GOOGLE_OAUTH_CLIENT_ID";
    }

    /** Name of the environment/config property holding this provider's OAuth client secret. */
    default String clientSecretProperty() {
        return "GOOGLE_OAUTH_CLIENT_SECRET";
    }

    /** Connection config key holding the app environment a connection was authorized under. */
    String APP_ENVIRONMENT_KEY = "appEnvironment";
    String ENVIRONMENT_PRODUCTION = "production";
    String ENVIRONMENT_SANDBOX = "sandbox";

    /** Sandbox-app counterpart of {@link #clientIdProperty()}; null when the connector has no sandbox app. */
    default String sandboxClientIdProperty() {
        return null;
    }

    /** Sandbox-app counterpart of {@link #clientSecretProperty()}; null when the connector has no sandbox app. */
    default String sandboxClientSecretProperty() {
        return null;
    }

    /**
     * Who is allowed to own the OAuth <em>app</em> (as opposed to the per-connection grant a member
     * authorizes) this connector authenticates as. {@link com.conductor.service
     * .ConnectorAppCredentialService} reads this to decide whether a project's own stored row, the
     * deployment's environment variables, or only the deployment may ever supply the app's client id
     * and secret.
     */
    enum AppOwnership {
        /**
         * The app belongs to the deployment and only the deployment: Conductor registers one app,
         * gets it reviewed once, and every workspace's members authorize through it. This is the
         * shape for a platform whose review process is expensive and slow to repeat per workspace and
         * whose API has no per-workspace app quota that would make sharing one app a problem: TikTok's
         * content-posting audit and Meta's App Review are both reviews of the <em>app</em>, not of any
         * one workspace's use of it, so one reviewed app can carry every workspace's traffic. For this
         * ownership, {@link com.conductor.service.ConnectorAppCredentialService} never even looks for
         * a project row (a stale one left over from before a connector's ownership changed must never
         * win), and a project can never store or clear one of its own.
         */
        DEPLOYMENT_ONLY,
        /**
         * The app must belong to the workspace: a deployment-wide app is never a valid stand-in. This
         * is the shape for a platform whose verification and quota are tied to one client the
         * workspace itself owns, so sharing Conductor's own app across workspaces would not be valid
         * for it. No connector uses it today: YouTube moved to {@link #DEPLOYMENT_ONLY} with its own
         * Google client. A project with no row of its own simply cannot connect.
         */
        WORKSPACE_ONLY,
        /**
         * Either may supply the app: a project's own stored row wins if present, and the deployment's
         * environment variables are a valid fallback otherwise. This is the default and describes the
         * Google family (GSC, GCP Billing, and any Google-backed connector that does not opt into
         * {@link #WORKSPACE_ONLY}); those apps are registered once by whoever runs the deployment, and
         * a workspace that has entered nothing of its own is meant to inherit them.
         */
        WORKSPACE_OR_DEPLOYMENT
    }

    /**
     * See {@link AppOwnership}. Defaults to {@link AppOwnership#WORKSPACE_OR_DEPLOYMENT}, which is
     * the exact behaviour every connector had before this hook existed, so a connector that overrides
     * nothing is unaffected.
     */
    default AppOwnership appOwnership() {
        return AppOwnership.WORKSPACE_OR_DEPLOYMENT;
    }

    /**
     * Name the provider gives the client-identifier parameter, on both the consent URL and the
     * token/refresh request bodies. RFC 6749 calls it {@code client_id} and nearly every provider
     * follows; TikTok calls it {@code client_key}. The client <i>secret</i> parameter is
     * {@code client_secret} everywhere encountered so far, so it has no equivalent hook.
     */
    default String clientIdParamName() {
        return "client_id";
    }

    /**
     * Delimiter used to join {@link #oauthScopes()} into the consent URL's {@code scope} parameter.
     * RFC 6749 specifies a space; TikTok's {@code /v2/auth/authorize/} requires a comma and silently
     * grants only part of the request otherwise.
     */
    default String scopeDelimiter() {
        return " ";
    }

    /**
     * How the client authenticates itself to {@link #tokenUrl()}, named after RFC 7591's
     * {@code token_endpoint_auth_method}.
     */
    enum TokenEndpointAuth {
        /** {@code client_id}/{@code client_secret} as form fields in the request body (the default). */
        CLIENT_SECRET_POST,
        /**
         * HTTP Basic: {@code Authorization: Basic base64(clientId:clientSecret)}, with no client
         * credentials in the body. Pinterest requires this.
         */
        CLIENT_SECRET_BASIC
    }

    /**
     * How the code exchange and the refresh grant authenticate the client at {@link #tokenUrl()}.
     * Defaults to {@link TokenEndpointAuth#CLIENT_SECRET_POST}, the pre-existing behaviour, so a
     * connector that overrides nothing is unchanged. With {@link TokenEndpointAuth#CLIENT_SECRET_BASIC}
     * the secret travels only in the {@code Authorization} header.
     */
    default TokenEndpointAuth tokenEndpointAuth() {
        return TokenEndpointAuth.CLIENT_SECRET_POST;
    }

    /**
     * Whether the provider's answer to a refresh-token grant means this refresh token is dead for good, so
     * the connection must be re-authorized rather than retried. The default is RFC 6749's
     * {@code invalid_grant} appearing in the response body, which is how Google and TikTok say it.
     *
     * <p>A provider that does not speak RFC 6749 errors overrides this. Pinterest's token endpoint answers
     * with its own {@code {code, message}} body and never names {@code invalid_grant}, so it keys on the
     * status instead. Only called for a client error (4xx) of the refresh grant: a 5xx or a network failure
     * is transient by definition and never reaches here.
     *
     * @param status the HTTP status of the refresh grant's response
     * @param body   the response body, possibly null or empty
     */
    default boolean isRefreshTokenRejected(int status, String body) {
        return body != null && body.contains("invalid_grant");
    }

    /** Extra query params appended to the consent URL, in iteration order. */
    default Map<String, String> extraAuthorizationParams() {
        Map<String, String> params = new LinkedHashMap<>();
        params.put("access_type", "offline");
        params.put("prompt", "consent");
        return params;
    }

    /**
     * One account the authorizing grant covers, for the post-consent account picker. Carries only
     * non-secret identity — a per-account credential (a Meta Page access token, say) is deliberately
     * withheld here and only materialized inside
     * {@link #completeAuthorization(OAuthCompletionRequest)}, which routes it to the encrypted slot.
     *
     * @param id    provider-side identifier the admin's choice is expressed as
     * @param label human-readable name shown in the picker
     */
    record OAuthAccount(String id, String label) {}

    /**
     * What the flow service hands the completion hook: the credentials the code exchange just
     * produced, plus the account the admin picked (null when the connector needs no selection, or
     * when the callback runs before the picker), plus the <em>app</em> credentials the exchange ran as.
     *
     * <p>{@link #clientId()}/{@link #clientSecret()} are here because a completion hook sometimes has to
     * call the provider <b>as the application</b> rather than as the user — Meta's long-lived token
     * exchange is the case in hand. Resolving them again inside the connector would read the deployment
     * environment and so could authenticate as a different app than the one the user just consented to;
     * carrying them forward means completion and consent are always the same app. Null only for a
     * connector using {@link #usesStubAuthorization()}, which has no provider to present them to.
     */
    record OAuthCompletionRequest(String accessToken, String refreshToken, String selectedAccountId,
                                  String clientId, String clientSecret) {

        /** A completion with no app credentials, for a stub flow or a hook that never needs them. */
        public OAuthCompletionRequest(String accessToken, String refreshToken, String selectedAccountId) {
            this(accessToken, refreshToken, selectedAccountId, null, null);
        }
    }

    /**
     * What the completion hook contributes back. The split is the whole point: {@link #accessToken()}
     * and {@link #refreshToken()} are credentials and are persisted through
     * {@code ConnectionService.storeTokens} (per-connection DEK envelope encryption), while
     * {@link #config()} is plaintext JSON on the connection row and must therefore hold only
     * non-secret identifiers.
     *
     * <p>A null {@code accessToken}/{@code refreshToken} means "keep what the code exchange
     * returned" — which is what the no-op default reports, leaving today's behaviour untouched.
     *
     * @param label optional display label for the connection, so two accounts on one platform stay
     *              distinguishable in the UI; null keeps the default label
     */
    record OAuthCompletion(String accessToken, String refreshToken, String label, Map<String, Object> config) {
        public OAuthCompletion {
            config = config == null ? Map.of() : Map.copyOf(config);
        }

        /** The no-op outcome: keep the exchanged tokens, contribute no config. */
        public static OAuthCompletion unchanged() {
            return new OAuthCompletion(null, null, null, Map.of());
        }

        public static OAuthCompletion of(String accessToken, String label, Map<String, Object> config) {
            return new OAuthCompletion(accessToken, null, label, config);
        }
    }

    /**
     * Provider-specific work after the shared authorization-code exchange — swapping a short-lived
     * token for a long-lived one, resolving the account identity, reading per-account capabilities.
     *
     * <p>Default is a no-op that keeps the exchanged tokens and contributes no config, so a connector
     * that does not implement it (every Google connector today) behaves exactly as before.
     *
     * <p>Throwing from here fails the whole connect rather than leaving a half-built connection: a
     * connection whose account identity could not be established can never publish.
     */
    default OAuthCompletion completeAuthorization(OAuthCompletionRequest request) {
        return OAuthCompletion.unchanged();
    }

    /**
     * Whether a human must choose which of several accounts this grant maps to before the connection
     * is usable — Meta, whose grant covers every Page the user administers, is the case this exists
     * for. Connectors whose grant resolves exactly one account (YouTube's {@code mine=true}, TikTok's
     * creator) leave this false and complete in the callback.
     *
     * <p>Deliberately declarative rather than derived from {@link ConnectorSpec#fields()}: the
     * existing Google connectors also declare required user-input fields (GSC's {@code siteUrl},
     * gcp-billing's {@code bqDatasetName}), but those are picked from their own dashboards <i>after</i>
     * the connection is complete, not as a gate on it. Inferring from the spec would reroute their
     * callbacks and change behaviour that must not change.
     */
    default boolean requiresAccountSelection() {
        return false;
    }

    /**
     * Accounts the grant covers, for the picker. Only called when {@link #requiresAccountSelection()}
     * is true; the default returns none so an ordinary single-account connector needs no override.
     */
    default List<OAuthAccount> listAuthorizableAccounts(String accessToken) {
        return List.of();
    }

    /**
     * Whether {@code config} — the connection's stored, non-secret identifiers — already names the account
     * this connection acts as. Only meaningful when {@link #requiresAccountSelection()} is true, so the
     * default says yes and an ordinary single-account connector needs no override.
     *
     * <p>This exists because a parked connection is otherwise invisible: the callback stores the grant
     * before the picker runs, so a picker that errored or a tab closed on it leaves a row that is ACTIVE,
     * holds a token, and can never publish. The connector is the only party that knows which config key
     * the selection writes, hence it answers rather than the flow service guessing.
     */
    default boolean accountSelected(Map<String, Object> config) {
        return true;
    }

    /**
     * A stable identifier of the external account a connection acts as, read from the connection's
     * non-secret {@code config} — used only to recognise a re-authorization of an account that is
     * already connected, so the flow service refreshes the existing row instead of adding a second one
     * for the same account. Empty (the default) means the connector has no such identifier, and every
     * authorization of a multi-connection connector then adds a row, exactly as before this hook existed.
     *
     * <p>Pick an identifier that survives a change of OAuth <em>app</em>: TikTok's {@code open_id} is
     * scoped per app (sandbox vs production), so the creator's username is the identity, not the id.
     * Never consulted for a single-instance connector, which reuses its one row regardless.
     */
    default Optional<String> accountIdentity(Map<String, Object> config) {
        return Optional.empty();
    }

    /**
     * Endpoint that revokes the user's grant (RFC 7009 style: a form POST of {@code token=<token>}),
     * or empty (the default) when the connector does not revoke on disconnect.
     * {@link com.conductor.service.OAuthRevocationService} calls it after a member disconnects, so the
     * app disappears from the user's provider-side account connections.
     *
     * <p>Only YouTube opts in today (Google: {@code https://oauth2.googleapis.com/revoke}), because
     * YouTube Developer Policies and Google's OAuth review expect it. The GSC and GCP Billing Google
     * connectors could adopt it later; they are deliberately unchanged. A connector that returns a URL
     * must also declare {@link #accountIdentityConfigKey()}: a revoke kills the whole grant for that
     * user and client, so it is skipped while another connection still uses the same account.
     */
    default Optional<String> revocationUrl() {
        return Optional.empty();
    }

    /**
     * The key in a connection's non-secret config that holds the external account's id (YouTube's
     * {@code channelId}), so other connections to the same account can be found by a config lookup.
     * Empty (the default) means unknown; {@link com.conductor.service.OAuthRevocationService} then
     * refuses to revoke, since it cannot rule out another connection sharing the grant.
     */
    default Optional<String> accountIdentityConfigKey() {
        return Optional.empty();
    }

    /**
     * Whether this connector authorizes against no provider at all: the flow service then skips the
     * client-credential requirement, sends the browser straight back to its own callback with a
     * synthetic code, and answers the code-for-token exchange with canned tokens instead of a POST.
     * Everything downstream — the state row, {@link #completeAuthorization(OAuthCompletionRequest)},
     * the account picker, token storage, config persistence — runs exactly as it does for a real
     * provider, because the point of a stub authorization is to exercise that path, not to skip it.
     *
     * <p>Named for what it is rather than where it is used. "Stub" and not "offline" because OAuth2
     * already spends the word {@code offline} on {@code access_type=offline}, which is about refresh
     * tokens and unrelated.
     *
     * <p><b>This is deliberately a property of the connector implementation and of nothing else.</b>
     * There is no property, env var or bean that can turn it on — a connector must override this
     * method — and the only overrides in the codebase are the {@code @Profile("local")} stubs, so a
     * production deployment cannot reach the stub path through configuration. The default is false,
     * which leaves every real connector byte-for-byte unaffected.
     */
    default boolean usesStubAuthorization() {
        return false;
    }
}
