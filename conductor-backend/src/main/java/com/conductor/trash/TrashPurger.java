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
 * The part of a purge every kind shares (COND-163): for each expired item, its content folders go first, with no
 * transaction open, then a short transaction removes the row and what hangs off it. A failed step leaves the row, so the
 * next run finds the item again. Never logs content, only ids.
 *
 * <p>shortcut: a restore that lands between the last re-check and the storage delete leaves a live item whose content
 * files are gone; the window is the few milliseconds of one delete call, and the re-check right before it keeps it that
 * small. Upgrade to a restore that refuses an item whose purge has started if that ever happens in practice.
 */
@Component
public class TrashPurger {

    private static final Logger LOG = LoggerFactory.getLogger(TrashPurger.class);

    /**
     * An item's own folder and nothing wider: {@code {projectId}/docs/{id}/}, {@code {projectId}/knowledge/{id}/},
     * {@code {projectId}/issues/{workItemId}/{id}/}, or the {@code projects/}-prefixed image folder of a Project Doc.
     */
    private static final Pattern ITEM_FOLDER = Pattern.compile(
            "^(?:projects/)?[^/\\s]+/(?:docs|knowledge)/[^/\\s]+/$|^[^/\\s]+/issues/[^/\\s]+/[^/\\s]+/$");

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
     * @param stillExpired whether the item is still trashed and past the cutoff
     * @param deleteRow    removes the row, its dependents and its index entry inside the transaction it is called in;
     *                     false when the item is no longer trashed past the cutoff (restored meanwhile)
     * @param remaining    expired items left after the batch
     */
    public TrashPurgeService.Result purgeBatch(String kind, List<Expired> batch, Predicate<String> stillExpired,
                                               Predicate<String> deleteRow, LongSupplier remaining) {
        int purged = 0;
        int failed = 0;
        for (Expired item : batch) {
            try {
                if (purgeOne(item, stillExpired, deleteRow)) {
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
    boolean purgeOne(Expired item, Predicate<String> stillExpired, Predicate<String> deleteRow) {
        item.folders().forEach(TrashPurger::requireItemFolder);
        if (!stillExpired.test(item.id())) {
            return false;
        }
        for (String folder : item.folders()) {
            storageService.deleteByPrefix(folder);
        }
        return Boolean.TRUE.equals(tx.execute(status -> deleteRow.test(item.id())));
    }

    /**
     * Purges one item an Admin chose, through the same folder guard, storage-then-row order and re-check as the daily
     * purge. A missing item (nothing selected) or one restored meanwhile is not found.
     */
    public void purgeNow(String kind, String id, Optional<Expired> item, Predicate<String> stillTrashed,
                         Predicate<String> deleteRow) {
        Expired target = item.orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + kind + " " + id));
        if (!purgeOne(target, stillTrashed, deleteRow)) {
            throw new EntityNotFoundException("Not in the trash: " + kind + " " + id);
        }
    }
}
