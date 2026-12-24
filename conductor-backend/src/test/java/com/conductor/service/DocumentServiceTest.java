package com.conductor.service;

import com.conductor.entity.Document;
import com.conductor.entity.WorkItem;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.exception.FileTooLargeException;
import com.conductor.exception.StorageUploadException;
import com.conductor.entity.Comment;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.view.DocumentView;
import jakarta.persistence.EntityNotFoundException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DocumentServiceTest {

    @Mock
    private DocumentRepository documentRepository;

    @Mock
    private WorkItemRepository workItemRepository;

    @Mock
    private StorageService gcpStorageService;

    @Mock
    private CommentRepository commentRepository;

    @Mock
    private ProjectSecurityService projectSecurityService;

    private DocumentService documentService;

    private WorkItem testIssue;
    private Document testDocument;

    @BeforeEach
    void setUp() {
        documentService = new DocumentService(documentRepository, workItemRepository, gcpStorageService, commentRepository, projectSecurityService,
                new com.conductor.service.anchoring.CommentAnchorService(commentRepository), 15);

        org.mockito.Mockito.lenient().when(commentRepository.findAllByDocumentIdAndResolvedAtIsNull(anyString())).thenReturn(List.of());

        User user = new User();
        user.setId("user-1");

        Project project = new Project();
        project.setId("proj-1");
        project.setCreatedAt(OffsetDateTime.now());
        project.setUpdatedAt(OffsetDateTime.now());

        testIssue = new WorkItem();
        testIssue.setId("issue-1");
        testIssue.setProject(project);
        testIssue.setType("PRD");
        testIssue.setTitle("Test Issue");
        testIssue.setCurrentStatus("DRAFT");
        testIssue.setCreatedBy(user);
        testIssue.setCreatedAt(OffsetDateTime.now());
        testIssue.setUpdatedAt(OffsetDateTime.now());

        testDocument = new Document();
        testDocument.setId("doc-1");
        testDocument.setWorkItem(testIssue);
        testDocument.setFilename("spec.md");
        testDocument.setContentType("text/markdown");
        testDocument.setContent("# Original Content");
        testDocument.setStoragePath("proj-1/issues/issue-1/doc-1/spec.md");
        testDocument.setCreatedAt(OffsetDateTime.now());
        testDocument.setUpdatedAt(OffsetDateTime.now());
    }

    // --- create tests ---

    @Test
    void createDocumentSavesWithCorrectFields() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> {
            Document d = invocation.getArgument(0);
            if (d.getCreatedAt() == null) d.setCreatedAt(OffsetDateTime.now());
            if (d.getUpdatedAt() == null) d.setUpdatedAt(OffsetDateTime.now());
            return d;
        });

        DocumentView response = documentService.createDocument("proj-1", "issue-1", "spec.md", "# Content", null);

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        Document saved = captor.getValue();

        assertThat(saved.getFilename()).isEqualTo("spec.md");
        assertThat(saved.getContent()).as("row copy is on by default").isEqualTo("# Content");
        assertThat(saved.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# Content"));
        verify(gcpStorageService).uploadIfAbsent(eq(saved.getStoragePath()), eq("# Content".getBytes(java.nio.charset.StandardCharsets.UTF_8)), anyString());
        assertThat(response.filename()).isEqualTo("spec.md");
        assertThat(response.content()).isEqualTo("# Content");
    }

    @Test
    void createDocumentForABinaryTypeSetsStoragePath() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> {
            Document d = invocation.getArgument(0);
            if (d.getCreatedAt() == null) d.setCreatedAt(OffsetDateTime.now());
            if (d.getUpdatedAt() == null) d.setUpdatedAt(OffsetDateTime.now());
            return d;
        });

        DocumentView response = documentService.createDocument("proj-1", "issue-1", "spec.json", "{}", "application/json");

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        Document saved = captor.getValue();

        assertThat(saved.getStoragePath()).isNotNull();
        assertThat(saved.getStoragePath()).startsWith("proj-1/issues/issue-1/");
        assertThat(saved.getStoragePath()).endsWith("/" + DocumentContent.sha256Hex("{}"));
        assertThat(response.storagePath()).isEqualTo(saved.getStoragePath());
    }

    @Test
    void anObjectIsLabelledFromAServerListNotByTheClientsContentType() {
        assertThat(DocumentService.storedContentType("text/markdown")).isEqualTo("text/markdown");
        assertThat(DocumentService.storedContentType("Text/HTML; charset=utf-8")).isEqualTo("text/html");
        assertThat(DocumentService.storedContentType("application/json")).isEqualTo("application/json");
        assertThat(DocumentService.storedContentType("image/svg+xml")).isEqualTo("application/octet-stream");
        assertThat(DocumentService.storedContentType("application/xhtml+xml")).isEqualTo("application/octet-stream");
        assertThat(DocumentService.storedContentType(null)).isEqualTo("application/octet-stream");
    }

    @Test
    void anSvgDocumentIsUploadedAsOctetStream() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(i -> i.getArgument(0));

        DocumentView view = documentService.createDocument("proj-1", "issue-1", "x.svg", "<svg onload=alert(1)/>",
                "image/svg+xml");

        verify(gcpStorageService).uploadIfAbsent(anyString(), any(byte[].class), eq("application/octet-stream"));
        assertThat(view.contentType()).as("the row keeps what the client said").isEqualTo("image/svg+xml");
    }

    @Test
    void createDocumentForABinaryTypeUploadsToGcsBeforeSavingToDb() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> {
            Document d = invocation.getArgument(0);
            if (d.getCreatedAt() == null) d.setCreatedAt(OffsetDateTime.now());
            if (d.getUpdatedAt() == null) d.setUpdatedAt(OffsetDateTime.now());
            return d;
        });

        documentService.createDocument("proj-1", "issue-1", "spec.json", "{}", "application/json");

        verify(gcpStorageService).uploadIfAbsent(anyString(), any(byte[].class), anyString());
        verify(documentRepository).save(any(Document.class));
    }

    @Test
    void createDocumentForABinaryTypeWhenGcsUploadThrowsDocumentNotSaved() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        doThrow(new RuntimeException("GCS unavailable"))
                .when(gcpStorageService).uploadIfAbsent(anyString(), any(byte[].class), anyString());

        assertThatThrownBy(() -> documentService.createDocument("proj-1", "issue-1", "spec.json", "{}", "application/json"))
                .isInstanceOf(StorageUploadException.class)
                .hasMessage("Storage upload failed — try again");

        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void createDocumentContentOver50MbThrowsFileTooLargeBeforeUpload() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        String oversizedContent = "x".repeat(DocumentService.MAX_CONTENT_BYTES + 1);

        assertThatThrownBy(() -> documentService.createDocument("proj-1", "issue-1", "big.md", oversizedContent, null))
                .isInstanceOf(FileTooLargeException.class);

        verify(gcpStorageService, never()).upload(anyString(), any(byte[].class), anyString());
        verify(documentRepository, never()).save(any(Document.class));
    }

    // --- stale comment tests (exercised through upsert-by-filename, the only content-mutating path) ---

    @Test
    void upsertByFilenameMarksCommentsStaleOnUpdate() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        Comment staleComment = new Comment();
        staleComment.setLineNumber(5);
        staleComment.setLineStale(false);

        when(commentRepository.findAllByDocumentIdAndResolvedAtIsNull("doc-1")).thenReturn(List.of(staleComment));

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "one line only", null, currentHash());

        assertThat(staleComment.isLineStale()).isTrue();
        verify(commentRepository).saveAll(any());
    }

    private void stubEditor() {
        when(projectSecurityService.requireProjectEditor("proj-1")).thenReturn(ProjectActor.agent("docs-bot"));
        org.mockito.Mockito.lenient().when(documentRepository.trash(anyString(), any(), any(), any())).thenReturn(1);
    }

    @Test
    void deleteDocumentMovesItToTheTrashAndDeletesNothing() {
        stubEditor();
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        documentService.deleteDocument("proj-1", "issue-1", "doc-1");

        verify(documentRepository).trash(eq("doc-1"), any(), isNull(), eq("docs-bot"));
        verify(documentRepository, never()).delete(any(Document.class));
    }

    @Test
    void deleteDocumentKeepsEveryObjectUnderTheDocumentsFolder() {
        stubEditor();
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        documentService.deleteDocument("proj-1", "issue-1", "doc-1");

        verify(gcpStorageService, never()).deleteByPrefix(anyString());
        verify(gcpStorageService, never()).delete(anyString());
    }

    @Test
    void deletingATextDocumentSavedBeforeStorageWasDroppedKeepsItsLegacyObjectToo() {
        // TP-102 (COND-162: trashing deletes no object; deleting the Work Item does).
        testDocument.setContentType("text/markdown");
        stubEditor();
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        documentService.deleteDocument("proj-1", "issue-1", "doc-1");

        verify(documentRepository).trash(eq("doc-1"), any(), any(), any());
        verify(gcpStorageService, never()).deleteByPrefix(anyString());
    }

    @Test
    void deleteDocumentSkipsGcsDeleteWhenStoragePathIsNull() {
        testDocument.setStoragePath(null);
        stubEditor();
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        documentService.deleteDocument("proj-1", "issue-1", "doc-1");

        verify(gcpStorageService, never()).delete(anyString());
    }

    @Test
    void deleteDocumentThrows404WhenNotFound() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("nonexistent", "issue-1")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> documentService.deleteDocument("proj-1", "issue-1", "nonexistent"))
                .isInstanceOf(EntityNotFoundException.class)
                .hasMessage("Document not found");
    }

    @Test
    void getDocumentThrows404WhenNotFound() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("nonexistent", "issue-1")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> documentService.getDocument("proj-1", "issue-1", "nonexistent"))
                .isInstanceOf(EntityNotFoundException.class)
                .hasMessage("Document not found");
    }

    @Test
    void listDocumentsReturnsAllForIssue() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        DocumentRepository.Summary summary = org.mockito.Mockito.mock(DocumentRepository.Summary.class);
        when(summary.getId()).thenReturn("doc-1");
        when(documentRepository.findSummariesByWorkItemId("issue-1")).thenReturn(List.of(summary));

        List<DocumentView> results = documentService.listDocuments("proj-1", "issue-1");

        assertThat(results).hasSize(1);
        assertThat(results.get(0).id()).isEqualTo("doc-1");
        assertThat(results.get(0).content()).isNull();
    }

    @Test
    void getDocumentReturnsStorageUrlAndExpiresAtWhenStoragePathSet() {
        testDocument.setContentType("application/pdf");
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));
        when(gcpStorageService.generateSignedUrl(eq("proj-1/issues/issue-1/doc-1/spec.md"), eq(15)))
                .thenReturn("https://storage.googleapis.com/signed-url");

        OffsetDateTime before = OffsetDateTime.now();
        DocumentView response = documentService.getDocument("proj-1", "issue-1", "doc-1");
        OffsetDateTime after = OffsetDateTime.now();

        assertThat(response.storageUrl()).isEqualTo("https://storage.googleapis.com/signed-url");
        assertThat(response.storageUrlExpiresAt()).isNotNull();
        assertThat(response.storageUrlExpiresAt())
                .isAfterOrEqualTo(before.plus(15, ChronoUnit.MINUTES))
                .isBeforeOrEqualTo(after.plus(15, ChronoUnit.MINUTES));
    }

    @Test
    void getDocumentContentPopulatedForTextMarkdownNullForImagePng() {
        when(gcpStorageService.generateSignedUrl(anyString(), anyInt())).thenReturn("https://signed-url");

        // text/markdown — content should be populated
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        DocumentView textResponse = documentService.getDocument("proj-1", "issue-1", "doc-1");
        assertThat(textResponse.content()).isEqualTo("# Original Content");

        // image/png — content should be null
        Document imageDocument = new Document();
        imageDocument.setId("doc-2");
        imageDocument.setWorkItem(testIssue);
        imageDocument.setFilename("photo.png");
        imageDocument.setContentType("image/png");
        imageDocument.setContent("binary-data");
        imageDocument.setStoragePath("proj-1/issues/issue-1/doc-2/photo.png");
        imageDocument.setCreatedAt(OffsetDateTime.now());
        imageDocument.setUpdatedAt(OffsetDateTime.now());

        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-2", "issue-1")).thenReturn(Optional.of(imageDocument));

        DocumentView imageResponse = documentService.getDocument("proj-1", "issue-1", "doc-2");
        assertThat(imageResponse.content()).isNull();
    }

    // --- upsert by filename tests ---

    @Test
    void upsertByFilenameCreatesNewDocumentWhenNotFound() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "new.md")).thenReturn(Optional.empty());
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "new.md")).thenReturn(Optional.empty());
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> {
            Document d = invocation.getArgument(0);
            if (d.getCreatedAt() == null) d.setCreatedAt(OffsetDateTime.now());
            if (d.getUpdatedAt() == null) d.setUpdatedAt(OffsetDateTime.now());
            return d;
        });

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "new.md", "# New Content", null);

        assertThat(result.created()).isTrue();
        verify(documentRepository).save(any(Document.class));
    }

    @Test
    void upsertByFilenameUpdatesExistingDocumentWhenFound() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# Updated Content", null, currentHash());

        assertThat(result.created()).isFalse();
        assertThat(testDocument.getContent()).as("row copy is on by default").isEqualTo("# Updated Content");
        assertThat(testDocument.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# Updated Content"));
        verify(gcpStorageService).uploadIfAbsent(eq(testDocument.getStoragePath()),
                eq("# Updated Content".getBytes(java.nio.charset.StandardCharsets.UTF_8)), anyString());
        verify(documentRepository).save(testDocument);
    }

    @Test
    void upsertByFilenameWithMatchingBaseContentHashWrites() {
        testDocument.setContentHash(DocumentContent.sha256Hex("# Original Content"));
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# Edited", null,
                DocumentContent.sha256Hex("# Original Content"));

        assertThat(result.created()).isFalse();
        assertThat(testDocument.getContent()).as("row copy is on by default").isEqualTo("# Edited");
        assertThat(testDocument.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# Edited"));
    }

    @Test
    void upsertByFilenameWithStaleBaseContentHashIsRefusedAndWritesNothing() {
        testDocument.setContentHash(DocumentContent.sha256Hex("# Original Content"));
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> documentService.upsertDocumentByFilename(
                        "proj-1", "issue-1", "spec.md", "# Edited", null, DocumentContent.sha256Hex("something older")))
                .isInstanceOf(com.conductor.exception.ConflictException.class)
                .hasMessageContaining("read it again");

        assertThat(testDocument.getContent()).isEqualTo("# Original Content");
        verify(documentRepository, org.mockito.Mockito.never()).save(any(Document.class));
    }

    /** Changed under COND-115 (was "...StillCreatesWhenTheDocumentIsNew"): a hash for a missing document is a 409. */
    @Test
    void upsertByFilenameWithBaseContentHashForAMissingDocumentIsAConflictNotACreate() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "new.md")).thenReturn(Optional.empty());
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "new.md")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "new.md", "# New", null, "abc"))
                .isInstanceOfSatisfying(com.conductor.exception.DocumentConflictException.class,
                        e -> assertThat(e.currentContentHash()).isNull());
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void upsertByFilenameForABinaryTypeUploadsToGcsOnCreate() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "new.json")).thenReturn(Optional.empty());
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "new.json")).thenReturn(Optional.empty());
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> {
            Document d = invocation.getArgument(0);
            if (d.getCreatedAt() == null) d.setCreatedAt(OffsetDateTime.now());
            if (d.getUpdatedAt() == null) d.setUpdatedAt(OffsetDateTime.now());
            return d;
        });

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "new.json", "{}", "application/json");

        verify(gcpStorageService).uploadIfAbsent(anyString(), any(byte[].class), eq("application/json"));
    }

    // --- COND-114: saves skip storage, skip identical content, answer from their own transaction ---

    @Test
    void aTextSaveOfANewDocumentUploadsOneHashNamedObjectAndPointsTheRowAtIt() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "new.md")).thenReturn(Optional.empty());
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "new.md")).thenReturn(Optional.empty());
        when(documentRepository.save(any(Document.class))).thenAnswer(i -> i.getArgument(0));

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "new.md", "hello", null);

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        assertThat(captor.getValue().getStoragePath()).isEqualTo(
                "proj-1/issues/issue-1/" + result.id() + "/" + HELLO_SHA256);
        verify(gcpStorageService).uploadIfAbsent(eq(captor.getValue().getStoragePath()), any(byte[].class), anyString());
        assertThat(result.created()).isTrue();
        assertThat(result.id()).isEqualTo(captor.getValue().getId());
        assertThat(result.contentHash()).isEqualTo(HELLO_SHA256);
    }

    @Test
    void aTextOverwriteOfALegacyDocumentMovesItToAHashNamedObjectAndDeletesTheOldObject() {
        String legacy = testDocument.getStoragePath();
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "hello", null, currentHash());

        assertThat(testDocument.getStoragePath()).isEqualTo("proj-1/issues/issue-1/doc-1/" + HELLO_SHA256);
        assertThat(testDocument.getContent()).isEqualTo("hello");
        verify(gcpStorageService).uploadIfAbsent(eq(testDocument.getStoragePath()), any(byte[].class), anyString());
        verify(gcpStorageService).delete(legacy);
    }

    @Test
    void aSavedTextDocumentIsReturnedWithNoStorageUrlEvenWhenALegacyObjectRemains() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        DocumentView view = documentService.getDocument("proj-1", "issue-1", "doc-1");

        assertThat(view.storageUrl()).isNull();
        assertThat(view.content()).isEqualTo("# Original Content");
        verify(gcpStorageService, never()).generateSignedUrl(anyString(), anyInt());
    }

    @Test
    void identicalContentWithTheCurrentBaseIsANoOpReturningTheCurrentHash() {
        OffsetDateTime stamp = OffsetDateTime.now().minusDays(1).truncatedTo(ChronoUnit.MICROS);
        testDocument.setUpdatedAt(stamp);
        testDocument.setContentHash(DocumentContent.sha256Hex("# Original Content"));
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Original Content", "text/markdown", DocumentContent.sha256Hex("# Original Content"));

        assertThat(result.contentHash()).isEqualTo(DocumentContent.sha256Hex("# Original Content"));
        assertThat(result.updatedAt()).isEqualTo(stamp);
        assertThat(result.created()).isFalse();
        verify(documentRepository, never()).save(any(Document.class));
        verifyNoInteractions(commentRepository, gcpStorageService);
        assertThat(testDocument.getStoragePath()).as("a no-op leaves the row as it was").isNotNull();
    }

    @Test
    void identicalContentWithAStaleBaseIsStillRefused() {
        testDocument.setContentHash(DocumentContent.sha256Hex("# Original Content"));
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Original Content", "text/markdown", DocumentContent.sha256Hex("older")))
                .isInstanceOf(com.conductor.exception.ConflictException.class);
        verify(documentRepository, never()).save(any(Document.class));
    }

    /** Decision (COND-115): no hash on an existing document is refused even when the content is identical. */
    @Test
    void identicalContentWithoutABaseIsRefusedWith428() {
        testDocument.setContentHash(DocumentContent.sha256Hex("# Original Content"));
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Original Content", "text/markdown"))
                .isInstanceOf(com.conductor.exception.DocumentBaseHashRequiredException.class);
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void anOverwriteWithoutABaseHashIs428AndWritesNothing() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Changed", "text/markdown"))
                .isInstanceOf(com.conductor.exception.DocumentBaseHashRequiredException.class);
        assertThat(testDocument.getContent()).isEqualTo("# Original Content");
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void aStaleBaseHashCarriesTheCurrentHash() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Changed", "text/markdown", DocumentContent.sha256Hex("older")))
                .isInstanceOfSatisfying(com.conductor.exception.DocumentConflictException.class,
                        e -> assertThat(e.currentContentHash()).isEqualTo(currentHash()));
    }

    @Test
    void identicalContentUnderANewContentTypeIsStillSaved() {
        testDocument.setContentHash(DocumentContent.sha256Hex("# Original Content"));
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# Original Content", "text/plain", currentHash());

        assertThat(testDocument.getContentType()).isEqualTo("text/plain");
        verify(documentRepository).save(testDocument);
    }

    // --- content hash and anchored comments ---

    private static final String HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    @Test
    void createDocumentComputesContentHash() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        documentService.createDocument("proj-1", "issue-1", "spec.md", "hello", null);

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        assertThat(captor.getValue().getContentHash()).isEqualTo(HELLO_SHA256);
    }

    @Test
    void createDocumentWithoutContentLeavesContentHashNull() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        documentService.createDocument("proj-1", "issue-1", "photo.png", null, "image/png");

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        assertThat(captor.getValue().getContentHash()).isNull();
    }

    @Test
    void upsertByFilenameComputesContentHashOnCreate() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "new.md")).thenReturn(Optional.empty());
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "new.md")).thenReturn(Optional.empty());
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "new.md", "hello", null);

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        assertThat(captor.getValue().getContentHash()).isEqualTo(HELLO_SHA256);
    }

    @Test
    void upsertByFilenameRecomputesContentHashOnUpdate() {
        testDocument.setContentHash("stale");
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "hello", null, currentHash());

        assertThat(testDocument.getContentHash()).isEqualTo(HELLO_SHA256);
    }

    @Test
    void upsertByFilenameForHtmlStoresOnlyTheRow() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "prd.html")).thenReturn(Optional.empty());
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "prd.html")).thenReturn(Optional.empty());
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "prd.html", "<p>hi</p>", "text/html");

        verify(gcpStorageService, never()).upload(anyString(), any(byte[].class), anyString());
    }

    @Test
    void upsertByFilenameJudgesAnchoredCommentsByTheirQuoteNotALine() {
        // An HTML page can be far shorter than the old line numbers; anchored comments have no line at all.
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);

        Comment anchored = new Comment();
        anchored.setLineNumber(0);
        anchored.setAnchorExact("20 of 26");
        Comment line = new Comment();
        line.setLineNumber(5);

        when(commentRepository.findAllByDocumentIdAndResolvedAtIsNull("doc-1")).thenReturn(List.of(anchored, line));

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "one line only", null, currentHash());

        // The anchored comment is judged by its quote (gone, so orphaned), never by a line number.
        assertThat(anchored.isLineStale()).isFalse();
        assertThat(anchored.getAnchorStatus()).isEqualTo("ORPHANED");
        assertThat(line.isLineStale()).isTrue();
    }

    @Test
    void upsertSwitchingMarkdownToHtmlLeavesExistingLineCommentsAlone() {
        // markdown -> HTML: the comment keeps its lineNumber and gains no anchor; its line text ("# Original
        // Content") is not in the new content, so it is flagged stale. (The HTML viewer lists it as unplaced.)
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        // The save reads the row without a lock, then locks it for the short commit step: both see the same row.
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));
        when(documentRepository.save(any(Document.class))).thenReturn(testDocument);
        Comment line = new Comment();
        line.setLineNumber(1);
        line.setQuotedText("# Original Content");
        when(commentRepository.findAllByDocumentIdAndResolvedAtIsNull("doc-1")).thenReturn(List.of(line));

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "<h1>Original</h1>\n<p>x</p>", "text/html", currentHash());

        assertThat(testDocument.getContentType()).isEqualTo("text/html");
        assertThat(line.getLineNumber()).isEqualTo(1);
        assertThat(line.getAnchorExact()).isNull();
        assertThat(line.isLineStale()).isTrue();
    }

    @Test
    void getDocumentReturnsTheContentHash() {
        testDocument.setContentHash("abc123");
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(testDocument));

        assertThat(documentService.getDocument("proj-1", "issue-1", "doc-1").contentHash()).isEqualTo("abc123");
    }

    @Test
    void getDocumentByFilenameReturnsTheContentHash() {
        testDocument.setContentHash("abc123");
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        assertThat(documentService.getDocumentByFilename("proj-1", "issue-1", "spec.md").contentHash())
                .isEqualTo("abc123");
    }

    @Test
    void listDocumentsReturnsTheContentHashWithoutTheBody() {
        DocumentRepository.Summary summary = org.mockito.Mockito.mock(DocumentRepository.Summary.class);
        when(summary.getId()).thenReturn("doc-1");
        when(summary.getWorkItemId()).thenReturn("issue-1");
        when(summary.getFilename()).thenReturn("prd.html");
        when(summary.getContentType()).thenReturn("text/html");
        when(summary.getContentHash()).thenReturn("abc123");
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findSummariesByWorkItemId("issue-1")).thenReturn(List.of(summary));

        List<DocumentView> views = documentService.listDocuments("proj-1", "issue-1");

        assertThat(views).hasSize(1);
        assertThat(views.get(0).contentHash()).isEqualTo("abc123");
        assertThat(views.get(0).content()).isNull();
    }

    // --- delete by filename tests ---

    @Test
    void deleteByFilenameTrashesTheDocument() {
        stubEditor();
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md")).thenReturn(Optional.of(testDocument));

        documentService.deleteDocument("proj-1", "issue-1", "spec.md");

        verify(documentRepository).trash(eq("doc-1"), any(), any(), any());
        verify(gcpStorageService, never()).deleteByPrefix(anyString());
    }

    @Test
    void deleteByFilenameThrows404WhenNotFound() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "nonexistent.md")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> documentService.deleteDocument("proj-1", "issue-1", "nonexistent.md"))
                .isInstanceOf(EntityNotFoundException.class)
                .hasMessage("Document not found");
    }

    @Test
    void getDocumentStorageUrlNullWhenStoragePathIsNull() {
        Document legacyDocument = new Document();
        legacyDocument.setId("doc-3");
        legacyDocument.setWorkItem(testIssue);
        legacyDocument.setFilename("legacy.md");
        legacyDocument.setContentType("text/markdown");
        legacyDocument.setContent("# Legacy");
        legacyDocument.setStoragePath(null);
        legacyDocument.setCreatedAt(OffsetDateTime.now());
        legacyDocument.setUpdatedAt(OffsetDateTime.now());

        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-3", "issue-1")).thenReturn(Optional.of(legacyDocument));

        DocumentView response = documentService.getDocument("proj-1", "issue-1", "doc-3");

        assertThat(response.storageUrl()).isNull();
        assertThat(response.storageUrlExpiresAt()).isNull();
    }

    // --- viewers and reviewers cannot write documents ---

    @Test
    void aMemberWhoCannotEditCannotCreateOrDeleteDocuments() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        doThrow(new com.conductor.exception.ForbiddenException("Requires the Editor role (or Admin)"))
                .when(projectSecurityService).requireProjectEditor("proj-1");

        assertThatThrownBy(() -> documentService.createDocument("proj-1", "issue-1", "spec.md", "# x", null))
                .isInstanceOf(com.conductor.exception.ForbiddenException.class);
        assertThatThrownBy(() -> documentService.deleteDocument("proj-1", "issue-1", "doc-1"))
                .isInstanceOf(com.conductor.exception.ForbiddenException.class);
        verify(documentRepository, never()).save(any());
    }

    // --- COND-60 deploy compatibility: legacy clients, empty documents, the temporary row copy ---

    /**
     * COND-193: a rename that commits between a save's first read and its row lock leaves no row at the old name. A save
     * that carried a base hash must be told the current name (so the web retries there and an agent does not create a
     * duplicate), not the bare "no longer exists". Forced here by stubbing the lock to miss and the id to read renamed.
     */
    @Test
    void aRenameBetweenTheFirstReadAndTheLockIs409NamingTheCurrentFilename() {
        stubExisting();
        org.mockito.Mockito.when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md"))
                .thenReturn(Optional.empty());
        Document renamed = new Document();
        renamed.setId("doc-1");
        renamed.setFilename("log.md");
        renamed.setContentHash("renamed-doc-hash");
        org.mockito.Mockito.when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1"))
                .thenReturn(Optional.of(renamed));

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# new",
                null, currentHash()))
                .isInstanceOfSatisfying(com.conductor.exception.DocumentConflictException.class, e -> {
                    assertThat(e.currentFilename()).isEqualTo("log.md");
                    assertThat(e.currentContentHash()).isEqualTo("renamed-doc-hash");
                });
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void aDeleteBetweenTheFirstReadAndTheLockIsStillTheNoLongerExistsConflict() {
        stubExisting();
        org.mockito.Mockito.when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md"))
                .thenReturn(Optional.empty());
        org.mockito.Mockito.when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1"))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# new",
                null, currentHash()))
                .isInstanceOfSatisfying(com.conductor.exception.DocumentConflictException.class, e -> {
                    assertThat(e.currentFilename()).isNull();
                    assertThat(e.currentContentHash()).isNull();
                });
    }

    private void stubExisting() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        org.mockito.Mockito.lenient().when(documentRepository.findForUpdateByWorkItemIdAndFilename("issue-1", "spec.md"))
                .thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.findByWorkItemIdAndFilenameAndDeletedAtIsNull("issue-1", "spec.md"))
                .thenReturn(Optional.of(testDocument));
        org.mockito.Mockito.lenient().when(documentRepository.save(any(Document.class))).thenReturn(testDocument);
    }

    private DocumentService serviceWithRowCopy(boolean rowCopy) {
        return new DocumentService(documentRepository, workItemRepository, gcpStorageService, commentRepository,
                projectSecurityService, new com.conductor.service.anchoring.CommentAnchorService(commentRepository),
                15, new DocumentContentReader(gcpStorageService), null, null, rowCopy);
    }

    @Test
    void aLegacyOverwriteWithoutABaseHashIsAcceptedAndFlagged() {
        stubExisting();

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Legacy write", null, null, null, true);

        assertThat(result.legacyOverwrite()).isTrue();
        assertThat(testDocument.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# Legacy write"));
    }

    @Test
    void aStrictOverwriteWithoutABaseHashIsStill428() {
        stubExisting();

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# x",
                null, null, null, false))
                .isInstanceOf(com.conductor.exception.DocumentBaseHashRequiredException.class);
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void aWrongBaseHashIs409EvenForALegacyClient() {
        stubExisting();

        assertThatThrownBy(() -> documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# x",
                null, DocumentContent.sha256Hex("something older"), null, true))
                .isInstanceOf(com.conductor.exception.DocumentConflictException.class);
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void aCorrectBaseHashFromALegacyAllowedCallerIsNotFlagged() {
        stubExisting();

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# Edited", null, currentHash(), null, true);

        assertThat(result.legacyOverwrite()).isFalse();
    }

    @Test
    void anEmptyDocumentCanBeOverwrittenWithNoBaseHash() {
        testDocument.setContent(null);
        testDocument.setContentHash(null);
        testDocument.setStoragePath(null);
        stubExisting();

        DocumentWriteResult result = documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md",
                "# First text", null, null, null, false);

        assertThat(result.legacyOverwrite()).as("nothing was clobbered, so nothing to warn about").isFalse();
        assertThat(testDocument.getContent()).isEqualTo("# First text");
    }

    @Test
    void anEmptyDocumentCanBeOverwrittenWithAnyNonBlankBaseHash() {
        testDocument.setContent(null);
        testDocument.setContentHash(null);
        testDocument.setStoragePath(null);
        stubExisting();

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# First text", null,
                DocumentContent.sha256Hex("whatever"), null, false);

        assertThat(testDocument.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# First text"));
    }

    @Test
    void withRowCopyOffASaveLeavesTheRowTextNull() {
        DocumentService noCopy = serviceWithRowCopy(false);
        stubExisting();

        noCopy.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# Edited", null, currentHash());

        assertThat(testDocument.getContent()).isNull();
        assertThat(testDocument.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# Edited"));
    }

    @Test
    void anIdenticalSaveFillsANullRowCopyWithoutUploadingWhileRowCopyIsOn() {
        testDocument.setContent(null);
        testDocument.setContentHash(DocumentContent.sha256Hex("# Same"));
        stubExisting();

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# Same", null, currentHash());

        assertThat(testDocument.getContent()).isEqualTo("# Same");
        assertThat(testDocument.getContentHash()).isEqualTo(DocumentContent.sha256Hex("# Same"));
        verifyNoInteractions(gcpStorageService);
    }

    @Test
    void anIdenticalSaveLeavesANullRowCopyAloneWhileRowCopyIsOff() {
        DocumentService noCopy = serviceWithRowCopy(false);
        testDocument.setContent(null);
        testDocument.setContentHash(DocumentContent.sha256Hex("# Same"));
        stubExisting();

        noCopy.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# Same", null, currentHash());

        assertThat(testDocument.getContent()).isNull();
        verify(documentRepository, never()).save(any());
    }

    @Test
    void withRowCopyOffACreateLeavesTheRowTextNull() {
        DocumentService noCopy = serviceWithRowCopy(false);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(documentRepository.save(any(Document.class))).thenAnswer(inv -> inv.getArgument(0));

        noCopy.createDocument("proj-1", "issue-1", "spec.md", "# Content", null);

        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).save(captor.capture());
        assertThat(captor.getValue().getContent()).isNull();
        assertThat(captor.getValue().getStoragePath()).isNotNull();
    }

    /** Rollback: the release that reads only documents.content must find the text of a row the new code wrote. */
    @Test
    void aRowWrittenByTheNewCodeCarriesTheTextForTheOldReadPath() {
        stubExisting();

        documentService.upsertDocumentByFilename("proj-1", "issue-1", "spec.md", "# New text", null, currentHash());

        assertThat(testDocument.getContent()).as("origin/main reads row.getContent()").isEqualTo("# New text");
        assertThat(new DocumentContentReader(gcpStorageService).read(testDocument)).isEqualTo("# New text");
    }

    /** Roll forward again: a row the old code rewrote (text in the row, object bytes differ) never gives a 500. */
    @Test
    void aRowRewrittenTheOldWayIsReadFromTheRowEvenWhenTheObjectDiffers() {
        String oldWayText = "# Rewritten after rollback";
        for (String hash : new String[] {DocumentContent.sha256Hex(oldWayText),
                DocumentContent.sha256Hex("# Original Content")}) {
            Document row = new Document();
            row.setId("doc-9");
            row.setWorkItem(testIssue);
            row.setContent(oldWayText);
            row.setContentHash(hash);
            row.setStoragePath("proj-1/issues/issue-1/doc-9/" + DocumentContent.sha256Hex("# Original Content"));

            assertThat(new DocumentContentReader(gcpStorageService).read(row)).isEqualTo(oldWayText);
        }
        verifyNoInteractions(gcpStorageService);
    }

    private String currentHash() {
        return testDocument.getContentHash() != null
                ? testDocument.getContentHash()
                : DocumentContent.sha256Hex(testDocument.getContent());
    }
}
