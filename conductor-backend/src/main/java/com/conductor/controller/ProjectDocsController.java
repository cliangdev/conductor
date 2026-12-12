package com.conductor.controller;

import com.conductor.entity.DocFolder;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.User;
import com.conductor.generated.api.ProjectDocsApi;
import com.conductor.exception.BusinessException;
import com.conductor.exception.StorageUploadException;
import com.conductor.generated.model.CreateDocCommentReplyRequest;
import com.conductor.generated.model.CreateDocCommentRequest;
import com.conductor.generated.model.CreateDocRequest;
import com.conductor.generated.model.CreateFolderRequest;
import com.conductor.generated.model.DocCommentReplyResponse;
import com.conductor.generated.model.DocCommentResponse;
import com.conductor.generated.model.DocFolderResponse;
import com.conductor.generated.model.DocImageUploadResponse;
import com.conductor.exception.ForbiddenException;
import com.conductor.generated.model.DocVersionPage;
import com.conductor.generated.model.DocVersionResponse;
import com.conductor.generated.model.DocVersionSummaryResponse;
import com.conductor.generated.model.NameDocVersionRequest;
import com.conductor.generated.model.ProjectDocResponse;
import com.conductor.generated.model.ProjectDocSearchResult;
import com.conductor.generated.model.ProjectDocSummaryResponse;
import com.conductor.generated.model.RenameDocRequest;
import com.conductor.generated.model.RenameFolderRequest;
import com.conductor.generated.model.RestoreDocVersionRequest;
import com.conductor.generated.model.RestoreDocVersionResponse;
import com.conductor.generated.model.SetDocTaskStateRequest;
import com.conductor.generated.model.UpdateDocRequest;
import com.conductor.repository.ProjectDocRepository;
import com.conductor.search.DocumentSearchService;
import com.conductor.service.ProjectActor;
import com.conductor.service.DocCommentService;
import com.conductor.service.view.CommentReplyView;
import com.conductor.service.view.CommentWithRepliesView;
import com.conductor.service.DocImageMarkers;
import com.conductor.service.DocFolderService;
import com.conductor.service.DocVersionService;
import com.conductor.service.DocumentTextWindow;
import com.conductor.service.DocumentVersionService;
import com.conductor.service.ProjectDocService;
import com.conductor.service.ProjectSecurityService;
import com.conductor.service.StorageService;
import com.conductor.service.ClientVersion;
import jakarta.persistence.EntityNotFoundException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

@RestController
public class ProjectDocsController implements ProjectDocsApi {

    private static final Map<String, String> ALLOWED_IMAGE_TYPES = Map.of(
            "image/png", "png",
            "image/jpeg", "jpg",
            "image/gif", "gif",
            "image/webp", "webp"
    );

    private static final int SEARCH_RESULT_LIMIT = 50;

    private final DocFolderService docFolderService;
    private final ProjectDocService projectDocService;
    private final DocVersionService docVersionService;
    private final DocCommentService docCommentService;
    private final StorageService storageService;
    private final ProjectSecurityService projectSecurityService;
    private final DocumentSearchService documentSearchService;
    /** Doc images are display-only and embedded in Markdown; a longer, stable URL keeps them browser-cacheable. */
    private static final int DOC_IMAGE_URL_EXPIRY_MINUTES = 60;

    private final int signedUrlExpiryMinutes;
    private final boolean requireBaseHashForLegacyClients;

    private static final Logger LOG = LoggerFactory.getLogger(ProjectDocsController.class);

    private static final String LEGACY_WARNING = "299 - \"Update the Conductor CLI: overwrites without "
            + "baseContentHash will be refused\"";

    public ProjectDocsController(
            DocFolderService docFolderService,
            ProjectDocService projectDocService,
            DocVersionService docVersionService,
            DocCommentService docCommentService,
            StorageService storageService,
            ProjectSecurityService projectSecurityService,
            DocumentSearchService documentSearchService,
            @Value("${gcp.signed-url.expiry-minutes:15}") int signedUrlExpiryMinutes,
            @Value("${conductor.documents.require-base-hash-for-legacy-clients:false}")
            boolean requireBaseHashForLegacyClients) {
        this.requireBaseHashForLegacyClients = requireBaseHashForLegacyClients;
        this.docFolderService = docFolderService;
        this.projectDocService = projectDocService;
        this.docVersionService = docVersionService;
        this.docCommentService = docCommentService;
        this.storageService = storageService;
        this.projectSecurityService = projectSecurityService;
        this.documentSearchService = documentSearchService;
        this.signedUrlExpiryMinutes = signedUrlExpiryMinutes;
    }

