package com.conductor.trash;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * One kind of thing the Workspace trash holds. {@link TrashService} collects every source, so adding a kind (Work Item
 * documents, wiki pages) is a new implementation and nothing else: the list, the restore route and the page are
 * kind-agnostic.
 */
public interface TrashSource {

    /** The {@code kind} an item carries in the trash list and in the restore route. */
    String kind();

    /** The project's trashed items of this kind. */
    List<TrashItem> list(String projectId);

    /**
     * Puts one item back. An item that is not in this project's trash is an {@code EntityNotFoundException}.
     *
     * @return the item as it is now named and placed
     */
    TrashRestored restore(String projectId, String id);

    /**
     * Permanently removes up to {@code limit} items of this kind trashed at or before {@code cutoff}, oldest first:
     * content files, then the row, its versions and its index entry. An item whose step fails stays for the next run.
     */
    TrashPurgeService.Result purgeOlderThan(OffsetDateTime cutoff, int limit);

    /**
     * Permanently removes one item now, as the daily purge would but with no age cutoff: content folders first, then the
     * row, its versions and its index entry. Only an item that is trashed ({@code deleted_at} set) and belongs to this
     * project qualifies; anything else (live, unknown, an old wiki tombstone, another Workspace's) is an
     * {@code EntityNotFoundException}. A failed storage step throws and leaves the row, so a retry works.
     */
    void purgeNow(String projectId, String id);
}
