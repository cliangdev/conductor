package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ConnectorHttp;
import com.conductor.integration.connector.pinterest.model.PinterestAnalytics;
import com.conductor.integration.connector.pinterest.model.PinterestBoard;
import com.conductor.integration.connector.pinterest.model.PinterestBoardPage;
import com.conductor.integration.connector.pinterest.model.PinterestPin;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest;
import com.conductor.integration.connector.pinterest.model.PinterestUserAccount;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.util.UriComponentsBuilder;

import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.UnknownHostException;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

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
 * <p><b>Creating a Pin is the exception to "transient means retry".</b> Pinterest has no idempotency key
 * and penalises duplicate Pins, so {@link #createPin} only lets a failure propagate as retryable when the
 * request certainly never reached Pinterest (a connect failure) or Pinterest said "not now" (429). Any
 * failure that may have been processed (a read timeout, a 5xx) is reported to the caller to be treated as
 * permanent: see {@link PinterestApiException#mayHaveBeenProcessed()} and
 * {@link PinterestRequestOutcomeUnknownException}.
 *
 * <p>Rate limits (Standard tier, per user per app per minute): reads 1000, writes 100, analytics 60. The
 * two analytics reads below ({@link #getAccountAnalytics}, {@link #getPinAnalytics}) both spend the analytics
 * budget; the multi-Pin {@code GET /pins/analytics} is beta and not open to every app, so it is not used.
 *
 * <p>API reference: https://developers.pinterest.com/docs/api/v5/
 */
public class PinterestClient {

    static final String API_BASE = "https://api.pinterest.com/v5";
    static final String USER_ACCOUNT_PATH = "/user_account";
    static final String BOARDS_PATH = "/boards";
    static final String PINS_PATH = "/pins";
    static final String USER_ANALYTICS_PATH = "/user_account/analytics";

    /** The split bucket Pinterest files unsplit analytics under. */
    static final String ANALYTICS_BUCKET_ALL = "ALL";

    /** Read deadline for a Pin create: Pinterest fetches the image(s) before it answers. */
    static final Duration CREATE_READ_TIMEOUT = Duration.ofSeconds(30);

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
        this(noSilentRetryRestTemplate(), API_BASE);
    }

    /**
     * A template over {@code java.net.http.HttpClient}, not {@code HttpURLConnection} (what
     * {@code ConnectorHttp} builds on). {@code HttpURLConnection} re-sends a POST once, silently, when a
     * kept-alive connection turns out to be stale ({@code sun.net.http.retryPost} defaults to true), and
     * Pinterest has no idempotency key, so a Pin create could be duplicated without this class ever
     * knowing. The JDK client does not retry non-idempotent methods unless
     * {@code jdk.httpclient.enableAllMethodRetry} is set, which it is not, and it follows no redirects.
     * Same deadlines as {@code ConnectorHttp}: its default connect timeout, {@link #CREATE_READ_TIMEOUT}
     * for the response.
     */
    static RestTemplate noSilentRetryRestTemplate() {
        return noSilentRetryRestTemplate(CREATE_READ_TIMEOUT);
    }

    static RestTemplate noSilentRetryRestTemplate(Duration readTimeout) {
        HttpClient http = HttpClient.newBuilder().connectTimeout(ConnectorHttp.DEFAULT_TIMEOUT).build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(readTimeout);
        return new RestTemplate(factory);
    }

    /** Base URL overridable so tests can point the client at a mock server. */
    public PinterestClient(RestTemplate restTemplate, String apiBase) {
        this.restTemplate = restTemplate;
        this.apiBase = apiBase;
    }

    /** A Pinterest API failure, with the HTTP status and Pinterest's own message. */
    public static class PinterestApiException extends IllegalStateException {

        private final int status;
        private final boolean pinnerDataAccessDenied;

        public PinterestApiException(String message, int status, boolean pinnerDataAccessDenied) {
            super(message);
            this.status = status;
            this.pinnerDataAccessDenied = pinnerDataAccessDenied;
        }

        public int status() {
            return status;
        }

        /** True when retrying the same request could succeed: rate limited, timed out, or a Pinterest 5xx. */
        public boolean isTransient() {
            return status == 429 || status == 408 || status >= 500;
        }

        /**
         * True when Pinterest may have acted on the request even though the caller saw a failure: any 5xx or
         * a 408. A create must never be blindly retried after one of these, because the Pin may exist.
         */
        public boolean mayHaveBeenProcessed() {
            return status == 408 || status >= 500;
        }

        /** The account is not a business account and this app may not read personal ones. */
        public boolean isPinnerDataAccessDenied() {
            return pinnerDataAccessDenied;
        }
    }

    /**
     * The request was sent but its outcome is unknown (a read timeout, a dropped connection mid-response):
     * Pinterest may or may not have created the Pin. Distinct from a plain {@code ResourceAccessException},
     * which for a create means "never reached Pinterest" and is safe to retry.
     */
    public static class PinterestRequestOutcomeUnknownException extends IllegalStateException {

        public PinterestRequestOutcomeUnknownException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    /**
     * Creates a Pin. <b>Not safe to retry blindly</b>: Pinterest has no idempotency key. Throws
     * {@link PinterestApiException} for an HTTP failure (retryable only when {@code status() == 429}),
     * {@link PinterestRequestOutcomeUnknownException} when the request may have been processed without an
     * answer, and lets a {@code ResourceAccessException} propagate only when the request certainly was not
     * sent.
     */
    public PinterestPin createPin(String accessToken, PinterestPinRequest request) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(accessToken);
        headers.setContentType(MediaType.APPLICATION_JSON);
        String body;
        try {
            body = JSON.writeValueAsString(request);
        } catch (Exception e) {
            throw new IllegalStateException("Could not serialise the Pinterest Pin request", e);
        }
        try {
            PinterestPin pin = restTemplate.exchange(URI.create(apiBase + PINS_PATH), HttpMethod.POST,
                    new HttpEntity<>(body, headers), PinterestPin.class).getBody();
            if (pin == null || pin.id() == null || pin.id().isBlank()) {
                throw new PinterestRequestOutcomeUnknownException(
                        "Pinterest accepted the request but returned no Pin id", null);
            }
            return pin;
        } catch (HttpStatusCodeException e) {
            throw classify("Pin create", e);
        } catch (ResourceAccessException e) {
            if (certainlyNotSent(e)) {
                throw e;
            }
            throw new PinterestRequestOutcomeUnknownException(
                    "Pinterest Pin create got no answer (" + e.getMessage() + ")", e);
        }
    }

    /** One Pin by id (scope {@code pins:read}). */
    public PinterestPin getPin(String accessToken, String pinId) {
        PinterestPin pin = get(accessToken, URI.create(apiBase + PINS_PATH + "/" + pinId),
                PinterestPin.class, "Pin read");
        if (pin == null || pin.id() == null || pin.id().isBlank()) {
            throw new PinterestApiException("Pinterest Pin read returned no Pin", 200, false);
        }
        return pin;
    }

    /**
     * Whether a transport failure proves the request never reached Pinterest: the connection could not be
     * opened (refused, unresolvable host, no route, connect timeout: the JDK client reports the last as an
     * {@code HttpConnectTimeoutException}). A <em>read</em> timeout or a reset
     * mid-response does not prove it, so those are not matched.
     */
    static boolean certainlyNotSent(ResourceAccessException e) {
        for (Throwable cause = e; cause != null; cause = cause.getCause() == cause ? null : cause.getCause()) {
            if (cause instanceof ConnectException || cause instanceof UnknownHostException
                    || cause instanceof NoRouteToHostException || cause instanceof HttpConnectTimeoutException) {
                return true;
            }
            if (cause instanceof java.net.SocketTimeoutException
                    && cause.getMessage() != null
                    && cause.getMessage().toLowerCase(Locale.ROOT).contains("connect timed out")) {
                return true;
            }
        }
        return false;
    }

    /** The authenticated user's account. */
    public PinterestUserAccount getUserAccount(String accessToken) {
        PinterestUserAccount account = get(accessToken, URI.create(apiBase + USER_ACCOUNT_PATH),
                PinterestUserAccount.class, "user_account read");
        if (account == null || account.id() == null || account.id().isBlank()) {
            throw new PinterestApiException("Pinterest user_account returned no account id", 200, false);
        }
        return account;
    }

    /**
     * The account's organic analytics for {@code from..to} (UTC days, at most 90 days back from today and at
     * most 90 days wide), unsplit. {@code content_type=ORGANIC} keeps paid activity out: the report's social
     * row is organic only. Needs {@code user_accounts:read}.
     */
    public PinterestAnalytics getAccountAnalytics(String accessToken, LocalDate from, LocalDate to,
                                                  List<String> metricTypes) {
        UriComponentsBuilder uri = UriComponentsBuilder.fromUriString(apiBase + USER_ANALYTICS_PATH)
                .queryParam("start_date", from)
                .queryParam("end_date", to)
                .queryParam("metric_types", String.join(",", metricTypes))
                .queryParam("content_type", "ORGANIC")
                .queryParam("split_field", "NO_SPLIT");
        return analytics(accessToken, uri, "account analytics read");
    }

    /**
     * One Pin's analytics for {@code from..to} (same 90 day rules). {@code metric_types} is required by
     * Pinterest. Needs {@code pins:read}. Costs one analytics call per Pin.
     */
    public PinterestAnalytics getPinAnalytics(String accessToken, String pinId, LocalDate from, LocalDate to,
                                              List<String> metricTypes) {
        UriComponentsBuilder uri = UriComponentsBuilder
                .fromUriString(apiBase + PINS_PATH + "/" + pinId + "/analytics")
                .queryParam("start_date", from)
                .queryParam("end_date", to)
                .queryParam("metric_types", String.join(",", metricTypes));
        return analytics(accessToken, uri, "Pin analytics read");
    }

    /**
     * Fetched as text and parsed with this class's own mapper: the template's converters are Jackson 3 and
     * cannot produce a Jackson 2 tree. Unwraps the {@code ALL} bucket (or the only one).
     */
    private PinterestAnalytics analytics(String accessToken, UriComponentsBuilder uri, String operation) {
        String body = get(accessToken, uri.build().encode().toUri(), String.class, operation);
        JsonNode root;
        try {
            root = JSON.readTree(body == null || body.isBlank() ? "{}" : body);
        } catch (Exception e) {
            throw new PinterestApiException("Pinterest " + operation + " returned unreadable JSON", 200, false);
        }
        JsonNode bucket = root.has(ANALYTICS_BUCKET_ALL) ? root.get(ANALYTICS_BUCKET_ALL)
                : root.size() == 1 ? root.elements().next() : null;
        if (bucket == null || !bucket.isObject()) {
            return PinterestAnalytics.empty();
        }
        List<PinterestAnalytics.Day> days = new ArrayList<>();
        for (JsonNode day : bucket.path("daily_metrics")) {
            String date = day.path("date").asText(null);
            if (date == null) {
                continue;
            }
            try {
                days.add(new PinterestAnalytics.Day(LocalDate.parse(date), day.path("data_status").asText(null),
                        numbers(day.path("metrics"))));
            } catch (java.time.format.DateTimeParseException e) {
                // A day we cannot place is a day we cannot report; skip it rather than guess.
            }
        }
        return new PinterestAnalytics(days, numbers(bucket.path("summary_metrics")),
                numbers(bucket.path("lifetime_metrics")));
    }

    private static Map<String, Double> numbers(JsonNode node) {
        Map<String, Double> out = new LinkedHashMap<>();
        if (node != null && node.isObject()) {
            node.fields().forEachRemaining(e -> {
                if (e.getValue().isNumber()) {
                    out.put(e.getKey(), e.getValue().asDouble());
                }
            });
        }
        return out;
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
        String message = null;
        try {
            JsonNode node = JSON.readTree(body == null || body.isBlank() ? "{}" : body);
            if (node.path("message").isTextual()) {
                message = node.path("message").asText();
            }
        } catch (Exception ignored) {
            // Not JSON; the truncated body below still tells the story.
        }
        boolean pinnerDenied = status.value() == 403 && body != null && body.contains(PINNER_DATA_ACCESS_DENIED);
        String detail = message != null ? message : truncate(body);
        return new PinterestApiException("Pinterest " + operation + " failed with HTTP " + status.value()
                + (detail.isEmpty() ? "" : ": " + detail), status.value(), pinnerDenied);
    }

    private static String truncate(String body) {
        if (body == null) {
            return "";
        }
        return body.length() <= 300 ? body : body.substring(0, 300) + "...";
    }
}
