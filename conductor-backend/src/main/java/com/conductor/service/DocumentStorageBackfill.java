package com.conductor.service;

import com.conductor.entity.Document;
import com.conductor.repository.DocumentRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Objects;
import java.util.function.LongSupplier;

/**
 * COND-137: moves the text of documents saved before COND-135 (still in {@code documents.content}) to the hash-named
 * object a save would have written, so the column can be dropped later. The {@code document-storage-backfill}
 * scheduled job runs one bounded batch per call.
 *
 * <p>Per row: read a snapshot (short read transaction), upload with {@code uploadIfAbsent} and download-verify the
 * hash with no transaction open, then lock the row and re-check it is unchanged before pointing it at the object and
 * clearing {@code content}. A row that changed meanwhile is skipped; a failure leaves the row as it was. Each step is
 * idempotent, so overlapping or repeated runs (and a crash at any point) are safe: the row lock plus the re-check is
 * what makes concurrent runs correct, the job lease only avoids the wasted work. Never logs document text.
 *
 * <p>Off by default ({@code conductor.documents.backfill.enabled=false}): the scheduler job may exist and fire, but a
 * disabled run returns at once without touching rows or storage, so code that still reads {@code content} can be
 * rolled back safely until the backfill is deliberately switched on. It also refuses to run while
 * {@code conductor.documents.row-copy.enabled} is true.
 */
@Component
public class DocumentStorageBackfill {

    private static final Logger LOG = LoggerFactory.getLogger(DocumentStorageBackfill.class);

    /** What one run did; {@code remaining} is counted after the batch. */
    public record Result(int moved, int skipped, int failed, long remaining) {}

    /** What the snapshot step saw: enough to know the version the upload was made from. */
    private record Snapshot(String id, String projectId, String workItemId, String contentType, String content,
                            String contentHash, String storagePath) {}

    private final DocumentRepository documentRepository;
    private final StorageService storageService;
    private final TransactionTemplate readTx;
    private final TransactionTemplate writeTx;
    private final boolean enabled;
    private final boolean rowCopyEnabled;
    private final int batchSize;
    private final long maxNanos;
    private final LongSupplier nanoClock;

    @Autowired
    public DocumentStorageBackfill(DocumentRepository documentRepository,
                                   StorageService storageService,
                                   PlatformTransactionManager transactionManager,
                                   @Value("${conductor.documents.backfill.enabled:false}") boolean enabled,
                                   @Value("${conductor.documents.row-copy.enabled:true}") boolean rowCopyEnabled,
                                   @Value("${conductor.documents.backfill.batch-size:100}") int batchSize,
                                   @Value("${conductor.documents.backfill.max-seconds:20}") long maxSeconds) {
        this(documentRepository, storageService, transactionManager, enabled, rowCopyEnabled, batchSize, Duration.ofSeconds(maxSeconds),
                System::nanoTime);
    }

    DocumentStorageBackfill(DocumentRepository documentRepository, StorageService storageService,
                            PlatformTransactionManager transactionManager, boolean enabled,
                            boolean rowCopyEnabled, int batchSize,
                            Duration budget, LongSupplier nanoClock) {
        this.enabled = enabled;
        this.rowCopyEnabled = rowCopyEnabled;
        this.documentRepository = documentRepository;
        this.storageService = storageService;
        this.readTx = new TransactionTemplate(transactionManager);
        this.readTx.setReadOnly(true);
        this.writeTx = new TransactionTemplate(transactionManager);
        this.batchSize = Math.max(1, batchSize);
        this.maxNanos = budget.toNanos();
        this.nanoClock = nanoClock;
    }

    /** The scheduled job body: one batch over every project. */
    public void run() {
        run(null);
    }

