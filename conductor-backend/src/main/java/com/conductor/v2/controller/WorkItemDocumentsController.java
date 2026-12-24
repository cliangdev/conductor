package com.conductor.v2.controller;

import com.conductor.generated.v2.api.WorkItemDocumentsApi;
import com.conductor.generated.v2.model.CreateDocumentRequest;
import com.conductor.generated.v2.model.DocumentResponse;
import com.conductor.generated.v2.model.DocumentSummaryResponse;
import com.conductor.generated.v2.model.DocumentVersionContent;
import com.conductor.generated.v2.model.DocumentVersionPage;
import com.conductor.generated.v2.model.EditDocumentRequest;
import com.conductor.generated.v2.model.EditDocumentResponse;
import com.conductor.generated.v2.model.NameVersionRequest;
import com.conductor.generated.v2.model.RenameDocumentRequest;
import com.conductor.generated.v2.model.RestoreVersionRequest;
import com.conductor.generated.v2.model.RestoreVersionResponse;
import com.conductor.generated.v2.model.UpsertDocumentByFilenameRequest;
import com.conductor.generated.v2.model.VersionAuthor;
import com.conductor.generated.v2.model.VersionSummary;
import com.conductor.service.DocumentEditService;
import com.conductor.service.DocumentService;
import com.conductor.service.DocumentTextWindow;
import com.conductor.service.DocumentVersionService;
import com.conductor.service.DocumentWriteResult;
import com.conductor.service.view.DocumentView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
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
    private final boolean requireBaseHashForLegacyClients;

    private static final Logger LOG = LoggerFactory.getLogger(WorkItemDocumentsController.class);

    private static final String LEGACY_WARNING = "299 - \"Update the Conductor CLI: overwrites without "
            + "baseContentHash will be refused\"";

    public WorkItemDocumentsController(
            DocumentService documentService, DocumentEditService documentEditService,
            @Value("${conductor.documents.require-base-hash-for-legacy-clients:false}")
            boolean requireBaseHashForLegacyClients) {
        this.documentService = documentService;
        this.documentEditService = documentEditService;
        this.requireBaseHashForLegacyClients = requireBaseHashForLegacyClients;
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
                .map(v -> toV2Summary(v).pastFilenames(v.pastFilenames()))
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
    public ResponseEntity<DocumentSummaryResponse> renameWorkItemDocument(String projectId, String workItemId,
                                                                          String docId,
                                                                          RenameDocumentRequest renameDocumentRequest) {
        DocumentView renamed = documentService.renameDocument(projectId, workItemId, docId,
                renameDocumentRequest.getFilename());
        return ResponseEntity.ok(toV2Summary(renamed));
    }

    @Override
    public ResponseEntity<Void> deleteWorkItemDocument(String projectId, String workItemId, String docId) {
        documentService.deleteDocument(projectId, workItemId, docId);
        return ResponseEntity.noContent().build();
    }

    @Override
    public ResponseEntity<DocumentResponse> upsertWorkItemDocumentByFilename(
            String projectId, String workItemId, String filename,
            UpsertDocumentByFilenameRequest upsertDocumentByFilenameRequest, String xConductorClient) {
        // Transition (expand/contract): a client that identifies itself sends the base hash on every overwrite and
        // is held to it; one that does not (CLI 0.69 and older) is let through with a deprecation warning.
        boolean identified = xConductorClient != null && !xConductorClient.isBlank();
        boolean allowMissingBase = !identified && !requireBaseHashForLegacyClients;
        DocumentWriteResult saved = documentService.upsertDocumentByFilename(projectId, workItemId, filename,
                upsertDocumentByFilenameRequest.getContent(), upsertDocumentByFilenameRequest.getContentType(),
                upsertDocumentByFilenameRequest.getBaseContentHash(), null, allowMissingBase, null,
                upsertDocumentByFilenameRequest.getDocumentId());
        DocumentResponse body = new DocumentResponse(saved.id(), workItemId, filename, saved.contentType(),
                saved.createdAt())
                .content(upsertDocumentByFilenameRequest.getContent())
                .contentHash(saved.contentHash())
                .updatedAt(saved.updatedAt());
        ResponseEntity.BodyBuilder response = ResponseEntity.status(saved.created() ? 201 : 200);
        if (saved.legacyOverwrite()) {
            LOG.warn("legacy-document-overwrite project={} document={} userAgent={}", projectId, saved.id(),
                    userAgent());
            response.header("Deprecation", "true").header(HttpHeaders.WARNING, LEGACY_WARNING);
        }
        return response.body(body);
    }

    @Override
    public ResponseEntity<DocumentVersionPage> listWorkItemDocumentVersions(String projectId, String workItemId,
                                                                            String filename, Integer limit,
                                                                            String cursor, Boolean named,
                                                                            String documentId) {
        DocumentVersionService.Page page = documentService.listVersions(projectId, workItemId, filename, limit,
                cursor, Boolean.TRUE.equals(named), documentId);
        List<VersionSummary> versions = page.versions().stream()
                .map(WorkItemDocumentsController::toVersionSummary)
                .toList();
        return ResponseEntity.ok(new DocumentVersionPage(versions).nextCursor(page.nextCursor()));
    }

    @Override
    public ResponseEntity<DocumentVersionContent> getWorkItemDocumentVersion(String projectId, String workItemId,
                                                                             String filename, Integer number,
                                                                             Integer offset, Integer limit,
                                                                             String documentId) {
        DocumentService.VersionContent read = documentService.readVersion(projectId, workItemId, filename, number,
                documentId);
        VersionSummary summary = toVersionSummary(read.version());
        // A generous allowance for the summary and field names around the content.
        DocumentTextWindow.Window window = DocumentTextWindow.of(read.content(), offset, limit, 1_000);
        DocumentVersionContent body = new DocumentVersionContent(summary, window.content());
        if (window.partial()) {
            body.partial(true).nextOffset(window.nextOffset());
        }
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<RestoreVersionResponse> restoreWorkItemDocumentVersion(
            String projectId, String workItemId, String filename, Integer number,
            RestoreVersionRequest restoreVersionRequest) {
        DocumentService.RestoreOutcome outcome = documentService.restoreVersion(projectId, workItemId, filename,
                number, restoreVersionRequest.getBaseContentHash(), restoreVersionRequest.getDocumentId());
        RestoreVersionResponse body = new RestoreVersionResponse(outcome.alreadyCurrent());
        if (outcome.version() != null) {
            body.version(toVersionSummary(outcome.version()));
        }
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<VersionSummary> nameWorkItemDocumentVersion(String projectId, String workItemId,
                                                                      String filename, Integer number,
                                                                      NameVersionRequest nameVersionRequest) {
        return ResponseEntity.ok(toVersionSummary(documentService.nameVersion(projectId, workItemId, filename,
                number, nameVersionRequest.getName(), nameVersionRequest.getDocumentId())));
    }

    private static VersionSummary toVersionSummary(DocumentVersionService.Summary v) {
        return new VersionSummary(v.number(), new VersionAuthor(v.authorLabel()).userId(v.authorUserId()),
                VersionSummary.SourceEnum.fromValue(v.source()), v.createdAt())
                .contentHash(v.contentHash())
                .sizeBytes(v.sizeBytes())
                .name(v.name())
                .restoredFrom(v.restoredFrom());
    }

    private static String userAgent() {
        return RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attributes
                ? attributes.getRequest().getHeader(HttpHeaders.USER_AGENT) : null;
    }

    @Override
    public ResponseEntity<EditDocumentResponse> editWorkItemDocument(String projectId, String workItemId,
                                                                     String filename, EditDocumentRequest request) {
        List<DocumentEditService.TextEdit> edits = request.getEdits().stream()
                .map(e -> e == null ? null : new DocumentEditService.TextEdit(e.getOldText(), e.getNewText(),
                        Boolean.TRUE.equals(e.getReplaceAll())))
                .toList();
        DocumentEditService.Result result = documentEditService.edit(projectId, workItemId, filename,
                request.getBaseContentHash(), edits, request.getIdempotencyKey());
        return ResponseEntity.ok(new EditDocumentResponse(result.contentHash(), result.replacements(),
                result.changes()));
    }

    private static DocumentSummaryResponse toV2Summary(DocumentView v) {
        return new DocumentSummaryResponse(v.id(), v.workItemId(), v.filename(), v.contentType(), v.createdAt())
                .contentHash(v.contentHash())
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
                .storageUrl(v.storageUrl())
                .storageUrlExpiresAt(v.storageUrlExpiresAt())
                .updatedAt(v.updatedAt());
    }
}
