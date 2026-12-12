package com.conductor.trash;

import jakarta.persistence.EntityNotFoundException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Comparator;
import java.util.List;

/** The Workspace trash: what was deleted, across every kind, and putting it back. */
@Service
public class TrashService {

    /** How long a trashed item stays restorable (the purge, COND-163, removes it after this). */
    public static final int RETENTION_DAYS = 30;

    private final List<TrashSource> sources;

    public TrashService(List<TrashSource> sources) {
        this.sources = sources;
    }

    /** Every trashed item of the project, newest deletion first. */
    @Transactional(readOnly = true)
    public List<TrashItem> list(String projectId) {
        return sources.stream()
                .flatMap(source -> source.list(projectId).stream())
                .sorted(Comparator.comparing(TrashItem::deletedAt).reversed())
                .toList();
    }

    /** Not transactional: a source reads stored text before it opens the short transaction of its own write. */
    public TrashRestored restore(String projectId, String kind, String id) {
        return sources.stream()
                .filter(source -> source.kind().equals(kind))
                .findFirst()
                .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + kind + " " + id))
                .restore(projectId, id);
    }

    /**
     * Not transactional, for the same reason as {@link #restore}. A failure after the item was found (storage down, a
     * refused folder) is a {@link TrashPurgeFailedException}: the row is still there and the call can be repeated.
     */
    public void purgeNow(String projectId, String kind, String id) {
        TrashSource source = sources.stream()
                .filter(s -> s.kind().equals(kind))
                .findFirst()
                .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + kind + " " + id));
        try {
            source.purgeNow(projectId, id);
        } catch (EntityNotFoundException notThere) {
            throw notThere;
        } catch (RuntimeException failed) {
            throw new TrashPurgeFailedException(kind, id, failed);
        }
    }

    /** Whole days left in the window, never negative: a day started still counts. */
    public static int daysLeft(OffsetDateTime deletedAt, OffsetDateTime now) {
        Duration left = Duration.between(now, deletedAt.plusDays(RETENTION_DAYS));
        if (left.isNegative() || left.isZero()) {
            return 0;
        }
        return (int) Math.min(RETENTION_DAYS, (left.toHours() + 23) / 24);
    }
}
