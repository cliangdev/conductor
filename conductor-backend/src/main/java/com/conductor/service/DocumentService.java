package com.conductor.service;

import com.conductor.creative.AfterCommitStorageCleanup;
import com.conductor.entity.Document;
import com.conductor.entity.DocumentEditKey;
import com.conductor.entity.DocumentPastFilename;
import com.conductor.entity.WorkItem;
import com.conductor.exception.DocumentBaseHashRequiredException;
import com.conductor.exception.ConflictException;
import com.conductor.exception.UnprocessableEntityException;
import com.conductor.exception.DocumentConflictException;
import com.conductor.exception.FileTooLargeException;
import com.conductor.exception.ForbiddenException;
import com.conductor.exception.StorageUploadException;
import com.conductor.exception.UnprocessableEntityException;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.DocumentEditKeyRepository;
import com.conductor.repository.DocumentPastFilenameRepository;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.anchoring.CommentAnchorService;
import com.conductor.service.view.DocumentView;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.PersistenceException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import java.util.stream.Stream;

@Service
public class DocumentService {

    static final String NAME_TAKEN = "That name is taken";

    static final int MAX_CONTENT_BYTES = 52_428_800; // 50 MB

    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(DocumentService.class);

    private static final Set<String> TEXT_CONTENT_TYPES = Set.of("text/markdown", "text/plain", "text/html");

    /** What an object may be labelled in storage; anything else is stored as application/octet-stream. */
    private static final Set<String> STORED_CONTENT_TYPES = Set.of("text/markdown", "text/plain", "text/html",
            "text/csv", "application/json", "application/pdf");

    private static final String NO_LONGER_EXISTS = "This document no longer exists. Create it without "
            + "baseContentHash, or read the Work Item's documents first.";

    private final DocumentRepository documentRepository;
    private final WorkItemRepository workItemRepository;
    private final StorageService gcpStorageService;
    private final CommentRepository commentRepository;
    private final ProjectSecurityService projectSecurityService;
    private final CommentAnchorService commentAnchorService;
    private final int signedUrlExpiryMinutes;
    private final DocumentContentReader contentReader;
    private final DocumentEditKeyRepository editKeyRepository;

    /**
     * Expand/contract for rollback safety: the release before cloud storage became the only copy reads document
     * text from {@code documents.content} alone. While this is on, every save also writes the text there, in the
     * same transaction as the hash-named object's row switch, so rolling the backend back never shows empty
     * documents. shortcut: remove the row copy (and drop this switch) once rollback to that release is no longer
     * wanted; the reader already prefers row text, so removing it later needs a backfill-free flip to false first.
     */
    private final boolean rowCopyEnabled;

    /** Records a version with each content change; null only in plain unit tests, where no history is kept. */
    private DocumentVersionService versionService;

    @Autowired(required = false)
    void setVersionService(DocumentVersionService versionService) {
        this.versionService = versionService;
    }

    /** Names a document had before a rename (COND-193); null only in plain unit tests, where renames leave none. */
    private DocumentPastFilenameRepository pastFilenames;

    @Autowired(required = false)
    void setPastFilenames(DocumentPastFilenameRepository pastFilenames) {
        this.pastFilenames = pastFilenames;
    }

    /** Removes a deleted document's search row; null only in plain unit tests. */
    private com.conductor.search.SearchIndexWriter searchIndex;

    @Autowired(required = false)
    void setSearchIndex(com.conductor.search.SearchIndexWriter searchIndex) {
        this.searchIndex = searchIndex;
    }

    /** Wraps one short database step; null only in plain unit tests, where the step simply runs. */
    private final TransactionTemplate tx;
    private final TransactionTemplate readTx;
    private final TransactionTemplate newTx;

    /**
     * Re-reads a row after locking it. The locking query returns the instance this transaction already holds
     * without reloading it, so a caller that read the document earlier in the same transaction (accepting a
     * suggestion does) would compare against the text it read before the lock. Null only in plain unit tests.
     */
    @PersistenceContext
    private EntityManager entityManager;

    /** For plain unit tests: no transaction manager, so each database step just runs. */
    public DocumentService(DocumentRepository documentRepository,
                           WorkItemRepository workItemRepository,
                           StorageService gcpStorageService,
                           CommentRepository commentRepository,
                           ProjectSecurityService projectSecurityService,
                           CommentAnchorService commentAnchorService,
                           int signedUrlExpiryMinutes) {
        this(documentRepository, workItemRepository, gcpStorageService, commentRepository, projectSecurityService,
                commentAnchorService, signedUrlExpiryMinutes, new DocumentContentReader(gcpStorageService), null,
                null, true);
    }

