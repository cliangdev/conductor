package com.conductor.knowledge.controller;

import com.conductor.entity.User;
import com.conductor.generated.api.KnowledgeApi;
import com.conductor.generated.model.CreateKnowledgeDomainRequest;
import com.conductor.generated.model.KnowledgeActor;
import com.conductor.generated.model.KnowledgeDomainDto;
import com.conductor.generated.model.KnowledgeOrigin;
import com.conductor.generated.model.KnowledgePageBatchWriteRequest;
import com.conductor.generated.model.KnowledgePageBatchWriteResponse;
import com.conductor.generated.model.KnowledgePageDismissRequest;
import com.conductor.generated.model.KnowledgePageDismissResponse;
import com.conductor.generated.model.KnowledgePageRevisionDetail;
import com.conductor.generated.model.KnowledgePageRevisionPage;
import com.conductor.generated.model.KnowledgePageRevisionView;
import com.conductor.generated.model.NameKnowledgePageRevisionRequest;
import com.conductor.generated.model.RestoreKnowledgePageRevisionRequest;
import com.conductor.generated.model.RestoreKnowledgePageRevisionResponse;
import com.conductor.generated.model.KnowledgePageView;
import com.conductor.generated.model.KnowledgePageWrite;
import com.conductor.generated.model.KnowledgePageWriteResult;
import com.conductor.generated.model.KnowledgeSearchHit;
import com.conductor.generated.model.KnowledgeSkippedSource;
import com.conductor.generated.model.KnowledgeSourceCounts;
import com.conductor.generated.model.KnowledgeSourceDto;
import com.conductor.generated.model.KnowledgeSourceReceipt;
import com.conductor.generated.model.KnowledgeSourceRetryResult;
import com.conductor.generated.model.KnowledgeSourceStatus;
import com.conductor.generated.model.KnowledgeSourceSubmitRequest;
import com.conductor.generated.model.UpdateKnowledgeDomainRequest;
import com.conductor.knowledge.Actor;
import com.conductor.knowledge.KnowledgeIngestionService;
import com.conductor.knowledge.KnowledgeSourceCountsView;
import com.conductor.knowledge.KnowledgeSourceView;
import com.conductor.knowledge.KnowledgeSubmission;
import com.conductor.knowledge.SourceReceipt;
import com.conductor.knowledge.domain.KnowledgeDomain;
import com.conductor.knowledge.domain.KnowledgeDomainService;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.knowledge.page.KnowledgeSearchService;
import com.conductor.knowledge.page.PageView;
import com.conductor.knowledge.page.PageWrite;
import com.conductor.knowledge.page.PageWriteResult;
import com.conductor.knowledge.page.RevisionView;
import com.conductor.knowledge.page.SearchHit;
import com.conductor.knowledge.page.SkippedSource;
import com.conductor.exception.ForbiddenException;
import com.conductor.service.DocumentTextWindow;
import com.conductor.service.DocumentVersionService;
import com.conductor.service.ProjectActor;
import com.conductor.service.ProjectSecurityService;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * External {@code /api/v1} surface for the Knowledge Center: the ingestion inbox
 * ({@link KnowledgeIngestionService}) and the OKF wiki bundle ({@link KnowledgePageService},
 * {@link KnowledgeSearchService}). One controller because the spec's single {@code knowledge} tag
 * produces one generated interface -- see {@code KnowledgeApi}.
 */
@RestController
public class KnowledgeController implements KnowledgeApi {

    private final KnowledgeIngestionService ingestionService;
    private final KnowledgePageService pageService;
    private final KnowledgeSearchService searchService;
    private final KnowledgeDomainService domainService;
    private final ProjectSecurityService projectSecurityService;

    public KnowledgeController(KnowledgeIngestionService ingestionService,
                               KnowledgePageService pageService,
                               KnowledgeSearchService searchService,
                               KnowledgeDomainService domainService,
                               ProjectSecurityService projectSecurityService) {
        this.ingestionService = ingestionService;
        this.pageService = pageService;
        this.searchService = searchService;
        this.domainService = domainService;
        this.projectSecurityService = projectSecurityService;
    }