    // --- Folder endpoints ---

    @Override
    public ResponseEntity<List<DocFolderResponse>> listDocFolders(String projectId) {
        requireDocAccess(projectId);
        List<DocFolder> folders = docFolderService.getFolders(projectId);
        List<DocFolderResponse> response = folders.stream()
                .map(this::toFolderResponse)
                .collect(Collectors.toList());
        return ResponseEntity.ok(response);
    }

    @Override
    public ResponseEntity<DocFolderResponse> createDocFolder(String projectId, CreateFolderRequest createFolderRequest) {
        requireDocEditor(projectId);
        DocFolder folder = docFolderService.createFolder(
                projectId,
                createFolderRequest.getParentId(),
                createFolderRequest.getName());
        return ResponseEntity.status(201).body(toFolderResponse(folder));
    }

    @Override
    public ResponseEntity<DocFolderResponse> renameDocFolder(String projectId, String folderId, RenameFolderRequest renameFolderRequest) {
        requireDocEditor(projectId);

        boolean moveToRoot = Boolean.TRUE.equals(renameFolderRequest.getMoveToRoot());
        if (moveToRoot && renameFolderRequest.getParentId() != null) {
            throw new BusinessException("Pass either parentId or moveToRoot, not both");
        }
        boolean moveRequested = moveToRoot || renameFolderRequest.getParentId() != null;

        DocFolder folder = docFolderService.relocateFolder(
                projectId, folderId, renameFolderRequest.getName(), renameFolderRequest.getParentId(), moveRequested);
        return ResponseEntity.ok(toFolderResponse(folder));
    }

    @Override
    public ResponseEntity<Void> deleteDocFolder(String projectId, String folderId) {
        requireDocEditor(projectId);
        docFolderService.deleteFolder(projectId, folderId);
        return ResponseEntity.noContent().build();
    }

    // --- Doc CRUD endpoints ---

    @Override
    public ResponseEntity<List<ProjectDocSummaryResponse>> listProjectDocs(String projectId, String folderId, Boolean recursive) {
        requireDocAccess(projectId);
        List<ProjectDocRepository.Summary> docs =
                projectDocService.getDocSummaries(projectId, folderId, Boolean.TRUE.equals(recursive));
        List<ProjectDocSummaryResponse> response = docs.stream()
                .map(this::toDocSummaryResponse)
                .collect(Collectors.toList());
        return ResponseEntity.ok(response);
    }

    @Override
    public ResponseEntity<ProjectDocResponse> createProjectDoc(String projectId, CreateDocRequest createDocRequest) {
        ProjectActor actor = requireDocEditor(projectId);
        ProjectDoc doc = projectDocService.createDoc(
                projectId,
                createDocRequest.getFolderId(),
                createDocRequest.getTitle(),
                createDocRequest.getContent(),
                actor);
        return ResponseEntity.status(201).body(toDocResponse(doc));
    }

    @Override
    public ResponseEntity<ProjectDocResponse> getProjectDoc(String projectId, String docId) {
        requireDocAccess(projectId);
        ProjectDoc doc = projectDocService.getDoc(projectId, docId);
        return ResponseEntity.ok(toDocResponse(doc));
    }

