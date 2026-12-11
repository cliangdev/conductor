package com.conductor.service;

import com.conductor.creative.AfterCommitStorageCleanup;
import com.conductor.entity.Document;
import com.conductor.entity.WorkItem;
import com.conductor.exception.DocumentBaseHashRequiredException;
import com.conductor.exception.DocumentConflictException;
import com.conductor.exception.FileTooLargeException;
import com.conductor.exception.ForbiddenException;
import com.conductor.exception.StorageUploadException;
import com.conductor.exception.UnprocessableEntityException;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.anchoring.CommentAnchorService;
import com.conductor.service.view.DocumentView;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.PersistenceException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.UnaryOperator;

@Service
public class DocumentService {

    static final int MAX_CONTENT_BYTES = 52_428_800; // 50 MB

    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(DocumentService.class);

    private static final Set<String> TEXT_CONTENT_TYPES = Set.of("text/markdown", "text/plain", "text/html");

    private final DocumentRepository documentRepository;
    private final WorkItemRepository workItemRepository;
    private final StorageService gcpStorageService;
    private final CommentRepository commentRepository;
    private final ProjectSecurityService projectSecurityService;
    private final CommentAnchorService commentAnchorService;
    private final int signedUrlExpiryMinutes;

    /**
     * Re-reads a row after locking it. The locking query returns the instance this transaction already holds
     * without reloading it, so a caller that read the document earlier in the same transaction (accepting a
     * suggestion does) would compare against the text it read before the lock. Null only in plain unit tests.
     */
    @PersistenceContext
    private EntityManager entityManager;

    public DocumentService(DocumentRepository documentRepository,
                           WorkItemRepository workItemRepository,
                           StorageService gcpStorageService,
                           CommentRepository commentRepository,
                           ProjectSecurityService projectSecurityService,
                           CommentAnchorService commentAnchorService,
                           @Value("${gcp.signed-url.expiry-minutes:15}") int signedUrlExpiryMinutes) {
        this.documentRepository = documentRepository;
        this.workItemRepository = workItemRepository;
        this.gcpStorageService = gcpStorageService;
        this.commentRepository = commentRepository;
        this.projectSecurityService = projectSecurityService;
        this.commentAnchorService = commentAnchorService;
        this.signedUrlExpiryMinutes = signedUrlExpiryMinutes;
    }

    @Transactional
    public DocumentView createDocument(String projectId, String workItemId, String filename, String content,
                                       String contentType) {
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        projectSecurityService.requireProjectEditor(projectId);

        if (content != null) {
            byte[] contentBytes = content.getBytes(StandardCharsets.UTF_8);
            if (contentBytes.length > MAX_CONTENT_BYTES) {
                throw new FileTooLargeException("File exceeds maximum allowed size of 50 MB");
            }
        }

        String documentId = UUID.randomUUID().toString();
        String resolvedContentType = contentType != null ? contentType : "text/markdown";
        Document document = newDocument(workItem, documentId, filename, content, resolvedContentType);
        if (content != null && !isStoredInRow(resolvedContentType)) {
            uploadToGcs(document.getStoragePath(), content.getBytes(StandardCharsets.UTF_8), resolvedContentType);
        }
        documentRepository.save(document);
        return toDocumentView(document);
    }

    @Transactional(readOnly = true)
    public List<DocumentView> listDocuments(String projectId, String workItemId) {
        findWorkItemInProject(projectId, workItemId);
        // Summaries only: documents.content can be large and the list never displays it.
        return documentRepository.findSummariesByWorkItemId(workItemId).stream()
                .map(d -> new DocumentView(d.getId(), d.getWorkItemId(), d.getFilename(), d.getContentType(),
                        d.getCreatedAt(), null, d.getStoragePath(), null, null, d.getUpdatedAt(),
                        d.getContentHash()))
                .toList();
    }

