package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ChannelMetricPoint;
import com.conductor.integration.ChannelMetricsSourceException;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import com.conductor.integration.connector.pinterest.model.PinterestAnalytics;
import com.conductor.integration.connector.pinterest.model.PinterestUserAccount;
import org.springframework.web.client.RestClientException;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Pinterest's side of the Social channel overview: one organic analytics read and one account read per pull.
 *
 * <h2>Mapping onto the Social metric vocabulary ({@code MetricCatalog})</h2>
 * Every point carries the dimension key {@value #PLATFORM}, like the other social platforms.
 * <ul>
 *   <li>{@code followers} (a snapshot, today's {@code follower_count}): the same meaning as Meta's followers,
 *       YouTube's subscribers and TikTok's followers.</li>
 *   <li>{@code website_clicks} (daily) &larr; {@code OUTBOUND_CLICK}: clicks that left Pinterest for the
 *       destination link of the account's Pins. Meta reports taps on the profile's website link; both are
 *       "people sent to your website from this platform", which is what the report's social row calls website
 *       clicks, so the two share the metric. The catalog description names both.</li>
 *   <li>{@code impressions}, {@code saves}, {@code pin_clicks} (daily) &larr; {@code IMPRESSION}, {@code SAVE},
 *       {@code PIN_CLICK}: Pinterest-native, with no counterpart on the other platforms (a save is not a like, a
 *       Pin click is a close-up, not a view), so each gets its own metric rather than being folded into a
 *       lookalike.</li>
 * </ul>
 * <b>Not mapped, deliberately:</b> {@code pin_count} (it counts saved Pins as well as created ones, so it is
 * not Meta's "posts"), {@code monthly_views} (a rolling 30 day figure that would double count the daily
 * impressions), the {@code *_RATE} metrics (derivable, and a rate must never be summed across days) and
 * {@code ENGAGEMENT} (Pinterest's own sum of saves and clicks).
 *
 * <h2>Provisional days emit nothing</h2>
 * Pinterest reports a day as {@code READY} only when its numbers are final; {@code PROCESSING} and
 * {@code ESTIMATE} days (latency is one to two days) write no point at all, never a zero, so the overview
 * shows a gap rather than a false dip. The trailing window re-reads them until they are ready.
 */
final class PinterestChannelMetrics {

    static final String PLATFORM = "pinterest";

    /** Pinterest refuses a start date more than 90 days back, and a window wider than 90 days. */
    static final int MAX_WINDOW_DAYS = 90;

    /**
     * How far back the first pull reaches. One less than the API's 90 so the oldest start date is never
     * the boundary day, where a clock-skewed {@code start_date} would be refused and fail the whole backfill.
     */
    static final int BACKFILL_DAYS = 89;

    /** Pinterest's metric name to Conductor's Social metric key, in the order they are requested. */
    static final Map<String, String> DAILY_METRICS = dailyMetrics();

    private static Map<String, String> dailyMetrics() {
        Map<String, String> map = new LinkedHashMap<>();
        map.put("IMPRESSION", "impressions");
        map.put("SAVE", "saves");
        map.put("PIN_CLICK", "pin_clicks");
        map.put("OUTBOUND_CLICK", "website_clicks");
        return map;
    }

    static final String FOLLOWERS = "followers";

    static final String RECONNECT = "Reconnect Pinterest to read account stats";

    private final PinterestClient client;

    PinterestChannelMetrics(PinterestClient client) {
        this.client = client;
    }

    List<ChannelMetricPoint> pullDaily(ConnectionContext ctx, LocalDate from, LocalDate to) {
        String token = ctx == null ? null : ctx.accessToken();
        if (token == null || token.isBlank()) {
            throw ChannelMetricsSourceException.setupRequired(RECONNECT);
        }
        LocalDate start = from.isBefore(to.minusDays(BACKFILL_DAYS)) ? to.minusDays(BACKFILL_DAYS) : from;
        try {
            PinterestAnalytics analytics = client.getAccountAnalytics(token, start, to,
                    List.copyOf(DAILY_METRICS.keySet()));
            PinterestUserAccount account = client.getUserAccount(token);

            List<ChannelMetricPoint> points = new ArrayList<>();
            for (PinterestAnalytics.Day day : analytics.days()) {
                if (!day.ready() || day.date().isBefore(start) || day.date().isAfter(to)) {
                    continue;
                }
                DAILY_METRICS.forEach((pinterest, metric) -> {
                    Double value = day.metrics().get(pinterest);
                    if (value != null) {
                        points.add(ChannelMetricPoint.of(metric, PLATFORM, day.date(), value));
                    }
                });
            }
            if (account.followerCount() != null) {
                points.add(ChannelMetricPoint.of(FOLLOWERS, PLATFORM, to, account.followerCount()));
            }
            return points;
        } catch (PinterestApiException e) {
            throw classify(e);
        } catch (RestClientException e) {
            throw ChannelMetricsSourceException.degraded("Pinterest account stats unavailable: " + e.getMessage());
        }
    }

    /** 401/403 need the user (reconnect); a rate limit, timeout, 5xx or anything unexpected is Pinterest's to recover. */
    private static ChannelMetricsSourceException classify(PinterestApiException e) {
        if (e.status() == 401 || e.status() == 403) {
            return ChannelMetricsSourceException.setupRequired(
                    "Pinterest refused the account stats read; reconnect the account and grant every requested "
                            + "permission. " + e.getMessage());
        }
        return ChannelMetricsSourceException.degraded("Pinterest account stats unavailable: " + e.getMessage());
    }
}
