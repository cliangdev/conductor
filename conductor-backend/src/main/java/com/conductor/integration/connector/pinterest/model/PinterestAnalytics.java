package com.conductor.integration.connector.pinterest.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/**
 * One analytics bucket of {@code GET /v5/user_account/analytics} or {@code GET /v5/pins/{id}/analytics}:
 * Pinterest answers a map keyed by split bucket ({@code ALL} when the data is not split) and the client
 * unwraps the bucket, so callers see one of these.
 *
 * @param days     per-day readings; {@link Day#ready()} is false while Pinterest is still processing the day
 * @param summary  each requested metric summed over the requested period ({@code IMPRESSION}, {@code SAVE}, ...)
 * @param lifetime the lifetime-only metrics of a Pin ({@code TOTAL_COMMENTS}, {@code TOTAL_REACTIONS}); empty for an account
 */
public record PinterestAnalytics(List<Day> days, Map<String, Double> summary, Map<String, Double> lifetime) {

    /** The status Pinterest gives a day whose numbers are final. Anything else (PROCESSING, ESTIMATE, BEFORE_*) is not. */
    public static final String DATA_STATUS_READY = "READY";

    public PinterestAnalytics {
        days = days == null ? List.of() : List.copyOf(days);
        summary = summary == null ? Map.of() : Map.copyOf(summary);
        lifetime = lifetime == null ? Map.of() : Map.copyOf(lifetime);
    }

    public static PinterestAnalytics empty() {
        return new PinterestAnalytics(List.of(), Map.of(), Map.of());
    }

    /** One day's reading. {@code metrics} is whatever Pinterest returned for the day, possibly empty. */
    public record Day(LocalDate date, String dataStatus, Map<String, Double> metrics) {

        public Day {
            metrics = metrics == null ? Map.of() : Map.copyOf(metrics);
        }

        public boolean ready() {
            return DATA_STATUS_READY.equals(dataStatus);
        }
    }
}