    @Override
    public ResponseEntity<ProjectDocResponse> updateProjectDoc(String projectId, String docId,
                                                               UpdateDocRequest updateDocRequest,
                                                               String xConductorClient) {
        ProjectActor actor = requireDocEditor(projectId);
        // Transition (expand/contract): CLI 0.73.0 and later are held to the base hash; older clients and the web
        // app of an older tab, which send none, are let through with a deprecation warning.
        boolean strict = requireBaseHashForLegacyClients || ClientVersion.isCliAtLeast(xConductorClient, 0, 73, 0);
        String base = updateDocRequest.getBaseContentHash();
        boolean legacyOverwrite = !strict && (base == null || base.isBlank());
        ProjectDoc doc = projectDocService.updateDoc(projectId, docId, updateDocRequest.getContent(), actor, base,
                !strict);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok();
        if (legacyOverwrite) {
            LOG.warn("legacy-project-doc-overwrite project={} doc={} client={} userAgent={}", projectId, docId,
                    xConductorClient, userAgent());
            response.header("Deprecation", "true").header(HttpHeaders.WARNING, LEGACY_WARNING);
        }
        return response.body(toDocResponse(doc));
    }

    private static String userAgent() {
        return RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attributes
                ? attributes.getRequest().getHeader(HttpHeaders.USER_AGENT) : null;
    }

    @Override
    public ResponseEntity<ProjectDocResponse> setDocTaskState(
            String projectId, String docId, Integer lineNumber, SetDocTaskStateRequest setDocTaskStateRequest) {
        ProjectActor actor = requireDocEditor(projectId);
        ProjectDoc doc = projectDocService.setTaskState(
                projectId, docId, lineNumber, Boolean.TRUE.equals(setDocTaskStateRequest.getChecked()), actor);
        return ResponseEntity.ok(toDocResponse(doc));
    }

    @Override
    public ResponseEntity<ProjectDocResponse> renameOrMoveProjectDoc(String projectId, String docId, RenameDocRequest renameDocRequest) {
        requireDocEditor(projectId);

        boolean moveToRoot = Boolean.TRUE.equals(renameDocRequest.getMoveToRoot());
        if (moveToRoot && renameDocRequest.getFolderId() != null) {
            throw new BusinessException("Pass either folderId or moveToRoot, not both");
        }
        // The caller states the intent explicitly: with openApiNullable=false an omitted folderId and
        // an explicit null are the same payload, so a "did they mean root?" heuristic would guess.
        boolean moveRequested = moveToRoot || renameDocRequest.getFolderId() != null;

        ProjectDoc doc = projectDocService.relocate(
                projectId, docId, renameDocRequest.getTitle(), renameDocRequest.getFolderId(), moveRequested);
        return ResponseEntity.ok(toDocResponse(doc));
    }

    @Override
    public ResponseEntity<Void> deleteProjectDoc(String projectId, String docId) {
        ProjectActor actor = requireDocEditor(projectId);
        projectDocService.deleteDoc(projectId, docId, actor);
        return ResponseEntity.noContent().build();
    }

    @Override
    public ResponseEntity<List<ProjectDocSearchResult>> searchProjectDocs(String projectId, String q, String kind) {
        requireDocAccess(projectId);
        if (kind != null) {
            // Additive (CLI 0.71 sends no kind and keeps today's Project-Docs-only answer): a client that asks for
            // kinds understands the extra fields. Unknown kinds are a 400, not an empty list.
            try {
                return ResponseEntity.ok(documentSearchService.search(projectId, q, kind, SEARCH_RESULT_LIMIT).stream()
                        .map(ProjectDocsController::toSearchResult)
                        .collect(Collectors.toList()));
            } catch (IllegalArgumentException e) {
                throw new BusinessException(e.getMessage());
            }
        }
        List<ProjectDoc> docs = projectDocService.searchDocs(projectId, q, SEARCH_RESULT_LIMIT);
        List<ProjectDocSearchResult> results = docs.stream()
                .map(doc -> toSearchResult(doc, q))
                .collect(Collectors.toList());
        return ResponseEntity.ok(results);
    }

    // --- Version endpoints ---

    @Override
    public ResponseEntity<Object> listDocVersions(String projectId, String docId, Integer limit, String cursor,
                                                  Boolean named) {
        requireVersionAccess(projectId);
        // Expand/contract: with no paging parameter the answer is the bare array older clients (CLI 0.71) expect.
        boolean paged = limit != null || (cursor != null && !cursor.isBlank()) || named != null;
        if (!paged) {
            return ResponseEntity.ok(docVersionService.listVersions(projectId, docId).stream()
                    .map(DocVersionService::entryOf)
                    .map(ProjectDocsController::toVersionSummaryResponse)
                    .collect(Collectors.toList()));
        }
        DocVersionService.Page page = docVersionService.listPage(projectId, docId, limit, cursor,
                Boolean.TRUE.equals(named));
        return ResponseEntity.ok(new DocVersionPage(page.versions().stream()
                .map(ProjectDocsController::toVersionSummaryResponse)
                .collect(Collectors.toList())).nextCursor(page.nextCursor()));
    }