    @Override
    public ResponseEntity<KnowledgeSourceReceipt> submitKnowledgeSource(String projectId,
                                                                         KnowledgeSourceSubmitRequest request) {
        Caller caller = requireProjectAccess(projectId);
        if (!ingestionService.isKnowledgeEnabled(projectId)) {
            // The scheduler never dispatches for a project with Knowledge off, so an accepted source would
            // sit PENDING forever. Internal producers gate themselves before calling the service.
            throw new com.conductor.exception.ConflictException("Knowledge is not enabled for this workspace");
        }
        KnowledgeSubmission submission = new KnowledgeSubmission(
                projectId, request.getSourceType(), request.getSourceRef(), request.getTitle(),
                request.getContentType(), request.getPayload(), request.getOccurredAt(), request.getDedupKey(),
                caller.origin(), request.getMetadata(), request.getDomain());
        SourceReceipt receipt = ingestionService.submit(submission);
        return ResponseEntity.status(202).body(toDto(receipt));
    }

    @Override
    public ResponseEntity<List<KnowledgeSourceDto>> listKnowledgeSources(String projectId, KnowledgeSourceStatus status,
                                                                          String ids, String domain, Integer limit) {
        requireProjectAccess(projectId);
        List<KnowledgeSourceView> views;
        if (ids != null && !ids.isBlank()) {
            views = ingestionService.getSources(projectId, splitCsv(ids));
        } else {
            com.conductor.knowledge.KnowledgeSourceStatus sourceStatus = status != null
                    ? com.conductor.knowledge.KnowledgeSourceStatus.valueOf(status.name())
                    : com.conductor.knowledge.KnowledgeSourceStatus.PENDING;
            views = ingestionService.listSources(projectId, sourceStatus, domain, limit);
        }
        return ResponseEntity.ok(views.stream().map(this::toDto).toList());
    }

    @Override
    public ResponseEntity<KnowledgeSourceCounts> getKnowledgeSourceCounts(String projectId) {
        requireProjectAccess(projectId);
        return ResponseEntity.ok(toDto(ingestionService.getSourceCounts(projectId),
                ingestionService.isKnowledgeEnabled(projectId), ingestionService.isLibrarianPaused(projectId)));
    }

    @Override
    public ResponseEntity<KnowledgeSourceRetryResult> retryDeadKnowledgeSources(String projectId) {
        // Domain-registry mutation: ADMIN only, and only a person (an admin-configured setting, not machine-callable).
        projectSecurityService.requireAdminUser(projectId);
        int retried = ingestionService.retryDeadSources(projectId);
        KnowledgeSourceRetryResult result = new KnowledgeSourceRetryResult();
        result.setRetried(retried);
        return ResponseEntity.ok(result);
    }

    @Override
    public ResponseEntity<List<KnowledgeDomainDto>> listKnowledgeDomains(String projectId) {
        requireProjectAccess(projectId);
        Map<String, KnowledgeSourceCountsView> counts = ingestionService.getDomainCounts(projectId);
        List<KnowledgeDomainDto> dtos = domainService.list(projectId).stream()
                .map(d -> toDto(d, counts.get(d.getSlug())))
                .toList();
        return ResponseEntity.ok(dtos);
    }

    @Override
    public ResponseEntity<KnowledgeDomainDto> updateKnowledgeDomain(String projectId, String slug,
                                                                     UpdateKnowledgeDomainRequest request) {
        // Domain-registry mutation: ADMIN only, and only a person (an admin-configured setting, not machine-callable).
        projectSecurityService.requireAdminUser(projectId);
        com.conductor.knowledge.domain.KnowledgeDomainState state = request.getState() != null
                ? com.conductor.knowledge.domain.KnowledgeDomainState.valueOf(request.getState().name())
                : null;
        KnowledgeDomain domain = domainService.applyPatch(projectId, slug, request.getDisplayName(),
                request.getDescription(), request.getSourceTypePatterns(), state,
                Boolean.TRUE.equals(request.getClearOwningAgent()), request.getOwningAgentSlug());
        Map<String, KnowledgeSourceCountsView> counts = ingestionService.getDomainCounts(projectId);
        return ResponseEntity.ok(toDto(domain, counts.get(domain.getSlug())));
    }

