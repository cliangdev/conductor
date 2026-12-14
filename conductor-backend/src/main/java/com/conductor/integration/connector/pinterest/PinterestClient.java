package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ConnectorHttp;
import com.conductor.integration.connector.pinterest.model.PinterestBoard;
import com.conductor.integration.connector.pinterest.model.PinterestBoardPage;
import com.conductor.integration.connector.pinterest.model.PinterestUserAccount;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.UriComponentsBuilder;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;

/**
 * Every Pinterest API v5 call the Pinterest connector makes, behind one seam. Anti-corruption layer:
 * Pinterest's vocabulary (bookmark pagination, its {@code {code, message}} error body) stops here.
 *
 * <h2>Failures are classified, because the caller's contract depends on it</h2>
 * {@link PinterestApiException#isTransient()} is true for a rate limit (429), a timeout (408) and any
 * 5xx; everything else (401 expired/invalid token, 403 missing scope or account type, 404, 4xx
 * validation) is permanent. A network failure never reaches this class's classification: the
 * {@code ResourceAccessException} propagates as-is, and the connector treats it as transient.
 *
 * <p>Rate limits (Standard tier, per user per app per minute): reads 1000, writes 100, analytics 60.
 *
 * <p>API reference: https://developers.pinterest.com/docs/api/v5/
 */
public class PinterestClient {

    static final String API_BASE = "https://api.pinterest.com/v5";
    static final String USER_ACCOUNT_PATH = "/user_account";
    static final String BOARDS_PATH = "/boards";

    /** Pinterest's documented maximum for {@code page_size}. */
    static final int BOARDS_PAGE_SIZE = 250;
    /** Backstop against a bookmark loop: 40 pages of 250 is 10,000 boards, far beyond any real account. */
    static final int MAX_BOARD_PAGES = 40;

    /** Marker Pinterest returns when an app registered after Sep 14 2026 reads a non-business account. */
    static final String PINNER_DATA_ACCESS_DENIED = "PINNER_DATA_ACCESS_DENIED";

    private static final ObjectMapper JSON = new ObjectMapper();

    private final RestTemplate restTemplate;
    private final String apiBase;

    public PinterestClient() {
        this(ConnectorHttp.restTemplate(), API_BASE);
    }

    public PinterestClient(RestTemplate restTemplate) {
        this(restTemplate, API_BASE);
    }

    /** Base URL overridable so tests can point the client at a mock server. */
    public PinterestClient(RestTemplate restTemplate, String apiBase) {
        this.restTemplate = restTemplate;
        this.apiBase = apiBase;
    }

    /** A Pinterest API failure, with the HTTP status, Pinterest's own error code and message. */
    public static class PinterestApiException extends IllegalStateException {

        private final int status;
        private final Integer apiCode;
        private final boolean pinnerDataAccessDenied;

        public PinterestApiException(String message, int status, Integer apiCode, boolean pinnerDataAccessDenied) {
            super(message);
            this.status = status;
            this.apiCode = apiCode;
            this.pinnerDataAccessDenied = pinnerDataAccessDenied;
        }

        public int status() {
            return status;
        }

        /** Pinterest's numeric {@code code} from the error body (2 = expired or invalid token), or null. */
        public Integer apiCode() {
            return apiCode;
        }

        /** True when retrying the same request could succeed: rate limited, timed out, or a Pinterest 5xx. */
        public boolean isTransient() {
            return status == 429 || status == 408 || status >= 500;
        }

        /** The account is not a business account and this app may not read personal ones. */
        public boolean isPinnerDataAccessDenied() {
            return pinnerDataAccessDenied;
        }
    }

    /** The authenticated user's account. */
    public PinterestUserAccount getUserAccount(String accessToken) {
        PinterestUserAccount account = get(accessToken, URI.create(apiBase + USER_ACCOUNT_PATH),
                PinterestUserAccount.class, "user_account read");
        if (account == null || account.id() == null || account.id().isBlank()) {
            throw new PinterestApiException("Pinterest user_account returned no account id", 200, null, false);
        }
        return account;
    }

    /** Every board of the authenticated user, following {@code bookmark} until Pinterest returns none. */
    public List<PinterestBoard> listBoards(String accessToken) {
        List<PinterestBoard> boards = new ArrayList<>();
        String bookmark = null;
        for (int page = 0; page < MAX_BOARD_PAGES; page++) {
            UriComponentsBuilder uri = UriComponentsBuilder.fromUriString(apiBase + BOARDS_PATH)
                    .queryParam("page_size", BOARDS_PAGE_SIZE);
            if (bookmark != null) {
                uri.queryParam("bookmark", bookmark);
            }
            PinterestBoardPage result = get(accessToken, uri.build().encode().toUri(),
                    PinterestBoardPage.class, "boards list");
            if (result == null) {
                break;
            }
            if (result.items() != null) {
                boards.addAll(result.items());
            }
            bookmark = result.bookmark();
            if (bookmark == null || bookmark.isBlank()) {
                break;
            }
        }
        return boards;
    }

    private <T> T get(String accessToken, URI uri, Class<T> type, String operation) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(accessToken);
        try {
            return restTemplate.exchange(uri, HttpMethod.GET, new HttpEntity<>(headers), type).getBody();
        } catch (HttpStatusCodeException e) {
            throw classify(operation, e);
        }
    }

    private static PinterestApiException classify(String operation, HttpStatusCodeException e) {
        HttpStatusCode status = e.getStatusCode();
        String body = e.getResponseBodyAsString();
        Integer code = null;
        String message = null;
        try {
            JsonNode node = JSON.readTree(body == null || body.isBlank() ? "{}" : body);
            if (node.path("code").isInt()) {
                code = node.path("code").asInt();
            }
            if (node.path("message").isTextual()) {
                message = node.path("message").asText();
            }
        } catch (Exception ignored) {
            // Not JSON; the truncated body below still tells the story.
        }
        boolean pinnerDenied = status.value() == 403 && body != null && body.contains(PINNER_DATA_ACCESS_DENIED);
        String detail = message != null ? message : truncate(body);
        return new PinterestApiException("Pinterest " + operation + " failed with HTTP " + status.value()
                + (detail.isEmpty() ? "" : ": " + detail), status.value(), code, pinnerDenied);
    }

    private static String truncate(String body) {
        if (body == null) {
            return "";
        }
        return body.length() <= 300 ? body : body.substring(0, 300) + "...";
    }
}