    @Override
    public ResponseEntity<DocVersionResponse> getDocVersion(String projectId, String docId, String versionId,
                                                            Integer offset, Integer limit) {
        requireVersionAccess(projectId);
        DocVersionService.Content read = docVersionService.readVersion(projectId, docId, versionId);
        // With neither offset nor limit the whole text, as before; the read cap applies to a windowed read.
        DocumentTextWindow.Window window = DocumentTextWindow.of(read.text(), offset, limit, 1_000);
        DocVersionResponse body = toVersionSummaryBody(read.entry());
        body.setContent(renderImages(window.content(), projectId));
        if (window.partial()) {
            body.setPartial(true);
            body.setNextOffset(window.nextOffset());
        }
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<RestoreDocVersionResponse> restoreDocVersion(
            String projectId, String docId, String versionId, String xConductorClient,
            RestoreDocVersionRequest restoreDocVersionRequest) {
        ProjectActor actor = requireVersionEditor(projectId);
        String base = restoreDocVersionRequest == null ? null : restoreDocVersionRequest.getBaseContentHash();
        // Transition (expand/contract): CLI 0.73.0 and later, and the web app, are held to the base hash; older and
        // unidentified clients, which send none, are let through with a deprecation warning.
        boolean strict = requireBaseHashForLegacyClients || ClientVersion.isCliAtLeast(xConductorClient, 0, 73, 0)
                || ClientVersion.isWeb(xConductorClient);
        boolean legacyRestore = !strict && (base == null || base.isBlank());
        DocVersionService.RestoreOutcome outcome = docVersionService.restoreVersion(projectId, docId, versionId,
                base, !strict, actor);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok();
        if (legacyRestore) {
            LOG.warn("legacy-project-doc-restore project={} doc={} client={} userAgent={}", projectId, docId,
                    xConductorClient, userAgent());
            response.header("Deprecation", "true").header(HttpHeaders.WARNING, LEGACY_WARNING);
        }
        RestoreDocVersionResponse body = toRestoreResponse(toDocResponse(outcome.doc()));
        body.setAlreadyCurrent(outcome.alreadyCurrent());
        if (outcome.version() != null) {
            body.setVersion(toVersionSummaryResponse(outcome.version()));
        }
        return response.body(body);
    }

    @Override
    public ResponseEntity<DocVersionSummaryResponse> nameDocVersion(String projectId, String docId, String versionId,
                                                                    NameDocVersionRequest nameDocVersionRequest) {
        requireVersionEditor(projectId);
        return ResponseEntity.ok(toVersionSummaryResponse(docVersionService.nameVersion(projectId, docId, versionId,
                nameDocVersionRequest.getName())));
    }

    // --- Comment endpoints ---

    @Override
    public ResponseEntity<List<DocCommentResponse>> listDocComments(String projectId, String docId) {
        ProjectActor actor = requireDocAccess(projectId);
        List<DocCommentResponse> response = docCommentService.listThreads(projectId, docId, actor).stream()
                .map(this::toCommentResponse)
                .collect(Collectors.toList());
        return ResponseEntity.ok(response);
    }

    @Override
    public ResponseEntity<DocCommentResponse> createDocComment(String projectId, String docId, CreateDocCommentRequest createDocCommentRequest) {
        ProjectActor actor = requireDocAccess(projectId);
        CommentWithRepliesView comment = docCommentService.createComment(
                projectId,
                docId,
                actor,
                createDocCommentRequest.getContent(),
                createDocCommentRequest.getLineNumber(),
                createDocCommentRequest.getQuotedText());
        return ResponseEntity.status(201).body(toCommentResponse(comment));
    }

    @Override
    public ResponseEntity<Void> deleteDocComment(String projectId, String docId, String commentId) {
        ProjectActor actor = requireDocAccess(projectId);
        docCommentService.deleteComment(projectId, docId, commentId, actor);
        return ResponseEntity.noContent().build();
    }

    @Override
    public ResponseEntity<DocCommentReplyResponse> addDocCommentReply(String projectId, String docId, String commentId, CreateDocCommentReplyRequest createDocCommentReplyRequest) {
        ProjectActor actor = requireDocAccess(projectId);
        CommentReplyView reply = docCommentService.addReply(
                projectId,
                docId,
                commentId,
                actor,
                createDocCommentReplyRequest.getContent());
        return ResponseEntity.status(201).body(toReplyResponse(reply));
    }

    @Override
    public ResponseEntity<DocCommentResponse> resolveDocComment(String projectId, String docId, String commentId) {
        ProjectActor actor = requireDocAccess(projectId);
        CommentWithRepliesView comment = docCommentService.resolveThread(projectId, docId, commentId, actor);
        return ResponseEntity.ok(toCommentResponse(comment));
    }

    // --- Image upload endpoint ---

    @Override
    public ResponseEntity<DocImageUploadResponse> uploadDocImage(String projectId, String docId, MultipartFile image) {
        requireDocEditor(projectId);
        projectDocService.getDoc(projectId, docId);
        String contentType = image.getContentType();
        String ext = contentType != null ? ALLOWED_IMAGE_TYPES.get(contentType) : null;
        if (ext == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid file type. Allowed: png, jpeg, gif, webp");
        }

        String filename = UUID.randomUUID() + "." + ext;
        String gcsPath = DocImageMarkers.storagePath(projectId, docId, filename);

        try {
            storageService.upload(gcsPath, image.getBytes(), contentType);
        } catch (IOException e) {
            throw new StorageUploadException("Failed to read uploaded image", e);
        } catch (Exception e) {
            throw new StorageUploadException("Storage upload failed — try again", e);
        }

        String signedUrl = storageService.generateSignedUrl(gcsPath, DOC_IMAGE_URL_EXPIRY_MINUTES);
        String originalName = image.getOriginalFilename() != null ? image.getOriginalFilename() : filename;
        String markdownSnippet = "![" + originalName + "](" + signedUrl + ")";

        DocImageUploadResponse response = new DocImageUploadResponse();
        response.setMarkdownSnippet(markdownSnippet);
        response.setStorageUrl(signedUrl);

        return ResponseEntity.ok(response);
    }

    // --- Auth ---

    /**
     * Read gate, and the identity writes are attributed to. Resolution lives in
     * {@link ProjectSecurityService#requireProjectAccess} so all five project-scoped controllers share
     * one implementation.
     */
    private ProjectActor requireDocAccess(String projectId) {
        return projectSecurityService.requireProjectAccess(projectId);
    }

    /**
     * Write gate. A human must be ADMIN or CREATOR — REVIEWERs get read-only docs, matching what the
     * UI offers them. A project-scoped machine credential may edit its own project's docs; that is the
     * whole point of letting agents maintain them.
     */
    private ProjectActor requireDocEditor(String projectId) {
        return projectSecurityService.requireProjectEditor(projectId);
    }

    /** Version endpoints hide the Workspace from a non-member: the same 404 a missing doc gets. */
    private ProjectActor requireVersionAccess(String projectId) {
        try {
            return requireDocAccess(projectId);
        } catch (ForbiddenException notAMember) {
            throw new EntityNotFoundException("Document not found");
        }
    }

    /** As {@link #requireVersionAccess} for a write: a non-member gets the 404, a member who may not edit the 403. */
    private ProjectActor requireVersionEditor(String projectId) {
        try {
            return requireDocEditor(projectId);
        } catch (ForbiddenException refused) {
            requireVersionAccess(projectId);
            throw refused;
        }
    }

    // --- Mapping helpers ---

    private DocFolderResponse toFolderResponse(DocFolder folder) {
        DocFolderResponse response = new DocFolderResponse();
        response.setId(folder.getId());
        response.setProjectId(folder.getProject().getId());
        response.setParentId(folder.getParent() != null ? folder.getParent().getId() : null);
        response.setName(folder.getName());
        response.setCreatedAt(folder.getCreatedAt());
        response.setUpdatedAt(folder.getUpdatedAt());
        return response;
    }

    private ProjectDocResponse toDocResponse(ProjectDoc doc) {
        ProjectDocResponse response = new ProjectDocResponse();
        response.setId(doc.getId());
        response.setProjectId(doc.getProject().getId());
        response.setFolderId(doc.getFolder() != null ? doc.getFolder().getId() : null);
        response.setTitle(doc.getTitle());
        response.setContent(renderImages(projectDocService.readContent(doc), doc.getProject().getId()));
        response.setContentHash(ProjectDocService.contentHash(doc));
        response.setCreatedAt(doc.getCreatedAt());
        response.setUpdatedAt(doc.getUpdatedAt());
        response.setCreatedByName(displayName(doc.getCreatedBy(), doc.getCreatedByLabel()));
        response.setUpdatedByName(displayName(doc.getUpdatedBy(), doc.getUpdatedByLabel()));
        return response;
    }

    private ProjectDocSummaryResponse toDocSummaryResponse(ProjectDocRepository.Summary doc) {
        ProjectDocSummaryResponse response = new ProjectDocSummaryResponse();
        response.setId(doc.getId());
        response.setProjectId(doc.getProjectId());
        response.setFolderId(doc.getFolderId());
        response.setTitle(doc.getTitle());
        response.setCreatedAt(doc.getCreatedAt());
        response.setUpdatedAt(doc.getUpdatedAt());
        response.setCreatedByName(displayName(doc.getCreatedByLabel(), doc.getCreatedByDisplayName(),
                doc.getCreatedByName(), doc.getCreatedByEmail()));
        response.setUpdatedByName(displayName(doc.getUpdatedByLabel(), doc.getUpdatedByDisplayName(),
                doc.getUpdatedByName(), doc.getUpdatedByEmail()));
        return response;
    }

    private ProjectDocSearchResult toSearchResult(ProjectDoc doc, String query) {
        ProjectDocSearchResult result = new ProjectDocSearchResult();
        result.setId(doc.getId());
        result.setTitle(doc.getTitle());
        result.setFolderId(doc.getFolder() != null ? doc.getFolder().getId() : null);
        result.setSnippet(ProjectDocService.extractSnippet(projectDocService.readContentOrEmpty(doc), query));
        return result;
    }

    private static ProjectDocSearchResult toSearchResult(DocumentSearchService.Hit hit) {
        ProjectDocSearchResult result = new ProjectDocSearchResult();
        result.setId(hit.id());
        result.setTitle(hit.title());
        result.setFolderId(hit.folderId());
        result.setSnippet(hit.snippet() == null ? "" : hit.snippet());
        result.setKind(ProjectDocSearchResult.KindEnum.fromValue(hit.kind()));
        result.setLocation(hit.location());
        result.setLink(hit.link());
        result.setWorkItemId(hit.workItemId());
        result.setDisplayId(hit.displayId());
        result.setFilename(hit.filename());
        result.setPath(hit.path());
        return result;
    }

    private static DocVersionSummaryResponse toVersionSummaryResponse(DocVersionService.Entry entry) {
        DocumentVersionService.Summary v = entry.summary();
        DocVersionSummaryResponse response = new DocVersionSummaryResponse();
        response.setId(entry.id());
        response.setDocId(entry.docId());
        response.setVersionNumber(v.number());
        response.setAuthorId(v.authorUserId());
        response.setAuthorName(v.authorLabel());
        response.setContentHash(v.contentHash());
        response.setSizeBytes(v.sizeBytes());
        response.setSource(DocVersionSummaryResponse.SourceEnum.fromValue(v.source()));
        response.setName(v.name());
        response.setRestoredFrom(v.restoredFrom());
        response.setCreatedAt(v.createdAt());
        return response;
    }

    private static DocVersionResponse toVersionSummaryBody(DocVersionService.Entry entry) {
        DocVersionSummaryResponse s = toVersionSummaryResponse(entry);
        DocVersionResponse response = new DocVersionResponse();
        response.setId(s.getId());
        response.setDocId(s.getDocId());
        response.setVersionNumber(s.getVersionNumber());
        response.setAuthorId(s.getAuthorId());
        response.setAuthorName(s.getAuthorName());
        response.setContentHash(s.getContentHash());
        response.setSizeBytes(s.getSizeBytes());
        response.setSource(DocVersionResponse.SourceEnum.fromValue(entry.summary().source()));
        response.setName(s.getName());
        response.setRestoredFrom(s.getRestoredFrom());
        response.setCreatedAt(s.getCreatedAt());
        return response;
    }

    private static RestoreDocVersionResponse toRestoreResponse(ProjectDocResponse doc) {
        RestoreDocVersionResponse response = new RestoreDocVersionResponse();
        response.setId(doc.getId());
        response.setProjectId(doc.getProjectId());
        response.setFolderId(doc.getFolderId());
        response.setTitle(doc.getTitle());
        response.setContent(doc.getContent());
        response.setContentHash(doc.getContentHash());
        response.setCreatedAt(doc.getCreatedAt());
        response.setUpdatedAt(doc.getUpdatedAt());
        response.setCreatedByName(doc.getCreatedByName());
        response.setUpdatedByName(doc.getUpdatedByName());
        return response;
    }

    private DocCommentResponse toCommentResponse(CommentWithRepliesView comment) {
        List<DocCommentReplyResponse> replyResponses = comment.replies().stream()
                .map(this::toReplyResponse)
                .collect(Collectors.toList());

        DocCommentResponse response = new DocCommentResponse();
        response.setId(comment.id());
        response.setDocId(comment.projectDocId());
        response.setAuthorId(comment.authorId());
        response.setAuthorName(comment.authorName());
        response.setContent(comment.content());
        // The unified model stores "no line" as 0 and "no quote" as ""; this API has always said null.
        response.setLineNumber(comment.lineNumber() != null && comment.lineNumber() > 0 ? comment.lineNumber() : null);
        response.setQuotedText(comment.quotedText() == null || comment.quotedText().isEmpty()
                ? null : comment.quotedText());
        response.setLineStale(comment.lineStale());
        response.setResolvedAt(comment.resolvedAt());
        response.setResolvedByName(comment.resolvedByName());
        response.setCreatedAt(comment.createdAt());
        response.setUpdatedAt(comment.updatedAt());
        response.setReplies(replyResponses);
        return response;
    }

    private DocCommentReplyResponse toReplyResponse(CommentReplyView reply) {
        DocCommentReplyResponse response = new DocCommentReplyResponse();
        response.setId(reply.id());
        response.setCommentId(reply.commentId());
        response.setAuthorId(reply.authorId());
        response.setAuthorName(reply.authorName());
        response.setContent(reply.content());
        response.setCreatedAt(reply.createdAt());
        return response;
    }

    /**
     * Turns the stable image markers held in stored Markdown into freshly signed URLs, so every read
     * hands back links that work now rather than links that worked when the image was uploaded. See
     * {@link DocImageMarkers}.
     */
    private String renderImages(String content, String projectId) {
        return DocImageMarkers.render(content, projectId,
                path -> storageService.generateSignedUrl(path, DOC_IMAGE_URL_EXPIRY_MINUTES));
    }

    /** Null for machine-authored rows — clients keying off it must tolerate that. */
    private String authorId(User user) {
        return user == null ? null : user.getId();
    }

    /**
     * A byline is always present: a human's name, or the machine actor's label when there is no user.
     * The {@code chk_*_attribution} constraints added in {@code V109} guarantee one of the two.
     */
    /** Projection twin of {@link #displayName(User, String)}; a null {@code email} means there was no user row. */
    private String displayName(String label, String displayName, String name, String email) {
        if (email == null) {
            return label != null ? label : "Unknown";
        }
        if (displayName != null && !displayName.isBlank()) {
            return displayName;
        }
        if (name != null && !name.isBlank()) {
            return name;
        }
        return email;
    }

    private String displayName(User user, String label) {
        if (user == null) {
            return label != null ? label : "Unknown";
        }
        if (user.getDisplayName() != null && !user.getDisplayName().isBlank()) {
            return user.getDisplayName();
        }
        if (user.getName() != null && !user.getName().isBlank()) {
            return user.getName();
        }
        return user.getEmail();
    }

}