    @Override
    public ResponseEntity<KnowledgeDomainDto> createKnowledgeDomain(String projectId, CreateKnowledgeDomainRequest request) {
        Caller caller = requireProjectAccess(projectId);
        KnowledgeDomainService.SuggestResult result = domainService.suggest(projectId, request.getSlug(),
                request.getDisplayName(), request.getDescription(), request.getReason(),
                request.getSourceTypePatterns(), caller.actor().id());
        Map<String, KnowledgeSourceCountsView> counts = ingestionService.getDomainCounts(projectId);
        KnowledgeDomainDto dto = toDto(result.domain(), counts.get(result.domain().getSlug()));
        return ResponseEntity.status(result.created() ? 201 : 200).body(dto);
    }

    @Override
    public ResponseEntity<KnowledgeDomainDto> createKnowledgeDomainSpecialist(String projectId, String slug) {
        // Domain-registry mutation: ADMIN only, and only a person (an admin-configured setting, not machine-callable).
        projectSecurityService.requireAdminUser(projectId);
        KnowledgeDomain domain = domainService.createSpecialist(projectId, slug);
        Map<String, KnowledgeSourceCountsView> counts = ingestionService.getDomainCounts(projectId);
        return ResponseEntity.ok(toDto(domain, counts.get(domain.getSlug())));
    }

    @Override
    public ResponseEntity<KnowledgePageBatchWriteResponse> batchWriteKnowledgePages(
            String projectId, KnowledgePageBatchWriteRequest request) {
        List<PageWrite> writes = request.getWrites().stream()
                .map(this::toDomain)
                .toList();
        // A delete moves the page to the Workspace trash, which only an Editor may do (as for Project Docs); writing
        // and updating pages stays open to every member and key.
        Caller caller = writes.stream().anyMatch(PageWrite::delete)
                ? requireEditor(projectId) : requireProjectAccess(projectId);
        List<SkippedSource> skipped = request.getSkipped() == null ? List.of()
                : request.getSkipped().stream().map(this::toDomain).toList();
        List<PageWriteResult> results = pageService.batchWrite(projectId, writes, request.getSourceIds(), skipped,
                caller.actor(), caller.stamp());

        KnowledgePageBatchWriteResponse response = new KnowledgePageBatchWriteResponse();
        response.setResults(results.stream().map(this::toDto).toList());
        return ResponseEntity.ok(response);
    }

    @Override
    public ResponseEntity<KnowledgePageDismissResponse> dismissKnowledgePage(
            String projectId, KnowledgePageDismissRequest request) {
        Caller caller = requireEditor(projectId);
        KnowledgePageService.DismissResult result = pageService.dismissPage(projectId, request.getPath(),
                request.getBaseVersion(), request.getReason(), caller.label(), caller.actor(), caller.stamp());

        KnowledgePageDismissResponse response = new KnowledgePageDismissResponse();
        response.setPath(result.path());
        response.setVersion(result.version());
        response.setCurationPagePath(result.curationPath());
        response.setCurationPageVersion(result.curationVersion());
        return ResponseEntity.ok(response);
    }

    @Override
    public ResponseEntity<List<KnowledgePageView>> getKnowledgePages(String projectId, String paths) {
        requireProjectAccess(projectId);
        List<PageView> pages = pageService.getPages(projectId, splitCsv(paths));
        return ResponseEntity.ok(pages.stream().map(this::toDto).toList());
    }

    @Override
    public ResponseEntity<KnowledgePageView> getKnowledgeIndex(String projectId) {
        requireProjectAccess(projectId);
        List<PageView> pages = pageService.getPages(projectId, List.of("index.md"));
        return ResponseEntity.ok(toDto(pages.get(0)));
    }

    @Override
    public ResponseEntity<List<KnowledgeSearchHit>> searchKnowledge(String projectId, String q, String type,
                                                                     String pathPrefix, Integer limit) {
        requireProjectAccess(projectId);
        List<SearchHit> hits = searchService.search(projectId, q, type, pathPrefix, limit);
        return ResponseEntity.ok(hits.stream().map(this::toDto).toList());
    }

