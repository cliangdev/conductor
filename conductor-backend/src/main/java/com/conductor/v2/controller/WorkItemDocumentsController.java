package com.conductor.v2.controller;

import com.conductor.generated.v2.api.WorkItemDocumentsApi;
import com.conductor.generated.v2.model.CreateDocumentRequest;
import com.conductor.generated.v2.model.DocumentResponse;
import com.conductor.generated.v2.model.DocumentSummaryResponse;
import com.conductor.generated.v2.model.EditDocumentRequest;
import com.conductor.generated.v2.model.EditDocumentResponse;
import com.conductor.generated.v2.model.UpsertDocumentByFilenameRequest;
import com.conductor.service.DocumentEditService;
import com.conductor.service.DocumentService;
import com.conductor.service.DocumentWriteResult;
import com.conductor.service.view.DocumentView;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * Canonical Work Item documents sub-resource
 * ({@code /api/v2/projects/{projectId}/work-items/{workItemId}/documents}).
 *
 * <p>All business logic lives in the shared {@link DocumentService}, which returns a {@code DocumentView} with
 * the signed storage URL pre-resolved — so this controller only maps that view to the v2 response DTO and does
 * NOT need a transaction (no lazy associations are touched here).
 *
 * <p>The {@code /api/v2} prefix is applied structurally by {@code ApiPathConfig} for controllers under the
 * {@code com.conductor.v2} package, so this class maps at bare paths via the generated interface.
 */
@RestController
public class WorkItemDocumentsController implements WorkItemDocumentsApi {

    private final DocumentService documentService;
    private final DocumentEditService documentEditService;

    public WorkItemDocumentsController(DocumentService documentService, DocumentEditService documentEditService) {
        this.documentService = documentService;
        this.documentEditService = documentEditService;
    }

    @Override
    public ResponseEntity<DocumentResponse> createWorkItemDocument(String projectId, String workItemId,
                                                                   CreateDocumentRequest createDocumentRequest) {
        DocumentView created = documentService.createDocument(projectId, workItemId,
                createDocumentRequest.getFilename(), createDocumentRequest.getContent(),
                createDocumentRequest.getContentType());
        return ResponseEntity.status(201).body(toV2(created));
    }

    @Override
    public ResponseEntity<List<DocumentSummaryResponse>> listWorkItemDocuments(String projectId, String workItemId) {
        List<DocumentSummaryResponse> documents = documentService.listDocuments(projectId, workItemId).stream()
                .map(WorkItemDocumentsController::toV2Summary)
                .toList();
        return ResponseEntity.ok(documents);
    }

    @Override
    public ResponseEntity<DocumentResponse> getWorkItemDocument(String projectId, String workItemId, String docId) {
        DocumentView document = documentService.getDocument(projectId, workItemId, docId);
        return ResponseEntity.ok(toV2(document));
    }

    @Override
    public ResponseEntity<DocumentResponse> getWorkItemDocumentByFilename(String projectId, String workItemId,
                                                                          String filename) {
        return ResponseEntity.ok(toV2(documentService.getDocumentByFilename(projectId, workItemId, filename)));
    }

    @Override
    public ResponseEntity<Void> deleteWorkItemDocument(String projectId, String workItemId, String docId) {
        documentService.deleteDocument(projectId, workItemId, docId);
        return ResponseEntity.noContent().build();
    }

    @Override
    public ResponseEntity<DocumentResponse> upsertWorkItemDocumentByFilename(
            String projectId, String workItemId, String filename,
            UpsertDocumentByFilenameRequest upsertDocumentByFilenameRequest) {
        DocumentWriteResult saved = documentService.upsertDocumentByFilename(projectId, workItemId, filename,
                upsertDocumentByFilenameRequest.getContent(), upsertDocumentByFilenameRequest.getContentType(),
                upsertDocumentByFilenameRequest.getBaseContentHash());
        DocumentResponse body = new DocumentResponse(saved.id(), workItemId, filename, saved.contentType(),
                saved.createdAt())
                .content(upsertDocumentByFilenameRequest.getContent())
                .contentHash(saved.contentHash())
                .updatedAt(saved.updatedAt());
        return ResponseEntity.status(saved.created() ? 201 : 200).body(body);
    }

    @Override
    public ResponseEntity<EditDocumentResponse> editWorkItemDocument(String projectId, String workItemId,
                                                                     String filename, EditDocumentRequest request) {
        List<DocumentEditService.TextEdit> edits = request.getEdits().stream()
                .map(e -> e == null ? null : new DocumentEditService.TextEdit(e.getOldText(), e.getNewText(),
                        Boolean.TRUE.equals(e.getReplaceAll())))
                .toList();
        DocumentEditService.Result result = documentEditService.edit(projectId, workItemId, filename,
                request.getBaseContentHash(), edits);
        return ResponseEntity.ok(new EditDocumentResponse(result.contentHash(), result.replacements(),
                result.changes()));
    }

    private static DocumentSummaryResponse toV2Summary(DocumentView v) {
        return new DocumentSummaryResponse(v.id(), v.workItemId(), v.filename(), v.contentType(), v.createdAt())
                .contentHash(v.contentHash())
                .storagePath(v.storagePath())
                .updatedAt(v.updatedAt());
    }

    /** Map the service's document view to the v2 response, field-for-field. */
    private static DocumentResponse toV2(DocumentView v) {
        return new DocumentResponse(
                v.id(),
                v.workItemId(),
                v.filename(),
                v.contentType(),
                v.createdAt())
                .content(v.content())
                .contentHash(v.contentHash())
                .storagePath(v.storagePath())
                .storageUrl(v.storageUrl())
                .storageUrlExpiresAt(v.storageUrlExpiresAt())
                .updatedAt(v.updatedAt());
    }
}
