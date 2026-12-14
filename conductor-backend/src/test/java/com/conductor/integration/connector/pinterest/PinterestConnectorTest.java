package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.ConnectorCategory;
import com.conductor.integration.OAuth2Connector;
import com.conductor.integration.OAuth2Connector.OAuthCompletion;
import com.conductor.integration.OAuth2Connector.OAuthCompletionRequest;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class PinterestConnectorTest {

    private static final String TOKEN = "pina_access_token";
    private static final String BASE = "https://pinterest.test/v5";

    private MockRestServiceServer server;
    private PinterestConnector connector;

    @BeforeEach
    void setUp() {
        RestTemplate restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        connector = new PinterestConnector(new PinterestClient(restTemplate, BASE));
    }

    private static ConnectionContext ctx() {
        return new ConnectionContext("proj", "pinterest", "conn-1", TOKEN, "pinr_refresh", null, Map.of(), null);
    }

    private void expectBoards() {
        server.expect(requestTo(BASE + "/boards?page_size=250")).andExpect(method(HttpMethod.GET))
                .andRespond(withSuccess("""
                        {"items":[{"id":"b1","name":"Dinners","privacy":"PUBLIC","pin_count":4},
                                  {"id":"b2","name":"Drafts","privacy":"SECRET"}],"bookmark":null}""",
                        MediaType.APPLICATION_JSON));
    }

    private static final String BUSINESS_ACCOUNT = """
            {"id":"1234567","username":"rexipeio","account_type":"BUSINESS","business_name":"Rexipe",
             "profile_image":"https://i.pinimg.com/avatar.jpg","follower_count":42,"board_count":3}""";
    private static final String PINNER_ACCOUNT = """
            {"id":"7654321","username":"someone","account_type":"PINNER","profile_image":"https://i.pinimg.com/p.jpg"}""";

    // ---- authorization metadata --------------------------------------------------------------------

    @Test
    void authorizationMetadataMatchesPinterestsOAuthContract() {
        assertThat(connector.getId()).isEqualTo("pinterest");
        assertThat(connector.getMetadata().name()).isEqualTo("Pinterest");
        assertThat(connector.getMetadata().category()).isEqualTo(ConnectorCategory.MARKETING);
        assertThat(connector.authorizationUrl()).isEqualTo("https://www.pinterest.com/oauth/");
        assertThat(connector.tokenUrl()).isEqualTo("https://api.pinterest.com/v5/oauth/token");
        assertThat(connector.clientIdProperty()).isEqualTo("PINTEREST_APP_ID");
        assertThat(connector.clientSecretProperty()).isEqualTo("PINTEREST_APP_SECRET");
        assertThat(connector.tokenEndpointAuth()).isEqualTo(OAuth2Connector.TokenEndpointAuth.CLIENT_SECRET_BASIC);
        assertThat(connector.scopeDelimiter()).isEqualTo(",");
        assertThat(connector.extraAuthorizationParams()).isEmpty();
        assertThat(connector.appOwnership()).isEqualTo(OAuth2Connector.AppOwnership.DEPLOYMENT_ONLY);
        assertThat(connector.oauthScopes()).containsExactly(
                "user_accounts:read", "boards:read", "boards:write", "pins:read", "pins:write");
        assertThat(connector.revocationUrl()).isEmpty();
        assertThat(connector.getSpec().singleInstance()).isFalse();
    }

    @Test
    void aRefreshGrantRejectedWith400Or401IsADeadRefreshTokenAlthoughPinterestNeverSaysInvalidGrant() {
        // Pinterest.Lib.Error is {code, message}; the default invalid_grant body check would miss all of these.
        String body = "{\"code\":2,\"message\":\"Invalid refresh token\"}";
        assertThat(connector.isRefreshTokenRejected(400, body)).isTrue();
        assertThat(connector.isRefreshTokenRejected(401, body)).isTrue();
        assertThat(connector.isRefreshTokenRejected(401, null)).isTrue();
        // A rate limit, a missing endpoint or an app-level refusal does not condemn the token.
        assertThat(connector.isRefreshTokenRejected(429, body)).isFalse();
        assertThat(connector.isRefreshTokenRejected(403, body)).isFalse();
        assertThat(connector.isRefreshTokenRejected(404, body)).isFalse();
    }

    @Test
    void channelMetricsRereadTheLastFiveDays() {
        assertThat(connector.trailingDays()).isEqualTo(5);
    }

    @Test
    void toolSpecDeclaresTheFiveActionsAndBothMetricsFeeds() {
        assertThat(connector.getActions()).extracting(a -> a.id())
                .containsExactly("list_boards", "get_account", "publish_pin", "get_pin", "get_pin_metrics");
        assertThat(connector.getToolSpec().ingest()).extracting(i -> i.id())
                .containsExactly("post_metrics", "channel_metrics");
    }

    // ---- completeAuthorization ---------------------------------------------------------------------

    @Test
    void completeAuthorization_mapsABusinessAccountToConfigAndLabel() {
        server.expect(requestTo(BASE + "/user_account")).andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", "Bearer " + TOKEN))
                .andRespond(withSuccess(BUSINESS_ACCOUNT, MediaType.APPLICATION_JSON));
        expectBoards();

        OAuthCompletion completion = connector.completeAuthorization(
                new OAuthCompletionRequest(TOKEN, "pinr_refresh", null));

        assertThat(completion.config())
                .containsEntry("accountId", "1234567")
                .containsEntry("username", "rexipeio")
                .containsEntry("accountType", "BUSINESS")
                .containsEntry("businessName", "Rexipe")
                .containsEntry("profileImage", "https://i.pinimg.com/avatar.jpg");
        assertThat(completion.label()).isEqualTo("@rexipeio");
        // The boards are cached on the connection for the picker and the approval gate: id, name, privacy only.
        assertThat(completion.config().get("boards")).isEqualTo(List.of(
                Map.of("id", "b1", "name", "Dinners", "privacy", "PUBLIC"),
                Map.of("id", "b2", "name", "Drafts", "privacy", "SECRET")));
        // Null means "keep the exchanged tokens": a connector must not swap a rotating token out.
        assertThat(completion.accessToken()).isNull();
        assertThat(completion.refreshToken()).isNull();
        assertThat(connector.accountIdentity(completion.config())).contains("1234567");
        server.verify();
    }

    @Test
    void completeAuthorization_stillConnectsAPinnerAccountAndRecordsItsType() {
        server.expect(requestTo(BASE + "/user_account"))
                .andRespond(withSuccess(PINNER_ACCOUNT, MediaType.APPLICATION_JSON));
        expectBoards();

        OAuthCompletion completion = connector.completeAuthorization(
                new OAuthCompletionRequest(TOKEN, "pinr_refresh", null));

        assertThat(completion.config()).containsEntry("accountType", "PINNER").containsEntry("accountId", "7654321")
                .doesNotContainKey("businessName");
    }

    @Test
    void completeAuthorization_stillConnectsWhenTheBoardListCannotBeRead() {
        server.expect(requestTo(BASE + "/user_account"))
                .andRespond(withSuccess(BUSINESS_ACCOUNT, MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE + "/boards?page_size=250"))
                .andRespond(withStatus(org.springframework.http.HttpStatus.FORBIDDEN)
                        .contentType(MediaType.APPLICATION_JSON).body("{\"code\":403,\"message\":\"Not authorized\"}"));

        OAuthCompletion completion = connector.completeAuthorization(new OAuthCompletionRequest(TOKEN, null, null));

        // No cache is not an empty cache: the gate must not read "no boards" as "every board is wrong".
        assertThat(completion.config()).containsEntry("accountId", "1234567").doesNotContainKey("boards");
    }

    @Test
    void completeAuthorization_failsClearlyWhenPinterestDeniesAPersonalAccount() {
        server.expect(requestTo(BASE + "/user_account")).andRespond(withStatus(org.springframework.http.HttpStatus.FORBIDDEN)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"code\":403,\"message\":\"PINNER_DATA_ACCESS_DENIED\"}"));

        assertThatThrownBy(() -> connector.completeAuthorization(new OAuthCompletionRequest(TOKEN, null, null)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("business account");
    }

    @Test
    void accountIdentity_isTheGlobalUserId() {
        assertThat(connector.accountIdentity(Map.of("accountId", "1234567", "username", "x"))).contains("1234567");
        assertThat(connector.accountIdentity(Map.of("username", "x"))).isEmpty();
        assertThat(connector.accountIdentity(Map.of("accountId", " "))).isEmpty();
    }

    // ---- list_boards -------------------------------------------------------------------------------

    @Test
    @SuppressWarnings("unchecked")
    void listBoards_followsTheBookmarkAcrossPages() {
        server.expect(requestTo(BASE + "/boards?page_size=250")).andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", "Bearer " + TOKEN))
                .andRespond(withSuccess("""
                        {"items":[{"id":"b1","name":"Dinners","privacy":"PUBLIC","pin_count":4},
                                  {"id":"b2","name":"Drafts","privacy":"SECRET"}],"bookmark":"next-page"}""",
                        MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE + "/boards?page_size=250&bookmark=next-page"))
                .andRespond(withSuccess("""
                        {"items":[{"id":"b3","name":"Prep","privacy":"PROTECTED"}],"bookmark":null}""",
                        MediaType.APPLICATION_JSON));

        ActionResult result = connector.invoke("list_boards", Map.of(), ctx());

        assertThat(result.success()).isTrue();
        List<Map<String, Object>> boards = (List<Map<String, Object>>) result.output().get("boards");
        assertThat(boards).extracting(b -> b.get("id")).containsExactly("b1", "b2", "b3");
        assertThat(boards.get(1)).containsEntry("name", "Drafts").containsEntry("privacy", "SECRET");
        server.verify();
    }

    @Test
    void getAccount_returnsTheAccountFieldsAndFollowerCount() {
        server.expect(requestTo(BASE + "/user_account"))
                .andRespond(withSuccess(BUSINESS_ACCOUNT, MediaType.APPLICATION_JSON));

        ActionResult result = connector.invoke("get_account", Map.of(), ctx());

        assertThat(result.success()).isTrue();
        assertThat(result.output()).containsEntry("accountId", "1234567").containsEntry("username", "rexipeio")
                .containsEntry("accountType", "BUSINESS").containsEntry("followerCount", 42L);
    }

    // ---- error classification ----------------------------------------------------------------------

    @Test
    void a401IsAPermanentErrorResultTellingTheUserToReconnect() {
        server.expect(requestTo(BASE + "/user_account")).andRespond(withStatus(org.springframework.http.HttpStatus.UNAUTHORIZED)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":2,\"message\":\"Authentication failed.\"}"));

        ActionResult result = connector.invoke("get_account", Map.of(), ctx());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("reconnect").contains("Authentication failed");
    }

    @Test
    void a403PinnerDataAccessDeniedExplainsABusinessAccountIsRequired() {
        server.expect(requestTo(BASE + "/boards?page_size=250")).andRespond(withStatus(org.springframework.http.HttpStatus.FORBIDDEN)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"code\":403,\"message\":\"PINNER_DATA_ACCESS_DENIED\"}"));

        ActionResult result = connector.invoke("list_boards", Map.of(), ctx());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("business account");
    }

    @Test
    void otherClientErrorsArePermanentErrorResults() {
        server.expect(requestTo(BASE + "/user_account")).andRespond(withStatus(org.springframework.http.HttpStatus.NOT_FOUND)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":404,\"message\":\"Not found\"}"));

        ActionResult result = connector.invoke("get_account", Map.of(), ctx());

        assertThat(result.success()).isFalse();
        assertThat(result.message()).contains("404");
    }

    @Test
    void aRateLimitIsTransientAndThrows() {
        server.expect(requestTo(BASE + "/user_account")).andRespond(withStatus(org.springframework.http.HttpStatus.TOO_MANY_REQUESTS)
                .contentType(MediaType.APPLICATION_JSON).body("{\"code\":8,\"message\":\"Rate limited\"}"));

        assertThatThrownBy(() -> connector.invoke("get_account", Map.of(), ctx()))
                .isInstanceOfSatisfying(PinterestApiException.class, e -> assertThat(e.isTransient()).isTrue());
    }

    @Test
    void aServerErrorIsTransientAndThrows() {
        server.expect(requestTo(BASE + "/boards?page_size=250"))
                .andRespond(withStatus(org.springframework.http.HttpStatus.INTERNAL_SERVER_ERROR));

        assertThatThrownBy(() -> connector.invoke("list_boards", Map.of(), ctx()))
                .isInstanceOfSatisfying(PinterestApiException.class, e -> assertThat(e.isTransient()).isTrue());
    }

    @Test
    void unknownActionAndMissingTokenArePermanentErrors() {
        assertThat(connector.invoke("revoke_pin", Map.of(), ctx()).success()).isFalse();
        ConnectionContext tokenless = new ConnectionContext("p", "pinterest", "c", null, null, null, Map.of(), null);
        assertThat(connector.invoke("list_boards", Map.of(), tokenless).success()).isFalse();
    }
}
