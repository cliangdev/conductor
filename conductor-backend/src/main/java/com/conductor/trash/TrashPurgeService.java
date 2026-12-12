package com.conductor.trash;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * The daily purge of the Workspace trash (COND-163), run by the {@code trash-purge} scheduler job: everything trashed
 * {@link #RETENTION} ago or longer goes, in every kind, up to {@link #MAX_PER_KIND} items of each kind per run. Overlap
 * is prevented by the job lease, not here.
 */
@Service
public class TrashPurgeService {

    private static final Logger LOG = LoggerFactory.getLogger(TrashPurgeService.class);

    /** The restorable window, in hours: 720 = 30 days, the same {@link TrashService#RETENTION_DAYS} the page counts down. */
    public static final Duration RETENTION = Duration.ofDays(TrashService.RETENTION_DAYS);
    public static final int MAX_PER_KIND = 200;

    /** What a run did; {@code remaining} is the items still expired after it (over the cap, or failed). */
    public record Result(int purged, int failed, long remaining) {
        Result plus(Result other) {
            return new Result(purged + other.purged, failed + other.failed, remaining + other.remaining);
        }
    }

    private final List<TrashSource> sources;
    int maxPerKind = MAX_PER_KIND;

    public TrashPurgeService(List<TrashSource> sources) {
        this.sources = sources;
    }

    public Result purgeExpired() {
        OffsetDateTime cutoff = OffsetDateTime.now().minus(RETENTION);
        Result total = new Result(0, 0, 0);
        for (TrashSource source : sources) {
            total = total.plus(source.purgeOlderThan(cutoff, maxPerKind));
        }
        LOG.info("Trash purge: purged={} failed={} remaining={}", total.purged(), total.failed(), total.remaining());
        return total;
    }

    /** The scheduler job body. */
    public void run() {
        purgeExpired();
    }
}