    @Transactional(readOnly = true)
    public DocumentView getDocument(String projectId, String workItemId, String docId) {
        findWorkItemInProject(projectId, workItemId);
        Document document = documentRepository.findByIdAndWorkItemId(docId, workItemId)
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
        return toEnrichedDocumentView(document);
    }

    @Transactional
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType) {
        return upsertDocumentByFilename(projectId, workItemId, filename, content, requestContentType, null);
    }

    /**
     * Upsert by filename, in one short transaction: lock the row, check the base hash, write the row, flush, and
     * answer from the entity. A text document lives only in its database row; nothing slow runs while the lock is
     * held. Creating needs no hash. Overwriting needs the current one: none is a 428, a different one a 409
     * carrying the current hash, even if the new content equals the current content. A hash for a document that
     * does not exist is a 409 too: the caller believes it is overwriting something that is gone.
     */
    @Transactional
    public DocumentWriteResult upsertDocumentByFilename(String projectId, String workItemId, String filename,
                                                        String content, String requestContentType,
                                                        String baseContentHash) {
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        projectSecurityService.requireProjectEditor(projectId);
        String contentType = requestContentType != null ? requestContentType : "text/markdown";

        if (content != null) {
            byte[] contentBytes = content.getBytes(StandardCharsets.UTF_8);
            if (contentBytes.length > MAX_CONTENT_BYTES) {
                throw new FileTooLargeException("File exceeds maximum allowed size of 50 MB");
            }
        }

        // Locked, so a concurrent write to the same document waits and the hash below is the current one.
        return documentRepository.findForUpdateByWorkItemIdAndFilename(workItemId, filename)
                .map(existing -> overwrite(projectId, workItemId, existing, content, contentType, baseContentHash))
                .orElseGet(() -> create(projectId, workItem, filename, content, contentType, baseContentHash));
    }

    private DocumentWriteResult overwrite(String projectId, String workItemId, Document existing, String content,
                                          String contentType, String baseContentHash) {
        String currentHash = requireCurrentHash(existing, baseContentHash);
        return save(projectId, workItemId, existing, currentHash, content, contentType);
    }

    /**
     * Applies an edit to the document's text and saves it, in one transaction, through the same checks and save as
     * an overwrite. The row is locked and re-read first, the base hash is checked against that locked row, and
     * {@code edit} is called with the text of that same row: the edit is computed from content whose hash is
     * {@code baseContentHash}, and a concurrent writer waits for this commit, so no save can slip in between the
     * read and the write. A missing document is a 404; an edit never creates one. Whatever {@code edit} throws
     * rolls the transaction back, so a refused edit saves nothing.
     *
     * <p>{@code checkRequest} validates the request itself (limits, shape of the edits). It runs after the access
     * checks, so a caller who may not edit never learns anything from it, and before the row lock, so an
     * over-limit request never holds the lock.
     */
    @Transactional
    public DocumentWriteResult editDocumentByFilename(String projectId, String workItemId, String filename,
                                                      String baseContentHash, Runnable checkRequest,
                                                      UnaryOperator<String> edit) {
        findWorkItemInProject(projectId, workItemId);
        projectSecurityService.requireProjectEditor(projectId);
        checkRequest.run();
        Document existing = documentRepository.findForUpdateByWorkItemIdAndFilename(workItemId, filename)
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
        String currentHash = requireCurrentHash(existing, baseContentHash);
        if (existing.getContent() == null) {
            throw new UnprocessableEntityException("This document has no text to edit.");
        }
        // Must run on the row read under the lock, after the hash check above: never on content read earlier.
        // A stale base is refused, not rebased, so this is the only text an edit is ever applied to.
        String edited = edit.apply(existing.getContent());
        if (edited.getBytes(StandardCharsets.UTF_8).length > MAX_CONTENT_BYTES) {
            throw new FileTooLargeException("File exceeds maximum allowed size of 50 MB");
        }
        String contentType = existing.getContentType() != null ? existing.getContentType() : "text/markdown";
        return save(projectId, workItemId, existing, currentHash, edited, contentType);
    }

    /** Re-reads the locked row and returns its current hash; a missing base hash is a 428, a different one a 409. */
    private String requireCurrentHash(Document existing, String baseContentHash) {
        if (entityManager != null) {
            entityManager.refresh(existing);
        }
        String currentHash = existing.getContentHash() != null
                ? existing.getContentHash()
                : DocumentContent.sha256Hex(existing.getContent());
        if (baseContentHash == null || baseContentHash.isBlank()) {
            throw new DocumentBaseHashRequiredException();
        }
        if (!baseContentHash.equalsIgnoreCase(currentHash)) {
            throw new DocumentConflictException(
                    "Document changed since you read it — read it again before writing.", currentHash);
        }
        return currentHash;
    }

    private DocumentWriteResult save(String projectId, String workItemId, Document existing, String currentHash,
                                     String content, String contentType) {
        String newHash = DocumentContent.sha256Hex(content);
        if (newHash != null && newHash.equals(currentHash) && contentType.equals(existing.getContentType())) {
            return resultOf(existing, false);
        }

        if (isStoredInRow(contentType)) {
            dropLegacyStorageObject(existing);
        } else if (content != null) {
            String path = existing.getStoragePath() != null
                    ? existing.getStoragePath()
                    : buildGcsPath(projectId, workItemId, existing.getId(), existing.getFilename());
            uploadToGcs(path, content.getBytes(StandardCharsets.UTF_8), contentType);
            existing.setStoragePath(path);
        }
        existing.setContent(content);
        existing.setContentHash(newHash);
        existing.setContentType(contentType);
        documentRepository.save(existing);
        flush();
        // After the save: each open comment moves with its text, or is orphaned (CommentAnchorService).
        if (content != null) {
            commentAnchorService.reanchor(
                    new CommentTarget.WorkItemDocument(workItemId, existing.getId()),
                    content, existing.getContentHash(), contentType);
        }
        return resultOf(existing, false);
    }

    private DocumentWriteResult create(String projectId, WorkItem workItem, String filename, String content,
                                       String contentType, String baseContentHash) {
        if (baseContentHash != null && !baseContentHash.isBlank()) {
            throw new DocumentConflictException(
                    "This document no longer exists. Create it without baseContentHash, or read the Work Item's "
                            + "documents first.", null);
        }
        String documentId = UUID.randomUUID().toString();
        Document document = newDocument(workItem, documentId, filename, content, contentType);
        if (!isStoredInRow(contentType) && content != null) {
            uploadToGcs(document.getStoragePath(), content.getBytes(StandardCharsets.UTF_8), contentType);
        }
        documentRepository.save(document);
        try {
            flush();
        } catch (PersistenceException | DataIntegrityViolationException raced) {
            // No row existed to lock, so a concurrent create of this filename won the unique constraint.
            // shortcut: the winner's hash is not read (this transaction is aborted); read it in a new one if callers need it.
            throw new DocumentConflictException(
                    "Another request created this document first. Read it, then send its contentHash as "
                            + "baseContentHash.", null);
        }
        return resultOf(document, true);
    }

    private Document newDocument(WorkItem workItem, String documentId, String filename, String content,
                                 String contentType) {
        Document document = new Document();
        document.setId(documentId);
        document.setWorkItem(workItem);
        document.setFilename(filename);
        document.setContent(content);
        document.setContentHash(DocumentContent.sha256Hex(content));
        document.setContentType(contentType);
        if (!isStoredInRow(contentType)) {
            document.setStoragePath(buildGcsPath(workItem.getProject().getId(), workItem.getId(), documentId,
                    filename));
        }
        return document;
    }

    /**
     * Text is stored in the row alone. Other types still upload (and are also written to the row): the web app
     * opens a document that is neither markdown nor HTML through its storage URL, so dropping their storage needs
     * a viewer change first.
     */
    private static boolean isStoredInRow(String contentType) {
        return TEXT_CONTENT_TYPES.contains(contentType);
    }

    /** Clears a pre-change text document's storage reference; the stale object goes after commit, best-effort. */
    private void dropLegacyStorageObject(Document document) {
        String legacyPath = document.getStoragePath();
        if (legacyPath == null) {
            return;
        }
        document.setStoragePath(null);
        AfterCommitStorageCleanup.deleteAfterCommit(
                gcpStorageService, List.of(legacyPath), LOG);
    }

    private void flush() {
        if (entityManager != null) {
            entityManager.flush();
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

    @Transactional(readOnly = true)
    public DocumentView getDocumentByFilename(String projectId, String workItemId, String filename) {
        findWorkItemInProject(projectId, workItemId);
        Document document = documentRepository.findByWorkItemIdAndFilename(workItemId, filename)
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
        return toDocumentView(document);
    }

    /** Deletes by id, or by filename when no document has that id: both arrive on the same URL. */
    @Transactional
    public void deleteDocument(String projectId, String workItemId, String docIdOrFilename) {
        findWorkItemInProject(projectId, workItemId);
        projectSecurityService.requireProjectEditor(projectId);
        Document document = documentRepository.findByIdAndWorkItemId(docIdOrFilename, workItemId)
                .or(() -> documentRepository.findByWorkItemIdAndFilename(workItemId, docIdOrFilename))
                .orElseThrow(() -> new EntityNotFoundException("Document not found"));
        String storagePath = document.getStoragePath();
        documentRepository.delete(document);
        if (storagePath != null) {
            gcpStorageService.delete(storagePath);
        }
    }

    private void uploadToGcs(String gcsPath, byte[] contentBytes, String contentType) {
        try {
            gcpStorageService.upload(gcsPath, contentBytes, contentType);
        } catch (Exception e) {
            throw new StorageUploadException("Storage upload failed — try again", e);
        }
    }

    private String buildGcsPath(String projectId, String workItemId, String documentId, String filename) {
        return projectId + "/issues/" + workItemId + "/" + documentId + "/" + filename;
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
        WorkItem workItem = workItemRepository.findById(workItemId)
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
        if (!workItem.getProject().getId().equals(projectId)) {
            throw new EntityNotFoundException("Work Item not found");
        }
        return workItem;
    }

    private DocumentView toDocumentView(Document document) {
        return new DocumentView(
                document.getId(),
                document.getWorkItem().getId(),
                document.getFilename(),
                document.getContentType(),
                document.getCreatedAt(),
                document.getContent(),
                document.getStoragePath(),
                null,
                null,
                document.getUpdatedAt(),
                document.getContentHash());
    }

    private DocumentView toEnrichedDocumentView(Document document) {
        int expiryMinutes = signedUrlExpiryMinutes;

        String storageUrl = null;
        OffsetDateTime storageUrlExpiresAt = null;
        // A text document is read from its row; a legacy storage object (never re-saved) is stale and unread.
        if (document.getStoragePath() != null && !TEXT_CONTENT_TYPES.contains(document.getContentType())) {
            storageUrl = gcpStorageService.generateSignedUrl(document.getStoragePath(), expiryMinutes);
            storageUrlExpiresAt = OffsetDateTime.now().plus(expiryMinutes, ChronoUnit.MINUTES);
        }

        String inlineContent = TEXT_CONTENT_TYPES.contains(document.getContentType())
                ? document.getContent()
                : null;

        return new DocumentView(
                document.getId(),
                document.getWorkItem().getId(),
                document.getFilename(),
                document.getContentType(),
                document.getCreatedAt(),
                inlineContent,
                document.getStoragePath(),
                storageUrl,
                storageUrlExpiresAt,
                document.getUpdatedAt(),
                document.getContentHash());
    }
}