    @Autowired
    public DocumentService(DocumentRepository documentRepository,
                           WorkItemRepository workItemRepository,
                           StorageService gcpStorageService,
                           CommentRepository commentRepository,
                           ProjectSecurityService projectSecurityService,
                           CommentAnchorService commentAnchorService,
                           @Value("${gcp.signed-url.expiry-minutes:15}") int signedUrlExpiryMinutes,
                           DocumentContentReader contentReader,
                           PlatformTransactionManager transactionManager,
                           DocumentEditKeyRepository editKeyRepository,
                           @Value("${conductor.documents.row-copy.enabled:true}") boolean rowCopyEnabled) {
        this.rowCopyEnabled = rowCopyEnabled;
        this.documentRepository = documentRepository;
        this.workItemRepository = workItemRepository;
        this.gcpStorageService = gcpStorageService;
        this.commentRepository = commentRepository;
        this.projectSecurityService = projectSecurityService;
        this.commentAnchorService = commentAnchorService;
        this.signedUrlExpiryMinutes = signedUrlExpiryMinutes;
        this.contentReader = contentReader;
        this.editKeyRepository = editKeyRepository;
        if (transactionManager == null) {
            this.tx = null;
            this.readTx = null;
            this.newTx = null;
        } else {
            this.tx = new TransactionTemplate(transactionManager);
            this.readTx = new TransactionTemplate(transactionManager);
            this.readTx.setReadOnly(true);
            this.newTx = new TransactionTemplate(transactionManager);
            this.newTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Where a version lives
    //
    // Every save writes its content to a new object {projectId}/issues/{workItemId}/{documentId}/{contentHash}
    // and the row then points at it (storage_path). The row's own text is a temporary copy (rowCopyEnabled), null
    // when that is off. An object is never overwritten, so a
    // reader never sees half a write, and an upload that is never committed harms nothing. No storage call is
    // made inside a database transaction that holds a row lock: the lock is taken only for the short commit step.
    // ---------------------------------------------------------------------------------------------

    public DocumentView createDocument(String projectId, String workItemId, String filename, String content,
                                       String contentType) {
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        ProjectActor actor = projectSecurityService.requireProjectEditor(projectId);
        checkSize(content);

        String resolvedContentType = contentType != null ? contentType : "text/markdown";
        Document saved = insertNew(projectId, workItem, filename, content, resolvedContentType,
                versionStamp(actor, null));
        return toDocumentView(saved, workItemId, content);
    }

    /** A document's versions, newest first. A non-member, a missing Work Item or a missing document is a 404. */
    public DocumentVersionService.Page listVersions(String projectId, String workItemId, String filename,
                                                    Integer limit, String cursor, boolean namedOnly,
                                                    String documentId) {
        findWorkItemInProject(projectId, workItemId);
        return versionService.list(documentToRead(workItemId, filename, documentId).getId(), limit, cursor, namedOnly);
    }

    /**
     * The live document a version read means: the one {@code documentId} names, whatever it is called now, or without
     * it the one that holds {@code filename}. Unlike {@link #getDocumentByFilename} it never follows a past name.
     */
    private Document documentToRead(String workItemId, String filename, String documentId) {
        return inReadTx(() -> isBlank(documentId)
                ? documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull(workItemId, filename)
                : documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(documentId, workItemId))
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
    }

    /**
     * Names, renames or clears a version. Metadata only: one UPDATE of the version row, no document lock, no
     * content, no new version. A non-member is a 404, a member who may not edit a 403, an unknown version a 404.
     */
    public DocumentVersionService.Summary nameVersion(String projectId, String workItemId, String filename,
                                                      int number, String name) {
        return nameVersion(projectId, workItemId, filename, number, name, null);
    }

    /** As above; with {@code expectedDocumentId} the version is named only on that document (see {@link #liveTarget}). */
    public DocumentVersionService.Summary nameVersion(String projectId, String workItemId, String filename,
                                                      int number, String name, String expectedDocumentId) {
        requireEditorHidingProject(projectId);
        findWorkItemInProject(projectId, workItemId);
        String documentId = inReadTx(() -> liveTarget(workItemId, filename, expectedDocumentId))
                .orElseThrow(() -> new EntityNotFoundException("Document not found")).getId();
        return versionService.rename(documentId, number, name)
                .orElseThrow(() -> new EntityNotFoundException("Version not found"));
    }

    /** One version's text, hash-verified, with the summary. A non-member or a missing document or version is a 404. */
    public VersionContent readVersion(String projectId, String workItemId, String filename, int number,
                                      String documentId) {
        findWorkItemInProject(projectId, workItemId);
        Document document = documentToRead(workItemId, filename, documentId);
        DocumentVersionService.Located version = versionService.find(document.getId(), number)
                .orElseThrow(() -> new EntityNotFoundException("Version not found"));
        String hash = version.summary().contentHash();
        if ((hash == null && version.storagePath() == null) || Long.valueOf(0).equals(version.summary().sizeBytes())) {
            // Contentless or empty: never recorded now, but an old link may point at one. It reads as empty text.
            return new VersionContent(version.summary(), "");
        }
        if (hash == null) {
            throw new DocumentContentMissingException(document.getId(), version.storagePath(), null);
        }
        String text = readVersionText(projectId, workItemId, document, version, hash);
        return new VersionContent(version.summary(), text);
    }

    /**
     * The current content is read from the row (its text, or its hash-named object), judged by the row's effective
     * hash so a document from before storage (text, no hash) still reads. Any other version is read from its
     * recorded path, then from the hash-named object, always verified against the version's hash: a version that
     * began at a mutable path or in the row is moved onto the hash-named object by the next save, or by the
     * storage backfill, so either place may hold it.
     */
    private String readVersionText(String projectId, String workItemId, Document document,
                                    DocumentVersionService.Located version, String hash) {
        if (hash.equals(Seen.of(document).hash())) {
            String current = readCurrentOrNull(document);
            if (current != null) {
                return current;
            }
        }
        String hashNamed = objectPath(projectId, workItemId, document.getId(), hash);
        DocumentContentMissingException missing = null;
        for (String path : Stream.of(version.storagePath(), hashNamed).filter(Objects::nonNull).distinct().toList()) {
            try {
                return contentReader.readObject(document.getId(), path, hash);
            } catch (DocumentContentMissingException e) {
                missing = e;
            }
        }
        throw missing != null ? missing : new DocumentContentMissingException(document.getId(), hashNamed, null);
    }

    private String readCurrentOrNull(Document document) {
        try {
            return contentReader.read(document);
        } catch (DocumentContentMissingException e) {
            return null; // fall through to the other places this content may live
        }
    }

    public record VersionContent(DocumentVersionService.Summary version, String content) { }

    /** The outcome of a restore: the version it made, or none when the content was already current. */
    public record RestoreOutcome(DocumentVersionService.Summary version, boolean alreadyCurrent) { }

    /**
     * Restores version {@code number} as a new version: a save like any other (base hash, locked commit, comment
     * re-anchoring) whose content is the old version's text. Nothing is deleted. The old text is read and verified
     * before the transaction, so no storage read happens under the lock. A non-member is a 404, a member who may not
     * edit a 403, a stale base a 409 with the current hash, a missing base a 428. Content equal to the current
     * content succeeds and adds no version.
     */
    public RestoreOutcome restoreVersion(String projectId, String workItemId, String filename, int number,
                                         String baseContentHash) {
        return restoreVersion(projectId, workItemId, filename, number, baseContentHash, null);
    }

    /** As above; with {@code expectedDocumentId} the restore goes to that document only (see {@link #liveTarget}). */
    public RestoreOutcome restoreVersion(String projectId, String workItemId, String filename, int number,
                                         String baseContentHash, String expectedDocumentId) {
        ProjectActor actor = requireEditorHidingProject(projectId);
        findWorkItemInProject(projectId, workItemId);
        boolean pinned = !isBlank(expectedDocumentId);
        // First, so a name that now belongs to another document is refused before anything of it is read.
        Document seen = inReadTx(() -> liveTarget(workItemId, filename, expectedDocumentId))
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
        VersionContent old = readVersion(projectId, workItemId, filename, number, seen.getId());
        String seenHash = Seen.of(seen).hash();
        requireBase(seenHash, baseContentHash, false);
        String oldHash = old.version().contentHash();
        if (oldHash == null) {
            // A contentless version reads as empty text but holds nothing to restore: a 422, not a storage fault.
            throw new com.conductor.exception.UnprocessableEntityException("This version has no text to restore");
        }
        if (oldHash.equals(seenHash)) {
            return new RestoreOutcome(null, true);
        }
        checkSize(old.content());
        String contentType = seen.getContentType() != null ? seen.getContentType() : "text/markdown";
        String hashNamed = objectPath(projectId, workItemId, seen.getId(), oldHash);
        boolean objectExists = versionService.find(seen.getId(), number)
                .map(v -> hashNamed.equals(v.storagePath())).orElse(false);
        DocumentVersionService.Stamp stamp = versionStamp(actor, null).restoring(number);
        DocumentWriteResult saved = saveOver(projectId, workItemId, filename, seen, baseContentHash, old.content(),
                contentType, true, null, null, false, stamp, objectExists, pinned);
        // The version this restore wrote, not the newest one now: a save that lands after our commit must not be named.
        return new RestoreOutcome(saved.recorded(), false);
    }

    @Transactional(readOnly = true)
    public List<DocumentView> listDocuments(String projectId, String workItemId) {
        findWorkItemInProject(projectId, workItemId);
        // Summaries only: the list never reads document content (no row text, no download).
        List<DocumentRepository.Summary> summaries = documentRepository.findSummariesByWorkItemId(workItemId);
        Map<String, List<String>> past = pastNamesByDocument(workItemId, summaries);
        return summaries.stream()
                .map(d -> new DocumentView(d.getId(), d.getWorkItemId(), d.getFilename(), d.getContentType(),
                        d.getCreatedAt(), null, d.getStoragePath(), null, null, d.getUpdatedAt(),
                        d.getContentHash(), past.getOrDefault(d.getId(), List.of())))
                .toList();
    }

    /**
     * Each live document's past names for the list, from one query for the whole Work Item. A name a live document
     * holds now is left out, and a name goes to the document renamed away from it most recently only, so what a
     * client resolves from this list is what a read by that name would open.
     */
    private Map<String, List<String>> pastNamesByDocument(String workItemId, List<DocumentRepository.Summary> live) {
        if (pastFilenames == null) {
            return Map.of();
        }
        Set<String> taken = new java.util.HashSet<>();
        live.forEach(d -> taken.add(d.getFilename()));
        Map<String, List<String>> byDocument = new java.util.HashMap<>();
        for (DocumentPastFilename past : pastFilenames.findLiveByWorkItemId(workItemId)) {
            if (taken.add(past.getFilename())) { // newest rename first, so the first holder of a name keeps it
                byDocument.computeIfAbsent(past.getDocumentId(), k -> new java.util.ArrayList<>()).add(past.getFilename());
            }
        }
        return byDocument;
    }

    public DocumentView getDocument(String projectId, String workItemId, String docId) {
        findWorkItemInProject(projectId, workItemId);
        Loaded loaded = load(() -> documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(docId, workItemId),
                d -> TEXT_CONTENT_TYPES.contains(d.getContentType()));
        return toEnrichedDocumentView(loaded.document(), workItemId, loaded.content());
    }

    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType) {
        return upsertDocumentByFilename(projectId, workItemId, filename, content, requestContentType, null);
    }

    /**
     * Upsert by filename. Creating needs no hash. Overwriting needs the current one: none is a 428, a different
     * one a 409 carrying the current hash, even if the new content equals the current content. A hash for a
     * document that does not exist is a 409 too: the caller believes it is overwriting something that is gone.
     * Identical content (same hash and type) writes nothing.
     *
     * <p>Order: read the row (no lock) and refuse a stale caller cheaply; upload the content to its hash-named
     * object; then one short transaction locks the row, checks again, and points the row at the new object.
     */
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType,
                                                        String baseContentHash) {
        return upsertDocumentByFilename(projectId, workItemId, filename, content, requestContentType,
                baseContentHash, null);
    }