    /** One batch, restricted to one project when {@code projectId} is given (tests share a database). */
    Result run(String projectId) {
        if (!enabled) {
            LOG.info("document-storage-backfill: disabled (set conductor.documents.backfill.enabled=true to run)");
            return new Result(0, 0, 0, 0);
        }
        if (rowCopyEnabled) {
            // The backfill nulls content, which the row copy keeps for rollback; saves would also refill rows, so remaining never hits 0.
            LOG.warn("document-storage-backfill: refusing to run while conductor.documents.row-copy.enabled=true (turn the row copy off first)");
            return new Result(0, 0, 0, 0);
        }
        long start = nanoClock.getAsLong();
        List<String> ids = projectId == null
                ? documentRepository.findBackfillCandidateIds(batchSize)
                : documentRepository.findBackfillCandidateIdsInProject(projectId, batchSize);
        int moved = 0;
        int skipped = 0;
        int failed = 0;
        for (String id : ids) {
            if (nanoClock.getAsLong() - start >= maxNanos) {
                break;
            }
            try {
                if (moveOne(id)) {
                    moved++;
                } else {
                    skipped++;
                }
            } catch (RuntimeException e) {
                failed++;
                LOG.warn("document-storage-backfill: document {} left as it was: {}", id, e.toString());
            }
        }
        long remaining = projectId == null
                ? documentRepository.countHoldingText()
                : documentRepository.countHoldingTextInProject(projectId);
        if (!ids.isEmpty()) {
            LOG.info("document-storage-backfill: moved={} skipped={} failed={} remaining={}",
                    moved, skipped, failed, remaining);
        }
        return new Result(moved, skipped, failed, remaining);
    }

    /** True when the row was moved, false when it was skipped (gone, already moved, or changed since the snapshot). */
    private boolean moveOne(String id) {
        Snapshot seen = readTx.execute(status -> documentRepository.findById(id)
                .filter(d -> d.getContent() != null)
                .map(DocumentStorageBackfill::snapshot)
                .orElse(null));
        if (seen == null) {
            return false;
        }
        byte[] bytes = seen.content().getBytes(StandardCharsets.UTF_8);
        String hash = DocumentContent.sha256HexOf(bytes);
        String path = DocumentService.objectPath(seen.projectId(), seen.workItemId(), seen.id(), hash);

        storageService.uploadIfAbsent(path, bytes, DocumentService.storedContentType(seen.contentType()));
        if (!hash.equals(DocumentContent.sha256HexOf(storageService.download(path)))) {
            throw new IllegalStateException("object " + path + " does not hash to " + hash + " after upload");
        }

        Outcome outcome = writeTx.execute(status -> commit(seen, hash, path));
        if (outcome == Outcome.GONE) {
            // The document was deleted after the snapshot and its folder cleaned before our upload recreated the
            // object. The folder is keyed by this unique document id, so nothing else can point at the object.
            deleteQuietly(path);
        }
        boolean moved = outcome == Outcome.MOVED;
        // A stored hash that disagrees with the text means the legacy object may be the only trace of other
        // content (and a version may point at it): keep it for manual recovery. The commit logged the mismatch.
        boolean hashAgrees = seen.contentHash() == null || seen.contentHash().equals(hash);
        if (moved && hashAgrees && DocumentService.isLegacyStoragePath(seen.storagePath(), hash)
                && !path.equals(seen.storagePath())) {
            deleteQuietly(seen.storagePath());
        }
        return moved;
    }

    private enum Outcome { MOVED, SKIPPED, GONE }

    private Outcome commit(Snapshot seen, String hash, String path) {
        Document locked = documentRepository.findForUpdateById(seen.id()).orElse(null);
        if (locked == null) {
            return Outcome.GONE;
        }
        if (locked.getContent() == null
                || !hash.equals(DocumentContent.sha256Hex(locked.getContent()))
                || !Objects.equals(locked.getContentHash(), seen.contentHash())
                || !Objects.equals(locked.getStoragePath(), seen.storagePath())) {
            return Outcome.SKIPPED;
        }
        if (seen.contentHash() != null && !seen.contentHash().equals(hash)) {
            LOG.warn("document-storage-backfill: document {} stored hash {} did not match its text; set to {}",
                    seen.id(), seen.contentHash(), hash);
        }
        locked.setStoragePath(path);
        locked.setContent(null);
        locked.setContentHash(hash);
        documentRepository.save(locked);
        return Outcome.MOVED;
    }

    private static Snapshot snapshot(Document d) {
        return new Snapshot(d.getId(), d.getWorkItem().getProject().getId(), d.getWorkItem().getId(),
                d.getContentType(), d.getContent(), d.getContentHash(), d.getStoragePath());
    }

    private void deleteQuietly(String path) {
        try {
            storageService.delete(path);
        } catch (RuntimeException e) {
            LOG.warn("document-storage-backfill: could not delete object {}: {}", path, e.toString());
        }
    }
}
