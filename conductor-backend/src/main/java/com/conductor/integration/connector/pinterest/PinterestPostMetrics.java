package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import com.conductor.integration.connector.pinterest.model.PinterestAnalytics;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The {@code get_pin_metrics} action: the {@code post_metrics} feed's read of how published Pins are doing.
 *
 * <h2>The read</h2>
 * One {@code GET /v5/pins/{id}/analytics} per Pin, over the widest window Pinterest allows
 * ({@value #WINDOW_DAYS} days ending today). Pins are only read for 89 days after publishing, so that window
 * always covers a Pin's whole life and its summary <em>is</em> its lifetime total. Costs one call of the
 * 60 per minute analytics budget per Pin, so one action call is capped at {@value #MAX_PINS} Pins.
 * The alternatives were rejected: {@code GET /pins/analytics} (up to 100 Pins per call) is beta and not open
 * to every app, and {@code GET /pins/{id}?pin_metrics=true} is cheap (read budget) but its metric names are
 * unspecified in Pinterest's OpenAPI (no outbound-click or save field is documented), so it cannot be
 * mapped with confidence.
 *
 * <h2>Mapping onto {@code post_publish_target_metric}</h2>
 * <ul>
 *   <li>{@code views} and {@code impressions} &larr; {@code IMPRESSION}: a Pin is "viewed" when it is
 *       shown. {@code views} is the column insights use as the denominator of engagement rates, so Pinterest
 *       posts appear next to the others; {@code impressions} keeps Pinterest's own word.</li>
 *   <li>{@code saves} &larr; {@code SAVE}: counted as engagement, like Instagram's saves.</li>
 *   <li>{@code likes} &larr; {@code TOTAL_REACTIONS}, {@code comments} &larr; {@code TOTAL_COMMENTS}
 *       (Pinterest's lifetime-only metrics): reactions are the closest thing to a like.</li>
 *   <li>{@code pin_clicks} and {@code outbound_clicks} &larr; {@code PIN_CLICK}, {@code OUTBOUND_CLICK}: no
 *       column of their own, so they ride along in the snapshot's {@code extra}.</li>
 *   <li>No {@code shares} (Pinterest has no share count; a save is the equivalent) and no {@code reach}.</li>
 * </ul>
 * A metric Pinterest does not report is left out of the row, never written as zero.
 */
final class PinterestPostMetrics {

    static final String ACTION_GET_PIN_METRICS = "get_pin_metrics";

    /** Row flag: this Pin was not read this call (rate limited); the puller records nothing for it. */
    static final String NOT_READ = "not_read";

    /**
     * One analytics call per Pin; 20 keeps one action call well inside the 60/min budget. A failed call is
     * retried whole by the invocation service (up to three attempts), re-reading every Pin from the start,
     * which is why a 429 part-way through does not fail the call: see {@link #get}.
     */
    static final int MAX_PINS = 20;

    /** Pinterest rejects a start date more than 90 days back; 89 keeps clear of the boundary day. */
    static final int WINDOW_DAYS = 89;

    static final List<String> METRIC_TYPES = List.of(
            "IMPRESSION", "SAVE", "PIN_CLICK", "OUTBOUND_CLICK", "TOTAL_REACTIONS", "TOTAL_COMMENTS");

    private final PinterestClient client;
    private final Clock clock;

    PinterestPostMetrics(PinterestClient client, Clock clock) {
        this.client = client;
        this.clock = clock;
    }

    /**
     * 401/403 come back as a permanent error that names the reconnect (the feed reads that as setup
     * required); timeouts and 5xx are rethrown so the invocation is retried whole, never half-recorded; a
     * 404 means the Pin is gone and is reported {@code unavailable}.
     *
     * <p>A 429 after at least one Pin was read stops the read and returns what was read, with every unread
     * Pin marked {@code not_read}: retrying the whole call would spend the already-exhausted analytics budget
     * again (up to three attempts of up to {@value #MAX_PINS} calls). The feed puller records nothing for a
     * {@code not_read} Pin, so it stays due and is read on the next pull. A 429 on the very first Pin reads
     * nothing, so it is rethrown and retried like any transient failure.
     */
    ActionResult get(Map<String, Object> input, ConnectionContext ctx) {
        String token = ctx == null ? null : ctx.accessToken();
        if (token == null || token.isBlank()) {
            return ActionResult.error("This Pinterest connection has no access token; reconnect the account");
        }
        List<String> ids = ids(input);
        if (ids.isEmpty()) {
            return ActionResult.error("get_pin_metrics requires post_ids");
        }
        if (ids.size() > MAX_PINS) {
            return ActionResult.error("get_pin_metrics reads at most " + MAX_PINS + " Pins per call");
        }
        LocalDate today = LocalDate.now(clock.withZone(ZoneOffset.UTC));
        List<Map<String, Object>> rows = new ArrayList<>();
        for (String id : ids) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("post_id", id);
            try {
                fill(row, client.getPinAnalytics(token, id, today.minusDays(WINDOW_DAYS), today, METRIC_TYPES));
            } catch (PinterestApiException e) {
                if (e.status() == 404) {
                    row.put("unavailable", true);
                    rows.add(row);
                    continue;
                }
                if (e.status() == 429 && !rows.isEmpty()) {
                    for (String rest : ids.subList(rows.size(), ids.size())) {
                        Map<String, Object> unread = new LinkedHashMap<>();
                        unread.put("post_id", rest);
                        unread.put(NOT_READ, true);
                        rows.add(unread);
                    }
                    break;
                }
                if (e.isTransient()) {
                    throw e;
                }
                if (e.status() == 401 || e.status() == 403) {
                    return ActionResult.error("Pinterest refused the Pin metrics read (" + e.status()
                            + "); reconnect the account and grant every requested permission. " + e.getMessage());
                }
                return ActionResult.error(e.getMessage());
            }
            rows.add(row);
        }
        return ActionResult.ok(Map.of("metrics", rows));
    }

    private static void fill(Map<String, Object> row, PinterestAnalytics analytics) {
        row.put("unavailable", false);
        Map<String, Double> totals = new LinkedHashMap<>(analytics.summary());
        if (totals.isEmpty()) {
            // No summary: add up the days Pinterest has finalised rather than report nothing.
            for (PinterestAnalytics.Day day : analytics.days()) {
                if (day.ready()) {
                    day.metrics().forEach((k, v) -> totals.merge(k, v, Double::sum));
                }
            }
        }
        analytics.lifetime().forEach(totals::putIfAbsent);
        put(row, "views", totals.get("IMPRESSION"));
        put(row, "impressions", totals.get("IMPRESSION"));
        put(row, "saves", totals.get("SAVE"));
        put(row, "likes", totals.get("TOTAL_REACTIONS"));
        put(row, "comments", totals.get("TOTAL_COMMENTS"));
        put(row, "pin_clicks", totals.get("PIN_CLICK"));
        put(row, "outbound_clicks", totals.get("OUTBOUND_CLICK"));
    }

    private static void put(Map<String, Object> row, String key, Double value) {
        if (value != null) {
            row.put(key, Math.round(value));
        }
    }

    private static List<String> ids(Map<String, Object> input) {
        List<String> ids = new ArrayList<>();
        if (input != null && input.get("post_ids") instanceof Iterable<?> raw) {
            for (Object id : raw) {
                if (id != null && !String.valueOf(id).isBlank()) {
                    ids.add(String.valueOf(id).trim());
                }
            }
        }
        return ids;
    }
}