    /**
     * As above, and {@code withinCommit} runs inside the short commit transaction, after the base hash has been
     * re-checked and before the row is switched to the new version: whatever it writes commits or rolls back
     * together with the swap. Accepting a suggestion resolves its comment this way. It runs for a no-op save too,
     * and never for a save that is refused.
     */
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType,
                                                        String baseContentHash, Runnable withinCommit) {
        return upsertDocumentByFilename(projectId, workItemId, filename, content, requestContentType,
                baseContentHash, withinCommit, false);
    }

    /**
     * As above. {@code allowMissingBase} is the transition for clients that predate the base hash: overwriting an
     * existing document that has content without a base hash is then accepted (last write wins) and the result
     * says so ({@link DocumentWriteResult#legacyOverwrite()}). A wrong hash is a 409 either way.
     */
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType,
                                                        String baseContentHash, Runnable withinCommit,
                                                        boolean allowMissingBase) {
        return upsertDocumentByFilename(projectId, workItemId, filename, content, requestContentType,
                baseContentHash, withinCommit, allowMissingBase, null);
    }

    /**
     * As above. {@code versionSource} names how the save arrived when the request's credential does not say (an
     * accepted suggestion is {@code suggestion}); null takes it from the credential.
     */
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType,
                                                        String baseContentHash, Runnable withinCommit,
                                                        boolean allowMissingBase, String versionSource) {
        return upsertDocumentByFilename(projectId, workItemId, filename, content, requestContentType, baseContentHash,
                withinCommit, allowMissingBase, versionSource, null);
    }

    /**
     * As above, for a caller that knows which document it means (COND-193). With {@code documentId} the write goes to
     * that document or nowhere: see {@link #liveTarget}. Without it the filename alone decides, as it always did.
     * The checks run after the permission checks, so a name is only ever shown to someone who may edit.
     */
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType,
                                                        String baseContentHash, Runnable withinCommit,
                                                        boolean allowMissingBase, String versionSource,
                                                        String documentId) {
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        ProjectActor actor = projectSecurityService.requireProjectEditor(projectId);
        DocumentVersionService.Stamp stamp = versionStamp(actor, versionSource);
        String contentType = requestContentType != null ? requestContentType : "text/markdown";
        checkSize(content);
        boolean pinned = !isBlank(documentId);

        Document seen = inReadTx(() -> liveTarget(workItemId, filename, documentId)).orElse(null);
        if (seen == null) {
            return create(projectId, workItem, filename, content, contentType, baseContentHash, stamp);
        }
        String seenHash = Seen.of(seen).hash();
        boolean legacy = allowMissingBase && isBlank(baseContentHash) && seenHash != null;
        requireBase(seenHash, baseContentHash, allowMissingBase);
        DocumentWriteResult saved = saveOver(projectId, workItemId, filename, seen, baseContentHash, content,
                contentType, false, withinCommit, null, allowMissingBase, stamp, false, pinned);
        return legacy ? saved.asLegacyOverwrite() : saved;
    }

    /**
     * Applies an edit to the document's text and saves it through the same checks and save as an overwrite. The
     * row is read without a lock and the base hash checked (a stale caller learns nothing, so no download), the
     * current text is downloaded outside any transaction and {@code edit} runs on it in memory, the result is
     * uploaded, and the short commit step re-checks that the document is still the version the edit was
     * computed from. A missing document is a 404; an edit never creates one. Whatever {@code edit} throws saves
     * nothing.
     *
     * <p>{@code checkRequest} validates the request itself (limits, shape of the edits). It runs after the access
     * checks, so a caller who may not edit never learns anything from it, and before anything is read.
     *
     * <p>With {@code idempotent} (COND-127) a retry is safe. The first read also fetches this caller's key row for the
     * document: the same request returns the stored response at once (no lock, no storage call, even if the document
     * has changed since), a different request under the same key is a 422. Otherwise the key is stored in the commit
     * transaction, under the row lock and before the base hash is compared, so a duplicate that arrived while the
     * first was still running waits for the lock, finds the key and replays the first response instead of failing
     * on the new hash. A refused edit stores nothing (its transaction rolls back, key included).
     */
    public EditOutcome editDocumentByFilename(String projectId, String workItemId, String filename,
                                              String baseContentHash, Runnable checkRequest,
                                              UnaryOperator<String> edit, IdempotentEdit idempotent) {
        ProjectActor editor = requireEditorHidingProject(projectId);
        DocumentVersionService.Stamp stamp = versionStamp(editor, null);
        checkRequest.run();
        String actor = idempotent == null ? null : projectSecurityService.currentActorId();

        Document seen = null;
        String text = null;
        for (int attempt = 0; text == null; attempt++) {
            EditRead read = readForEdit(projectId, workItemId, filename, actor, idempotent);
            seen = read.document();
            if (read.key() != null && read.key().getExpiresAt().isAfter(OffsetDateTime.now())) {
                return new EditOutcome(null, replayOf(read.key(), idempotent));
            }
            requireBase(Seen.of(seen).hash(), baseContentHash, false);
            try {
                text = contentReader.read(seen);
            } catch (DocumentContentMissingException replaced) {
                // A newer version committed and its writer removed this object after we read the row: look again.
                if (attempt > 0) {
                    throw replaced;
                }
                continue;
            }
            if (text == null) {
                throw new UnprocessableEntityException("This document has no text to edit.");
            }
        }
        String edited = edit.apply(text);
        checkSize(edited);
        String contentType = seen.getContentType() != null ? seen.getContentType() : "text/markdown";
        Consumer<Document> underLock = idempotent == null ? null : locked -> storeKey(locked, actor, idempotent);
        try {
            return new EditOutcome(saveOver(projectId, workItemId, filename, seen, baseContentHash, edited,
                    contentType, true, null, underLock, false, stamp, false), null);
        } catch (EditReplayed replayed) {
            return new EditOutcome(null, replayed.response);
        }
    }

    /** What an edit returned: the save, or the stored response of the first call when this one is a replay. */
    public record EditOutcome(DocumentWriteResult saved, String storedResponse) { }

    /**
     * The retry key of an edit: the client's key, the fingerprint of the request it was first sent with, and the
     * body to store with the key (called only when the edit is about to commit).
     */
    public record IdempotentEdit(String key, String fingerprint, Supplier<String> response) { }

    private static final java.time.Duration KEY_LIFETIME = java.time.Duration.ofHours(24);

    private static final String KEY_REUSED = "This idempotency key was already used on this document with different "
            + "edits. Send a new key for a different edit; nothing was saved.";

    /** Signals, from inside the commit transaction, that the first call with this key already committed. */
    private static final class EditReplayed extends RuntimeException {
        final transient String response;

        EditReplayed(String response) {
            super(null, null, false, false);
            this.response = response;
        }
    }

    private record EditRead(Document document, DocumentEditKey key) { }

    /**
     * One statement: the document, the caller's key row for it (if the request carries a key) and the check that the
     * Work Item is in the project. When nothing comes back a second read says which of the two is missing.
     */
    private EditRead readForEdit(String projectId, String workItemId, String filename, String actor,
                                 IdempotentEdit idempotent) {
        List<Object[]> rows = inReadTx(() -> documentRepository.findForEdit(projectId, workItemId, filename, actor,
                idempotent == null ? null : idempotent.key()));
        if (rows.isEmpty()) {
            findWorkItemInProject(projectId, workItemId);
            // An edit never follows a rename on its own: the caller (an editor, checked) is told the current name.
            livePastNameHolder(workItemId, filename).ifPresent(renamed -> {
                throw renamedConflict(renamed);
            });
            throw new EntityNotFoundException("Document not found");
        }
        return new EditRead((Document) rows.get(0)[0], (DocumentEditKey) rows.get(0)[1]);
    }

    private static String replayOf(DocumentEditKey stored, IdempotentEdit idempotent) {
        if (!stored.getRequestFingerprint().equals(idempotent.fingerprint())) {
            throw new UnprocessableEntityException(KEY_REUSED);
        }
        return stored.getResponse();
    }

    /**
     * Stores the key inside the commit transaction, right after the row lock. One statement stores it, replaces an
     * expired row under the same key and removes up to 100 other expired keys. If a live key was already there, the
     * first call committed (we hold the lock it released): replay it, or refuse a different request.
     */
    private void storeKey(Document locked, String actor, IdempotentEdit idempotent) {
        OffsetDateTime now = OffsetDateTime.now();
        int stored = editKeyRepository.insertIfAbsent(UUID.randomUUID().toString(), locked.getId(), actor,
                idempotent.key(), idempotent.fingerprint(), idempotent.response().get(), now,
                now.plus(KEY_LIFETIME));
        if (stored == 0) {
            DocumentEditKey existing = editKeyRepository.findByDocumentIdAndUserIdAndIdempotencyKey(locked.getId(),
                    actor, idempotent.key()).orElseThrow();
            throw new EditReplayed(replayOf(existing, idempotent));
        }
    }

    /**
     * Refuses a caller who may not edit. A non-member gets the not-found a missing Work Item gets, a member who is
     * not an editor the 403. The common case (an editor) is one membership read, not the two that checking access
     * and then the role would be.
     */
    private ProjectActor requireEditorHidingProject(String projectId) {
        try {
            return projectSecurityService.requireProjectEditor(projectId);
        } catch (ForbiddenException refused) {
            try {
                projectSecurityService.requireProjectAccess(projectId);
            } catch (ForbiddenException notAMember) {
                throw new EntityNotFoundException("Work Item not found");
            }
            throw refused;
        }
    }

    /** Edit without a retry key: for callers that do not need one. */
    public DocumentWriteResult editDocumentByFilename(String projectId, String workItemId, String filename,
                                                      String baseContentHash, Runnable checkRequest,
                                                      UnaryOperator<String> edit) {
        return editDocumentByFilename(projectId, workItemId, filename, baseContentHash, checkRequest, edit, null)
                .saved();
    }

    /**
     * The live document a write by filename means. Without {@code documentId} that is whoever holds the name. With it:
     * the holder of the name when that is the document; the document live under another name is a 409 naming it, whatever
     * holds the requested name; a document in Trash, purged, or in another Work Item is the "no longer exists" 409 with no
     * other hint. Callers have checked permissions. Runs in the caller's read transaction.
     */
    private Optional<Document> liveTarget(String workItemId, String filename, String documentId) {
        Optional<Document> byName = documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull(workItemId, filename);
        if (isBlank(documentId) || byName.filter(d -> d.getId().equals(documentId)).isPresent()) {
            return byName;
        }
        Document meant = documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(documentId, workItemId)
                .orElseThrow(() -> new DocumentConflictException(NO_LONGER_EXISTS, null));
        if (meant.getFilename().equals(filename)) {
            return Optional.of(meant); // renamed back between the two reads
        }
        throw renamedConflict(meant);
    }

    /** What a save saw when it read the row: enough to know the version it started from. */
    private record Seen(String id, String hash, String storagePath) {
        static Seen of(Document row) {
            String hash = row.getContentHash() != null ? row.getContentHash()
                    : DocumentContent.sha256Hex(row.getContent());
            return new Seen(row.getId(), hash, row.getStoragePath());
        }
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    /**
     * A missing base hash is a 428, a different one a 409 carrying the current hash. A document with no content
     * hash (created empty) has nothing to clobber: any base, or none, is accepted. {@code allowMissingBase} is the
     * legacy-client transition: a missing base is accepted, a wrong one is still a 409.
     */
    private static void requireBase(String currentHash, String baseContentHash, boolean allowMissingBase) {
        if (currentHash == null) {
            return;
        }
        if (isBlank(baseContentHash)) {
            if (allowMissingBase) {
                return;
            }
            throw new DocumentBaseHashRequiredException();
        }
        if (!baseContentHash.equalsIgnoreCase(currentHash)) {
            throw new DocumentConflictException(
                    "Document changed since you read it — read it again before writing.", currentHash);
        }
    }

    /**
     * Saves {@code content} over the version {@code seenRow} was read at (its base hash already checked). The
     * values the commit step compares against are copied first: in a caller's transaction the row is the same
     * instance the commit step refreshes. {@code isEdit}: a row that vanished before the commit is a 404, not a 409.
     */
    private DocumentWriteResult saveOver(String projectId, String workItemId, String filename, Document seenRow,
                                         String baseContentHash, String content, String contentType,
                                         boolean isEdit, Runnable withinCommit,
                                         Consumer<Document> underLock, boolean allowMissingBase,
                                         DocumentVersionService.Stamp stamp, boolean objectExists) {
        return saveOver(projectId, workItemId, filename, seenRow, baseContentHash, content, contentType, isEdit,
                withinCommit, underLock, allowMissingBase, stamp, objectExists, false);
    }

    /** {@code pinned}: the caller named the document by id, so a different holder of the name under the lock is told the rename. */
    private DocumentWriteResult saveOver(String projectId, String workItemId, String filename, Document seenRow,
                                         String baseContentHash, String content, String contentType,
                                         boolean isEdit, Runnable withinCommit,
                                         Consumer<Document> underLock, boolean allowMissingBase,
                                         DocumentVersionService.Stamp stamp, boolean objectExists, boolean pinned) {
        Seen seen = Seen.of(seenRow);
        boolean lastWriteWins = allowMissingBase && isBlank(baseContentHash);
        String newHash = DocumentContent.sha256Hex(content);
        if (newHash != null && newHash.equals(seen.hash()) && contentType.equals(seenRow.getContentType())) {
            boolean fillRowCopy = rowCopyEnabled && content != null && seenRow.getContent() == null;
            if (withinCommit != null || fillRowCopy) {
                inTx(() -> {
                    if (withinCommit != null) {
                        withinCommit.run();
                    }
                    if (fillRowCopy) {
                        fillRowCopy(workItemId, filename, seen.hash(), content);
                    }
                    return null;
                });
            }
            return resultOf(seenRow, false);
        }

        Materialised previous = materialisePrevious(projectId, workItemId, seenRow, seen);
        String oldHashNamed = previous.path();
        String newPath = content == null ? null : objectPath(projectId, workItemId, seen.id(), newHash);
        if (newPath != null && !objectExists) {
            uploadToGcs(newPath, content.getBytes(StandardCharsets.UTF_8), contentType);
        }
        // A hash-named earlier version is never deleted by a save (see VersionCleanup); only a legacy mutable path is.
        boolean previousIsLegacy = isLegacyStoragePath(seen.storagePath(), seen.hash());
        String legacyToDelete = previousIsLegacy && !previous.keepLegacyObject() ? seen.storagePath() : null;
        VersionCleanup cleanup = new VersionCleanup(legacyToDelete);
        // In a transaction of our own the lock query reads the row fresh; only a caller's transaction may hold a stale copy.
        boolean inCallersTransaction = TransactionSynchronizationManager.isActualTransactionActive();
        return commit(cleanup, () -> {
            Document locked = documentRepository.findForUpdateByWorkItemIdAndFilename(workItemId, filename)
                    .orElseThrow(() -> lockMissed(workItemId, filename, seen.id(), baseContentHash, isEdit));
            if (inCallersTransaction) {
                refresh(locked);
            }
            if (pinned && !locked.getId().equals(seen.id())) {
                throw documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(seen.id(), workItemId)
                        .filter(d -> !d.getFilename().equals(filename))
                        .<RuntimeException>map(d -> renamedConflict(d))
                        .orElseGet(() -> new DocumentConflictException(NO_LONGER_EXISTS, null));
            }
            if (underLock != null) {
                underLock.accept(locked); // before the hash check: a duplicate of a committed edit replays, not 409s
            }
            String lockedHash = Seen.of(locked).hash();
            requireBase(lockedHash, baseContentHash, allowMissingBase);
            boolean movedOn = !Objects.equals(locked.getStoragePath(), seen.storagePath());
            if (!locked.getId().equals(seen.id()) || (movedOn && !lastWriteWins)) {
                throw new DocumentConflictException(
                        "Document changed since you read it — read it again before writing.", lockedHash);
            }
            if (withinCommit != null) {
                withinCommit.run();
            }
            if (oldHashNamed != null && versionService != null) {
                // Before the row moves on: every version of the replaced content now resolves to its own object.
                versionService.pointAtHashNamed(seen.id(), seen.hash(), oldHashNamed);
            }
            locked.setStoragePath(newPath);
            locked.setContent(rowCopyEnabled ? content : null);
            locked.setSearchText(content); // already in memory: the index row is written with the save, no storage read
            locked.setContentHash(newHash);
            locked.setContentType(contentType);
            documentRepository.save(locked);
            flush();
            // Same transaction as the row switch; identical content (a type-only change) adds no version.
            DocumentVersionService.Summary recorded = null;
            if (stamp != null && !Objects.equals(newHash, lockedHash)) {
                recorded = versionService.record(locked, newHash, sizeOf(content), stamp);
            }
            // After the save: each open comment moves with its text, or is orphaned (CommentAnchorService).
            if (content != null) {
                commentAnchorService.reanchor(
                        new CommentTarget.WorkItemDocument(workItemId, locked.getId()),
                        content, locked.getContentHash(), contentType);
            }
            return resultOf(locked, false).withRecorded(recorded);
        });
    }

    /**
     * No live row has this name when the commit step locks it. A save that held a base hash (or an edit) is told when
     * the document was renamed in between, with its current name, exactly as a write to a past name is; otherwise the
     * document is gone: an edit is a 404 (it never creates one) and a write the usual "no longer exists" conflict.
     */
    private RuntimeException lockMissed(String workItemId, String filename, String documentId,
                                        String baseContentHash, boolean isEdit) {
        if (isEdit || !isBlank(baseContentHash)) {
            Optional<Document> now = documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(documentId, workItemId);
            if (now.isPresent() && !now.get().getFilename().equals(filename)) {
                return renamedConflict(now.get());
            }
        }
        return isEdit ? new EntityNotFoundException("Document not found") : new DocumentConflictException(NO_LONGER_EXISTS, null);
    }

    /** {@code path}: the hash-named object the replaced content was written to, or null. */
    private record Materialised(String path, boolean keepLegacyObject) {
        static final Materialised NONE = new Materialised(null, false);
    }

    /**
     * Before a save replaces content that is not at its hash-named object (text only in the row, or at a legacy
     * mutable path), writes that content to its hash-named object so the version recorded for it stays readable
     * after the row and the legacy object are gone. Runs before the transaction: no storage I/O under the lock.
     *
     * When the old text cannot be read (the legacy object is missing or corrupt, and the row has no text) the save
     * still goes ahead: that text is already unreadable, and overwriting it is how a person or agent repairs the
     * document. The legacy object is then kept for manual recovery, the versions are left as they were, and a
     * WARN names the document and the path.
     */
    private Materialised materialisePrevious(String projectId, String workItemId, Document row, Seen seen) {
        if (versionService == null || seen.hash() == null
                || (seen.storagePath() != null && !isLegacyStoragePath(seen.storagePath(), seen.hash()))) {
            return Materialised.NONE;
        }
        String path = objectPath(projectId, workItemId, seen.id(), seen.hash());
        String text = row.getContent();
        if (text == null || !seen.hash().equals(DocumentContent.sha256Hex(text))) {
            if (seen.storagePath() == null) {
                return Materialised.NONE; // no text and no object: there is nothing to preserve
            }
            try {
                text = contentReader.readObject(seen.id(), seen.storagePath(), seen.hash());
            } catch (DocumentContentMissingException | DocumentContentCorruptException e) {
                LOG.warn("Document {} replaced content at {} could not be read ({}); saving anyway and keeping the object",
                        seen.id(), seen.storagePath(), e.getClass().getSimpleName());
                return new Materialised(null, true);
            }
        }
        uploadToGcs(path, text.getBytes(StandardCharsets.UTF_8), row.getContentType());
        return new Materialised(path, false);
    }

    /**
     * The 409 for a write that carries a base hash to a name no live document has: the document was renamed (its
     * current name is in the body, nothing is created) or deleted. Callers have checked access, so a name is only
     * ever shown to someone who may edit the document.
     */
    private DocumentConflictException noDocumentAtName(String workItemId, String filename) {
        return livePastNameHolder(workItemId, filename)
                .map(renamed -> renamedConflict(renamed))
                .orElseGet(() -> new DocumentConflictException(NO_LONGER_EXISTS, null));
    }

    /**
     * Carries the renamed document's current hash with its name. Clients before CLI 0.79.0 read a 409 without
     * {@code currentContentHash} as "the document no longer exists" and tell the agent to write it again without a
     * hash, which would create a duplicate under the old name; with a hash they say "changed, read it again", and
     * a read follows the past name. Newer clients look at {@code currentFilename} first.
     */
    private static DocumentConflictException renamedConflict(Document renamed) {
        return new DocumentConflictException("This document was renamed to " + renamed.getFilename()
                + ". Save to that name instead; nothing was saved.", Seen.of(renamed).hash(), renamed.getFilename());
    }

    /** The live document of the Work Item that once had {@code filename}, the most recently renamed first. */
    private Optional<Document> livePastNameHolder(String workItemId, String filename) {
        if (pastFilenames == null) {
            return Optional.empty();
        }
        return inReadTx(() -> pastFilenames.findLiveDocumentsByPastName(workItemId, filename,
                org.springframework.data.domain.PageRequest.of(0, 1)).stream().findFirst());
    }

    private DocumentWriteResult create(String projectId, WorkItem workItem, String filename, String content,
                                       String contentType, String baseContentHash,
                                       DocumentVersionService.Stamp stamp) {
        if (baseContentHash != null && !baseContentHash.isBlank()) {
            throw noDocumentAtName(workItem.getId(), filename);
        }
        try {
            return resultOf(insertNew(projectId, workItem, filename, content, contentType, stamp), true);
        } catch (PersistenceException | DataIntegrityViolationException raced) {
            // No row existed to lock, so a concurrent create of this filename won the unique constraint.
            // shortcut: the winner's hash is not read (this transaction is aborted); read it in a new one if callers need it.
            throw new DocumentConflictException(
                    "Another request created this document first. Read it, then send its contentHash as "
                            + "baseContentHash.", null);
        }
    }

    /**
     * Uploads the content to the new document's object, then inserts the row in one short transaction. If the
     * insert fails (a concurrent create of the same filename) the object, which carries this attempt's own
     * document id, is removed.
     */
    private Document insertNew(String projectId, WorkItem workItem, String filename, String content,
                               String contentType, DocumentVersionService.Stamp stamp) {
        String documentId = UUID.randomUUID().toString();
        String hash = DocumentContent.sha256Hex(content);
        String path = content == null ? null : objectPath(projectId, workItem.getId(), documentId, hash);
        if (path != null) {
            uploadToGcs(path, content.getBytes(StandardCharsets.UTF_8), contentType);
        }
        Document document = new Document();
        document.setId(documentId);
        document.setWorkItem(workItem);
        document.setFilename(filename);
        document.setContentHash(hash);
        document.setContentType(contentType);
        document.setStoragePath(path);
        document.setContent(rowCopyEnabled ? content : null);
        document.setSearchText(content);
        return commit(new VersionCleanup(null), () -> {
            Document saved = documentRepository.save(document);
            flush();
            if (stamp != null) {
                versionService.record(saved, hash, sizeOf(content), stamp);
            }
            return saved;
        });
    }

    /**
     * A hash-named object is never deleted by a save, committed or not. Its name is its content, so any number of
     * rows (the document's current row, and any version of it) may point at the same object, and a writer that
     * reverts to earlier content finds it already there and skips the upload. Deleting the "new" object of a
     * save that was refused or rolled back could remove an earlier version's content, and there is no way to order
     * a delete against another writer's commit without holding a lock across storage I/O. The same choice was made
     * for Project Docs and the wiki. Only a legacy mutable path (a pre-hash object that this row alone used) is
     * deleted, after a successful commit, and only when its content was first written to its hash-named object.
     *
     * shortcut: orphans are left behind (an upload that never committed, a refused or rolled-back save, a failed
     * delete after commit) and every replaced version stays until the document is deleted. Nothing sweeps them yet.
     * Upgrade to a Cloud Scheduler sweep when bucket growth or the orphan count for documents becomes a problem, or
     * when a user asks to purge history. That sweep must treat the row's {@code storage_path} and every
     * {@code document_versions.storage_path} as live, and leave a grace window for uploads that have not committed.
     * Never use an age-based or noncurrent-version bucket lifecycle rule for these objects: current objects are
     * never rewritten, so such a rule would delete them. */
    private final class VersionCleanup {
        private final String previousPath;

        VersionCleanup(String previousPath) {
            this.previousPath = previousPath;
        }

        void committed() {
            if (previousPath != null) {
                deleteQuietly(previousPath);
            }
        }
    }

    /**
     * Runs the database step in one short transaction (or inside the caller's, when there is one). Only a real
     * commit settles storage: the replaced legacy object is deleted. A rollback deletes nothing (see VersionCleanup).
     */
    private <T> T commit(VersionCleanup cleanup, Supplier<T> step) {
        if (tx == null) {
            T result = step.get();
            cleanup.committed();
            return result;
        }
        return tx.execute(status -> {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCompletion(int outcome) {
                    if (outcome == STATUS_COMMITTED) {
                        cleanup.committed();
                    }
                }
            });
            return step.get();
        });
    }

    /**
     * An identical save still fills a row copy left null (backfilled, or saved while the copy was off) so a rollback to
     * code that reads only {@code content} finds the text. No upload, no new version; only the column is written.
     */
    private void fillRowCopy(String workItemId, String filename, String hash, String content) {
        documentRepository.findForUpdateByWorkItemIdAndFilename(workItemId, filename)
                .filter(row -> row.getContent() == null && Objects.equals(row.getContentHash(), hash))
                .ifPresent(row -> {
                    row.setContent(content);
                    documentRepository.save(row);
                    flush();
                });
    }

    private <T> T inTx(Supplier<T> step) {
        return tx == null ? step.get() : tx.execute(status -> step.get());
    }

    private <T> T inReadTx(Supplier<T> step) {
        return readTx == null ? step.get() : readTx.execute(status -> step.get());
    }

    private void refresh(Document locked) {
        if (entityManager != null) {
            entityManager.refresh(locked);
        }
    }

    private void flush() {
        if (entityManager != null) {
            entityManager.flush();
        }
    }

    /** The current request's {@code X-Conductor-Client} header, or null outside a request. */
    private static String clientHeader() {
        return org.springframework.web.context.request.RequestContextHolder.getRequestAttributes()
                instanceof org.springframework.web.context.request.ServletRequestAttributes attrs
                ? attrs.getRequest().getHeader("X-Conductor-Client") : null;
    }

    private static Long sizeOf(String content) {
        return content == null ? null : (long) content.getBytes(StandardCharsets.UTF_8).length;
    }

    /** Who is saving and how; null when no history is kept (plain unit tests) or the caller is unknown. */
    private DocumentVersionService.Stamp versionStamp(ProjectActor actor, String sourceOverride) {
        if (versionService == null || actor == null) {
            return null;
        }
        String source = sourceOverride != null ? sourceOverride
                : DocumentVersionService.sourceFor(projectSecurityService.credentialType(), clientHeader());
        // A user key keeps its owner as the author (so a key name can never stand in for a member); a project key has
        // no one behind it, so its name is the only identity.
        String keyName = projectSecurityService.credentialName();
        if (keyName != null) {
            return new DocumentVersionService.Stamp(actor.userId(), keyName, source);
        }
        return new DocumentVersionService.Stamp(actor.userId(), actor.isMachine() ? actor.label() : null, source);
    }

    private static void checkSize(String content) {
        if (content != null && content.getBytes(StandardCharsets.UTF_8).length > MAX_CONTENT_BYTES) {
            throw new FileTooLargeException("File exceeds maximum allowed size of 50 MB");
        }
    }

    private void deleteQuietly(String path) {
        try {
            gcpStorageService.delete(path);
        } catch (RuntimeException e) {
            LOG.warn("Could not delete storage object {}: {}", path, e.toString());
        }
    }

    /**
     * Built after the flush, so {@code updatedAt} is the value the row was saved with (the entity already holds
     * it at stored precision), in the UTC offset a re-read from the database would show.
     */
    private static DocumentWriteResult resultOf(Document document, boolean created) {
        return new DocumentWriteResult(document.getId(), document.getContentHash(),
                asStored(document.getUpdatedAt()), created, document.getContentType(),
                asStored(document.getCreatedAt()));
    }

    private static OffsetDateTime asStored(OffsetDateTime time) {
        return time == null ? null : time.withOffsetSameInstant(ZoneOffset.UTC);
    }

    public DocumentView getDocumentByFilename(String projectId, String workItemId, String filename) {
        findWorkItemInProject(projectId, workItemId);
        // A live document's current name first; only when none has it, a name a live document of this Work Item once had.
        Loaded loaded = load(() -> documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull(workItemId, filename)
                .or(() -> pastFilenames == null ? Optional.empty()
                        : pastFilenames.findLiveDocumentsByPastName(workItemId, filename,
                                org.springframework.data.domain.PageRequest.of(0, 1)).stream().findFirst()), d -> true);
        return toDocumentView(loaded.document(), workItemId, loaded.content());
    }

    private record Loaded(Document document, String content) {}

    /**
     * Reads the row in a short transaction, then downloads its text outside any transaction ({@code wantsText}
     * says whether this read needs it). If the object has gone because a newer version was committed in between,
     * the row is read once more and that version is downloaded; a version that is still missing is an error.
     */
    private Loaded load(Supplier<Optional<Document>> row, Predicate<Document> wantsText) {
        Document document = inReadTx(row).orElseThrow(() -> new EntityNotFoundException("Document not found"));
        if (!wantsText.test(document)) {
            return new Loaded(document, null);
        }
        try {
            return new Loaded(document, contentReader.read(document));
        } catch (DocumentContentMissingException replaced) {
            Document again = inReadTx(row).orElseThrow(() -> new EntityNotFoundException("Document not found"));
            if (Objects.equals(again.getStoragePath(), document.getStoragePath())) {
                throw replaced;
            }
            return new Loaded(again, contentReader.read(again));
        }
    }

    /**
     * Moves a document to the Workspace trash (COND-162), by id or by filename when no document has that id: both
     * arrive on the same URL. Only {@code deleted_at} is stamped, so the row, every version and every stored object stay
     * until a purge removes them (deleting the Work Item does at once). Every read path excludes a trashed row, its
     * filename is free for a new document, and its search row is removed (a restore writes it again).
     */
    @Transactional
    public void deleteDocument(String projectId, String workItemId, String docIdOrFilename) {
        findWorkItemInProject(projectId, workItemId);
        ProjectActor actor = projectSecurityService.requireProjectEditor(projectId);
        Document document = documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(docIdOrFilename, workItemId)
                .or(() -> documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull(workItemId, docIdOrFilename))
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
        // A key's name labels what it deleted, as it labels what it saved (see versionStamp).
        String keyName = projectSecurityService.credentialName();
        // An UPDATE of the trash columns alone: see DocumentRepository#trash for why the entity is not saved.
        if (documentRepository.trash(document.getId(), asStored(OffsetDateTime.now()), actor.user(),
                keyName != null ? keyName : actor.label()) == 0) {
            throw new EntityNotFoundException("Document not found");
        }
        // After the document row is locked and updated: the order a save takes (document row, then index row), so a
        // delete racing an edit cannot deadlock.
        if (searchIndex != null) {
            searchIndex.remove(com.conductor.search.SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, document.getId());
        }
    }

    /**
     * Renames a live document (COND-189). Only {@code filename} changes: the id, every version, the comments and the stored
     * objects stay, and no version is added. The row is locked first, as a save locks it, so a rename and an edit run one
     * after the other. A name a live document of the Work Item holds is a 409; one held only by a trashed document is free.
     * Two renames to one name race on the unique index of live names: the loser's violation is mapped to the same 409.
     * The search row takes the new name through the entity listener when the row is saved.
     */
    public DocumentView renameDocument(String projectId, String workItemId, String docId, String newFilename) {
        findWorkItemInProject(projectId, workItemId);
        projectSecurityService.requireProjectEditor(projectId);
        try {
            Document renamed = inTx(() -> {
                Document live = documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(docId, workItemId)
                        .orElseThrow(() -> new EntityNotFoundException("Document not found"));
                // Before the row lock and the name-taken check: a bad name never goes further.
                DocumentFilenameRules.renameProblem(live.getFilename(), newFilename).ifPresent(problem -> {
                    throw new UnprocessableEntityException(problem);
                });
                Document document = documentRepository.findForUpdateById(docId)
                        .orElseThrow(() -> new EntityNotFoundException("Document not found"));
                // The lock query returns the copy read above, which is stale when it waited for a save or a delete.
                // The save below writes every column, so without this it would put the old text back or undo the delete.
                refresh(document);
                if (document.getDeletedAt() != null) {
                    throw new EntityNotFoundException("Document not found");
                }
                if (document.getFilename().equals(newFilename)) {
                    return document;
                }
                if (documentRepository.existsLiveFilename(workItemId, newFilename, docId)) {
                    throw new ConflictException(NAME_TAKEN);
                }
                if (pastFilenames != null) {
                    pastFilenames.remember(UUID.randomUUID().toString(), docId, workItemId, document.getFilename(),
                            asStored(OffsetDateTime.now()));
                }
                document.setFilename(newFilename);
                return documentRepository.saveAndFlush(document);
            });
            return toDocumentView(renamed, workItemId, null);
        } catch (EntityNotFoundException missing) {
            throw missing; // a PersistenceException too, so it is let through before the race below
        } catch (PersistenceException | DataIntegrityViolationException failed) {
            // Only the live-filename index means the name is taken. A lock timeout, another constraint or a
            // transient database failure is not, and must reach the caller as what it is.
            if (isLiveFilenameViolation(failed)) {
                throw new ConflictException(NAME_TAKEN);
            }
            throw failed;
        }
    }

    private static final int MAX_CAUSE_HOPS = 16;

    private static final String LIVE_FILENAME_INDEX = "idx_documents_live_filename";

    /**
     * True when {@code failure} is Postgres's unique violation (SQLState 23505) of the live-filename index, found by
     * walking the cause chain: Spring wraps Hibernate's ConstraintViolationException, which wraps the driver's.
     */
    static boolean isLiveFilenameViolation(Throwable failure) {
        Throwable cause = failure;
        for (int hops = 0; cause != null && hops < MAX_CAUSE_HOPS; hops++, cause = cause.getCause() == cause ? null : cause.getCause()) {
            if (cause instanceof org.hibernate.exception.ConstraintViolationException hibernate
                    && LIVE_FILENAME_INDEX.equals(hibernate.getConstraintName())) {
                return true;
            }
            if (cause instanceof java.sql.SQLException sql && "23505".equals(sql.getSQLState())
                    && sql.getMessage() != null && sql.getMessage().contains("\"" + LIVE_FILENAME_INDEX + "\"")) {
                return true;
            }
        }
        return false;
    }

    /** A project's trashed documents, newest first, with the Work Item each belongs to. */
    @Transactional(readOnly = true)
    public List<Document> getTrashedDocuments(String projectId) {
        return documentRepository.findTrashedByProjectId(projectId);
    }

    /**
     * Takes a document out of the trash: back in its Work Item under its old filename or, when a live document has taken
     * it, "{name} (restored).{ext}", then "(restored 2)" and so on. Not a save: no version is added and the content is
     * not touched. The search row is written again from the stored text, read before the transaction opens.
     */
    public Document restoreDocument(String projectId, String documentId) {
        Document trashed = inReadTx(() -> documentRepository.findTrashedById(documentId)
                .filter(d -> d.getWorkItem().getProject().getId().equals(projectId))
                .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + documentId)));
        String text = readCurrentOrNull(trashed);
        return inTx(() -> {
            Document document = documentRepository.findForUpdateById(documentId)
                    .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + documentId));
            refresh(document); // as in renameDocument: a caller's transaction may hold an older copy
            if (document.getDeletedAt() == null) {
                throw new EntityNotFoundException("Not in the trash: " + documentId);
            }
            document.setFilename(freeFilename(document.getWorkItem().getId(), document.getFilename(), documentId));
            document.setDeletedAt(null);
            document.setDeletedBy(null);
            document.setDeletedByLabel(null);
            document.setSearchText(text);
            return documentRepository.save(document);
        });
    }

    private String freeFilename(String workItemId, String filename, String documentId) {
        if (!documentRepository.existsLiveFilename(workItemId, filename, documentId)) {
            return filename;
        }
        int dot = filename.lastIndexOf('.');
        String stem = dot > 0 ? filename.substring(0, dot) : filename;
        String extension = dot > 0 ? filename.substring(dot) : "";
        // Leaves room for the suffix inside the 255-character filename column.
        int room = 255 - " (restored 99)".length() - extension.length();
        if (stem.length() > room) {
            stem = stem.substring(0, Math.max(1, room));
        }
        String candidate = stem + " (restored)" + extension;
        for (int n = 2; documentRepository.existsLiveFilename(workItemId, candidate, documentId); n++) {
            candidate = stem + " (restored " + n + ")" + extension;
        }
        return candidate;
    }

    /**
     * The label the object carries in storage, chosen from a server list: a document's own content type is
     * client-supplied, and an {@code image/svg+xml} or similar label would let the bucket serve it as a page.
     */
    static String storedContentType(String contentType) {
        String base = contentType == null ? "" : contentType.split(";", 2)[0].trim().toLowerCase(java.util.Locale.ROOT);
        return STORED_CONTENT_TYPES.contains(base) ? base : "application/octet-stream";
    }

    private void uploadToGcs(String gcsPath, byte[] contentBytes, String contentType) {
        try {
            gcpStorageService.uploadIfAbsent(gcsPath, contentBytes, storedContentType(contentType));
        } catch (Exception e) {
            throw new StorageUploadException("Storage upload failed — try again", e);
        }
    }

    /** Every version of a document lives under this folder; built from server ids only, ending in '/'. */
    private static String documentFolder(String projectId, String workItemId, String documentId) {
        return projectId + "/issues/" + workItemId + "/" + documentId + "/";
    }

    /** True for a storage path that is not the hash-named object of {@code hash}: a mutable pre-COND-135 object. */
    static boolean isLegacyStoragePath(String storagePath, String hash) {
        return storagePath != null && !storagePath.endsWith("/" + hash);
    }

    static String objectPath(String projectId, String workItemId, String documentId, String contentHash) {
        return documentFolder(projectId, workItemId, documentId) + contentHash;
    }

    /**
     * Every document operation resolves its Work Item here, so this is also where the caller must prove
     * access to the project in the path. A non-member gets the same not-found a missing item gets.
     */
    private WorkItem findWorkItemInProject(String projectId, String workItemId) {
        try {
            projectSecurityService.requireProjectAccess(projectId);
        } catch (ForbiddenException e) {
            throw new EntityNotFoundException("Work Item not found");
        }
        return inReadTx(() -> {
            WorkItem workItem = workItemRepository.findById(workItemId)
                    .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
            if (!workItem.getProject().getId().equals(projectId)) {
                throw new EntityNotFoundException("Work Item not found");
            }
            return workItem;
        });
    }

    private DocumentView toDocumentView(Document document, String workItemId, String content) {
        return new DocumentView(
                document.getId(),
                workItemId,
                document.getFilename(),
                document.getContentType(),
                document.getCreatedAt(),
                content,
                document.getStoragePath(),
                null,
                null,
                document.getUpdatedAt(),
                document.getContentHash());
    }

    private DocumentView toEnrichedDocumentView(Document document, String workItemId, String content) {
        int expiryMinutes = signedUrlExpiryMinutes;

        String storageUrl = null;
        OffsetDateTime storageUrlExpiresAt = null;
        // A text document is read inline; only other types get a link, which points at their current object.
        if (document.getStoragePath() != null && !TEXT_CONTENT_TYPES.contains(document.getContentType())) {
            storageUrl = gcpStorageService.generateSignedUrl(document.getStoragePath(), expiryMinutes);
            storageUrlExpiresAt = OffsetDateTime.now().plus(expiryMinutes, ChronoUnit.MINUTES);
        }

        return new DocumentView(
                document.getId(),
                workItemId,
                document.getFilename(),
                document.getContentType(),
                document.getCreatedAt(),
                content,
                document.getStoragePath(),
                storageUrl,
                storageUrlExpiresAt,
                document.getUpdatedAt(),
                document.getContentHash());
    }
}
