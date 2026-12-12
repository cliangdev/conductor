package com.conductor.trash;

import com.conductor.service.StorageService;
import jakarta.persistence.EntityNotFoundException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Optional;
import java.util.function.LongSupplier;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * The part of a purge every kind shares (COND-163): for each expired item, one transaction locks the row
 * ({@code SELECT ... FOR UPDATE}, re-checking it is still trashed), deletes its content folders, then deletes the row and
 * what hangs off it. Every restore takes the same row lock before it looks at {@code deleted_at}, so a restore that
 * arrives meanwhile queues behind the purge and then finds the item gone (not found): a live item whose files are gone
 * cannot happen. A failed storage delete rolls the transaction back, the row stays trashed, and the next run or the Admin
 * retries. Never logs content, only ids.
 *
 * <p>What bounds a purge: it is one item at a time, from a daily job or a single Admin click, and each storage call is
 * bounded by the storage client's own timeouts (no transaction timeout: that is only checked at the next JDBC statement,
 * so it would not bound a hung storage call, and it could roll back the row after the objects were already deleted). The
 * transaction holds one pooled connection and the row lock across those calls. A storage failure partway leaves the row
 * still trashed with some of its objects gone; the next run finishes it, and a restore of such an item gets a read error
 * until then.
 */
@Component
public class TrashPurger {

    private static final Logger LOG = LoggerFactory.getLogger(TrashPurger.class);

    /**
     * An item's own folder and nothing wider: {@code {projectId}/docs/{id}/}, {@code {projectId}/knowledge/{id}/},
     * or {@code {projectId}/issues/{workItemId}/{id}/}. Never the {@code projects/}-prefixed image folder of a Project Doc:
     * images are kept on purge (see {@link ProjectDocTrashSource}).
     */
    private static final Pattern ITEM_FOLDER = Pattern.compile(
            "^[^/\\s]+/(?:docs|knowledge)/[^/\\s]+/$|^[^/\\s]+/issues/[^/\\s]+/[^/\\s]+/$");

    /** One item due for purging, and every storage folder that holds its files. */
    public record Expired(String id, List<String> folders) { }

    private StorageService storageService;
    private final TransactionTemplate tx;

    public TrashPurger(StorageService storageService, PlatformTransactionManager transactionManager) {
        this.storageService = storageService;
        this.tx = new TransactionTemplate(transactionManager);
    }

    /** Throws unless {@code folder} names exactly one item's folder: never a project root, a kind root or a stem. */
    public static void requireItemFolder(String folder) {
        StorageService.requireFolderPrefix(folder);
        if (!ITEM_FOLDER.matcher(folder).matches()) {
            throw new IllegalArgumentException("Not an item's own storage folder: " + folder);
        }
    }

    /**
     * Purges each item of the batch; one item's failure does not stop the rest.
     *
     * @param lockExpired  locks the item's row and says whether it is still trashed and past the cutoff; called inside
     *                     the transaction, so the lock is held until the row is deleted
     * @param deleteRow    removes the row, its dependents and its index entry inside the transaction it is called in;
     *                     false when the item is no longer trashed past the cutoff (restored meanwhile)
     * @param remaining    expired items left after the batch
     */
    public TrashPurgeService.Result purgeBatch(String kind, List<Expired> batch, Predicate<String> lockExpired,
                                               Predicate<String> deleteRow, LongSupplier remaining) {
        int purged = 0;
        int failed = 0;
        for (Expired item : batch) {
            try {
                if (purgeOne(item, lockExpired, deleteRow)) {
                    purged++;
                }
            } catch (RuntimeException e) {
                failed++;
                LOG.warn("Trash purge of {} {} failed and will be retried: {}", kind, item.id(), e.toString());
            }
        }
        return new TrashPurgeService.Result(purged, failed, remaining.getAsLong());
    }

    /** @return true when the item was purged, false when it was skipped because it is no longer expired */
    boolean purgeOne(Expired item, Predicate<String> lockExpired, Predicate<String> deleteRow) {
        item.folders().forEach(TrashPurger::requireItemFolder);
        return Boolean.TRUE.equals(tx.execute(status -> {
            if (!lockExpired.test(item.id())) {
                return false;
            }
            for (String folder : item.folders()) {
                storageService.deleteByPrefix(folder);
            }
            return deleteRow.test(item.id());
        }));
    }

    /**
     * Purges one item an Admin chose, through the same folder guard, lock, storage-then-row order and re-check as the daily
     * purge. A missing item (nothing selected) or one restored meanwhile is not found.
     */
    public void purgeNow(String kind, String id, Optional<Expired> item, Predicate<String> lockTrashed,
                         Predicate<String> deleteRow) {
        Expired target = item.orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + kind + " " + id));
        if (!purgeOne(target, lockTrashed, deleteRow)) {
            throw new EntityNotFoundException("Not in the trash: " + kind + " " + id);
        }
    }
}