    @Override
    public ResponseEntity<Object> listKnowledgePageRevisions(String projectId, String path, Integer limit,
                                                              String cursor, Boolean named) {
        requireVersionAccess(projectId);
        // Expand/contract: with no paging parameter the answer is the bare array older clients (CLI 0.71) expect.
        boolean paged = limit != null || (cursor != null && !cursor.isBlank()) || named != null;
        if (!paged) {
            return ResponseEntity.ok(pageService.getRevisions(projectId, path).stream().map(this::toDto).toList());
        }
        KnowledgePageService.RevisionPage page =
                pageService.getRevisionPage(projectId, path, limit, cursor, Boolean.TRUE.equals(named));
        KnowledgePageRevisionPage body = new KnowledgePageRevisionPage(page.revisions().stream().map(this::toDto).toList());
        body.setNextCursor(page.nextCursor());
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<KnowledgePageRevisionDetail> getKnowledgePageRevision(String projectId, Integer version,
                                                                                String path, Integer offset,
                                                                                Integer limit) {
        requireVersionAccess(projectId);
        KnowledgePageService.RevisionContent read = pageService.readRevision(projectId, path, version);
        // With neither offset nor limit the whole text; the read cap applies to a windowed read.
        DocumentTextWindow.Window window = DocumentTextWindow.of(read.content(), offset, limit, 1_000);
        KnowledgePageRevisionDetail body = toDetail(read.revision());
        body.setPath(path);
        body.setContent(window.content());
        if (window.partial()) {
            body.setPartial(true);
            body.setNextOffset(window.nextOffset());
        }
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<RestoreKnowledgePageRevisionResponse> restoreKnowledgePageRevision(
            String projectId, Integer version, String path, RestoreKnowledgePageRevisionRequest request) {
        Caller caller = requireVersionEditor(projectId);
        KnowledgePageService.RestoreResult result = pageService.restoreRevision(projectId, path, version,
                request.getBaseVersion(), caller.actor(), caller.stamp());
        RestoreKnowledgePageRevisionResponse body = new RestoreKnowledgePageRevisionResponse(
                result.path(), result.version(), result.alreadyCurrent());
        body.setContentHash(result.contentHash());
        if (result.revision() != null) {
            body.setRevision(toDto(result.revision()));
        }
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<KnowledgePageRevisionView> nameKnowledgePageRevision(
            String projectId, Integer version, String path, NameKnowledgePageRevisionRequest request) {
        requireVersionEditor(projectId);
        return ResponseEntity.ok(toDto(pageService.nameRevision(projectId, path, version, request.getName())));
    }

    // ---- auth ----

    /**
     * Result of {@link #requireProjectAccess}: the caller's project membership has already been
     * verified, and {@code actor}/{@code origin} carry its identity for provenance on writes.
     * {@code label} is a human-readable name for the caller -- a raw user id or "agent"/projectId is
     * useless in human-facing text, so {@link #dismissKnowledgePage} uses it in the Markdown bullet it
     * appends to {@code _curation.md}.
     */
    private record Caller(Actor actor, KnowledgeSubmission.Origin origin, String label,
                          DocumentVersionService.Stamp stamp) {
    }

    /**
     * Maps the caller resolved by {@link ProjectSecurityService#requireProjectAccess} onto this
     * domain's Actor/Origin provenance. A machine caller already carries its own byline
     * ({@link ProjectActor#label} -- "Agent", or the run id when the token is run-scoped); a human
     * one is labelled the way the frontend would render them.
     */
    private Caller requireProjectAccess(String projectId) {
        return callerOf(projectId, projectSecurityService.requireProjectAccess(projectId));
    }

    private Caller callerOf(String projectId, ProjectActor actor) {
        String keyName = projectSecurityService.credentialName();
        // Who a revision shows as: the person (with the key's name beside them for a user's key), or the key's name.
        DocumentVersionService.Stamp stamp = new DocumentVersionService.Stamp(actor.userId(),
                keyName != null ? keyName : actor.label(),
                DocumentVersionService.sourceFor(projectSecurityService.credentialType()));
        if (actor.isMachine()) {
            return new Caller(new Actor("agent", projectId, null),
                    new KnowledgeSubmission.Origin("API_KEY", projectId), actor.label(), stamp);
        }
        return new Caller(new Actor("user", actor.userId(), null),
                new KnowledgeSubmission.Origin("USER", actor.userId()), displayLabel(actor.user()), stamp);
    }

    /** A person who may edit (CREATOR or ADMIN), or any project credential; anyone else is a 403, a non-member too. */
    private Caller requireEditor(String projectId) {
        return callerOf(projectId, projectSecurityService.requireProjectEditor(projectId));
    }

    /** Revision endpoints hide the Workspace from a non-member: the same 404 a missing page gets. */
    private Caller requireVersionAccess(String projectId) {
        try {
            return requireProjectAccess(projectId);
        } catch (ForbiddenException notAMember) {
            throw new EntityNotFoundException("Knowledge page not found");
        }
    }

    /** As {@link #requireVersionAccess} for a write: a non-member gets the 404, a member who may not edit the 403. */
    private Caller requireVersionEditor(String projectId) {
        try {
            return callerOf(projectId, projectSecurityService.requireProjectEditor(projectId));
        } catch (ForbiddenException refused) {
            requireVersionAccess(projectId);
            throw refused;
        }
    }

    /** Best available human-readable name for {@code user}: displayName, then name, then email --
     *  mirrors the fallback order the frontend uses when rendering a user elsewhere in the app. */
    private String displayLabel(User user) {
        if (user.getDisplayName() != null && !user.getDisplayName().isBlank()) {
            return user.getDisplayName();
        }
        if (user.getName() != null && !user.getName().isBlank()) {
            return user.getName();
        }
        return user.getEmail();
    }

    private List<String> splitCsv(String csv) {
        List<String> values = new ArrayList<>();
        for (String part : csv.split(",")) {
            String trimmed = part.trim();
            if (!trimmed.isEmpty()) {
                values.add(trimmed);
            }
        }
        return values;
    }

    // ---- DTO <-> domain mapping ----

    private KnowledgeSourceReceipt toDto(SourceReceipt receipt) {
        KnowledgeSourceReceipt dto = new KnowledgeSourceReceipt();
        dto.setSourceId(receipt.sourceId());
        dto.setStatus(receipt.status() == SourceReceipt.Status.ACCEPTED
                ? KnowledgeSourceReceipt.StatusEnum.ACCEPTED
                : KnowledgeSourceReceipt.StatusEnum.DUPLICATE);
        return dto;
    }

    private KnowledgeSourceDto toDto(KnowledgeSourceView v) {
        KnowledgeSourceDto dto = new KnowledgeSourceDto();
        dto.setId(v.id());
        dto.setProjectId(v.projectId());
        dto.setSourceType(v.sourceType());
        dto.setSourceRef(v.sourceRef());
        dto.setTitle(v.title());
        dto.setContentType(v.contentType());
        dto.setPayload(v.payload());
        dto.setPayloadOffloaded(v.payloadOffloaded());
        dto.setMetadata(v.metadata());
        if (v.origin() != null) {
            KnowledgeOrigin origin = new KnowledgeOrigin();
            origin.setKind(v.origin().kind());
            origin.setId(v.origin().id());
            dto.setOrigin(origin);
        }
        dto.setOccurredAt(v.occurredAt());
        dto.setReceivedAt(v.receivedAt());
        dto.setStatus(KnowledgeSourceStatus.valueOf(v.status().name()));
        dto.setAttempts(v.attempts());
        dto.setErrorMessage(v.errorMessage());
        dto.setSkipReason(v.skipReason());
        dto.setPurgedAt(v.purgedAt());
        dto.setDomain(v.domain());
        return dto;
    }

    private static final KnowledgeSourceCountsView ZERO_COUNTS = new KnowledgeSourceCountsView(0, 0, 0, 0, 0);

    private KnowledgeDomainDto toDto(KnowledgeDomain d, KnowledgeSourceCountsView counts) {
        KnowledgeSourceCountsView c = counts != null ? counts : ZERO_COUNTS;
        KnowledgeDomainDto dto = new KnowledgeDomainDto();
        dto.setSlug(d.getSlug());
        dto.setDisplayName(d.getDisplayName());
        dto.setDescription(d.getDescription());
        dto.setPathPrefix(d.getPathPrefix());
        dto.setSchemaPagePath(d.getSchemaPagePath());
        dto.setSourceTypePatterns(d.getSourceTypePatterns());
        dto.setOwningAgentSlug(d.getOwningAgentSlug());
        dto.setState(com.conductor.generated.model.KnowledgeDomainState.valueOf(d.getState().name()));
        dto.setSuggestionReason(d.getSuggestionReason());
        dto.setPendingCount(c.pending());
        dto.setProcessingCount(c.processing());
        dto.setProcessedCount(c.processed());
        return dto;
    }

    private KnowledgeSourceCounts toDto(KnowledgeSourceCountsView v, boolean knowledgeEnabled, boolean librarianPaused) {
        KnowledgeSourceCounts dto = new KnowledgeSourceCounts();
        dto.setPending(v.pending());
        dto.setProcessing(v.processing());
        dto.setProcessed(v.processed());
        dto.setSkipped(v.skipped());
        dto.setDead(v.dead());
        dto.setKnowledgeEnabled(knowledgeEnabled);
        dto.setLibrarianPaused(librarianPaused);
        return dto;
    }

    private PageWrite toDomain(KnowledgePageWrite w) {
        return new PageWrite(w.getPath(), w.getContent(), w.getBaseVersion(), Boolean.TRUE.equals(w.getDelete()));
    }

    private SkippedSource toDomain(KnowledgeSkippedSource s) {
        return new SkippedSource(s.getSourceId(), s.getReason());
    }

    private KnowledgePageWriteResult toDto(PageWriteResult r) {
        KnowledgePageWriteResult dto = new KnowledgePageWriteResult();
        dto.setPath(r.path());
        dto.setVersion(r.version());
        dto.setContentHash(r.contentHash());
        return dto;
    }

    private KnowledgePageView toDto(PageView p) {
        KnowledgePageView dto = new KnowledgePageView();
        dto.setPath(p.path());
        dto.setVersion(p.version());
        dto.setType(p.type());
        dto.setTitle(p.title());
        dto.setDescription(p.description());
        dto.setContent(p.content());
        return dto;
    }

    private KnowledgeSearchHit toDto(SearchHit h) {
        KnowledgeSearchHit dto = new KnowledgeSearchHit();
        dto.setPath(h.path());
        dto.setType(h.type());
        dto.setTitle(h.title());
        dto.setDescription(h.description());
        dto.setSnippet(h.snippet());
        dto.setRank(h.rank());
        return dto;
    }

    private KnowledgePageRevisionView toDto(RevisionView v) {
        KnowledgePageRevisionView dto = new KnowledgePageRevisionView();
        dto.setVersion(v.version());
        dto.setChangeKind(KnowledgePageRevisionView.ChangeKindEnum.valueOf(v.changeKind().name()));
        if (v.actor() != null) {
            dto.setActor(toDto(v.actor()));
        }
        dto.setCreatedAt(v.createdAt());
        dto.setSourceRefs(v.sourceRefs());
        dto.setSource(KnowledgePageRevisionView.SourceEnum.fromValue(v.source()));
        dto.setAuthor(v.author());
        dto.setAuthorId(v.authorId());
        dto.setContentHash(v.contentHash());
        dto.setSizeBytes(v.sizeBytes());
        dto.setName(v.name());
        dto.setRestoredFrom(v.restoredFrom());
        return dto;
    }

    private KnowledgeActor toDto(Actor a) {
        KnowledgeActor actor = new KnowledgeActor();
        actor.setKind(a.kind());
        actor.setId(a.id());
        actor.setWorkflowRunId(a.workflowRunId());
        return actor;
    }

    private KnowledgePageRevisionDetail toDetail(RevisionView v) {
        KnowledgePageRevisionDetail dto = new KnowledgePageRevisionDetail();
        dto.setVersion(v.version());
        dto.setChangeKind(KnowledgePageRevisionDetail.ChangeKindEnum.valueOf(v.changeKind().name()));
        if (v.actor() != null) {
            dto.setActor(toDto(v.actor()));
        }
        dto.setCreatedAt(v.createdAt());
        dto.setSourceRefs(v.sourceRefs());
        dto.setSource(KnowledgePageRevisionDetail.SourceEnum.fromValue(v.source()));
        dto.setAuthor(v.author());
        dto.setAuthorId(v.authorId());
        dto.setContentHash(v.contentHash());
        dto.setSizeBytes(v.sizeBytes());
        dto.setName(v.name());
        dto.setRestoredFrom(v.restoredFrom());
        return dto;
    }
}
