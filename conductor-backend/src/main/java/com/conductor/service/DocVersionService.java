package com.conductor.service;

import com.conductor.entity.DocVersion;
import com.conductor.entity.ProjectDoc;
import com.conductor.exception.PreconditionRequiredException;
import com.conductor.exception.UnprocessableEntityException;
import com.conductor.repository.DocVersionRepository;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

/**
 * The history of a Project Doc: list, read, restore and name. Summaries, paging, naming and attribution use the same
 * records and rules as Work Item documents ({@link DocumentVersionService}), so both kinds of document answer alike.
 */
@Service
public class DocVersionService {

    private final DocVersionRepository docVersionRepository;
    private final ProjectDocService projectDocService;

    public DocVersionService(DocVersionRepository docVersionRepository, ProjectDocService projectDocService) {
        this.docVersionRepository = docVersionRepository;
        this.projectDocService = projectDocService;
    }

    /** A version's summary with its id (Project Doc versions are addressed by id in the API). */
    public record Entry(String id, String docId, DocumentVersionService.Summary summary) { }

    public record Page(List<Entry> versions, String nextCursor) { }

    /** Every version, newest first: the shape clients had before paging, which stays the default. */
    @Transactional(readOnly = true)
    public List<DocVersionRepository.Summary> listVersions(String projectId, String docId) {
        projectDocService.requireDocExists(projectId, docId);
        return docVersionRepository.findSummariesByDocId(docId);
    }

    /** Newest first. The cursor is the last number of the previous page; {@code namedOnly} filters before paging. */
    @Transactional(readOnly = true)
    public Page listPage(String projectId, String docId, Integer limit, String cursor, boolean namedOnly) {
        projectDocService.requireDocExists(projectId, docId);
        int size = DocumentVersionService.pageSize(limit);
        int before = DocumentVersionService.beforeNumber(cursor);
        PageRequest window = PageRequest.of(0, size + 1);
        List<DocVersionRepository.Summary> rows = namedOnly
                ? docVersionRepository.findNamedPage(docId, before, window)
                : docVersionRepository.findPage(docId, before, window);
        boolean more = rows.size() > size;
        List<DocVersionRepository.Summary> page = more ? rows.subList(0, size) : rows;
        String next = more ? String.valueOf(page.get(page.size() - 1).getVersionNumber()) : null;
        return new Page(page.stream().map(DocVersionService::entryOf).toList(), next);
    }

    /**
     * Loads a version, asserting it belongs to {@code docId} in {@code projectId} — see
     * {@link ProjectDocService#getDoc} for why a mismatch reads as "not found".
     */
    @Transactional(readOnly = true)
    public DocVersion getVersion(String projectId, String docId, String versionId) {
        DocVersion version = docVersionRepository.findByIdWithAuthor(versionId)
                .orElseThrow(() -> new EntityNotFoundException("Version not found: " + versionId));
        if (!version.getDoc().getId().equals(docId)) {
            throw new EntityNotFoundException("Version not found: " + versionId);
        }
        projectDocService.requireDocExists(projectId, docId);
        return version;
    }

    /** One version's summary, with the same not-found rules as {@link #getVersion}. */
    @Transactional(readOnly = true)
    public Entry getEntry(String projectId, String docId, String versionId) {
        projectDocService.requireDocExists(projectId, docId);
        return docVersionRepository.findSummaryById(versionId)
                .filter(v -> v.getDocId().equals(docId))
                .map(DocVersionService::entryOf)
                .orElseThrow(() -> new EntityNotFoundException("Version not found: " + versionId));
    }

    /** One version with its text, read from storage and verified against its hash (a 503 when it cannot be). */
    public record Content(Entry entry, String text) { }

    /** Not transactional: the text may come from storage. */
    public Content readVersion(String projectId, String docId, String versionId) {
        DocVersion version = getVersion(projectId, docId, versionId);
        Entry entry = getEntry(projectId, docId, versionId);
        return new Content(entry, projectDocService.readContent(version));
    }

    /** The outcome of a restore: the version it wrote, or none when the text was already current. */
    public record RestoreOutcome(ProjectDoc doc, Entry version, boolean alreadyCurrent) { }

    /**
     * Restores a version as a new one: a save like any other (base hash, locked commit, comment re-anchoring) whose
     * text is the old version's. Nothing is deleted. A stale base is a 409 with the current hash and nothing is
     * restored. A missing base is a 428, unless {@code allowMissingBase} (clients that predate the hash: last write
     * wins). Text equal to the current text succeeds and adds no version. Not transactional: the old text may come
     * from storage, and the save does its own storage work before its commit.
     */
    public RestoreOutcome restoreVersion(String projectId, String docId, String versionId, String baseContentHash,
                                         boolean allowMissingBase, ProjectActor actor) {
        DocVersion version = getVersion(projectId, docId, versionId);
        if ((baseContentHash == null || baseContentHash.isBlank()) && !allowMissingBase) {
            throw new PreconditionRequiredException(
                    "Restoring needs baseContentHash: the contentHash of the doc as you last read it. Nothing was "
                            + "restored.");
        }
        if (!hasRestorableContent(version)) {
            throw new UnprocessableEntityException("This version has no text to restore");
        }
        String text = projectDocService.readContent(version);
        ProjectDocService.Saved saved = projectDocService.save(projectId, docId, text, actor, baseContentHash,
                allowMissingBase, ProjectDocService.SaveOptions.restore(version.getVersionNumber()));
        if (saved.version() == null) {
            // A save of empty text changes the doc but records no version, so "no version" is not "already current".
            return new RestoreOutcome(saved.doc(), null, !saved.changed());
        }
        // The version this restore wrote, not the newest one now: a save that lands after our commit must not be named.
        Entry written = entryOf(docVersionRepository.findSummaryById(saved.version().getId()).orElseThrow());
        return new RestoreOutcome(saved.doc(), written, false);
    }

    /** The list filter's rule: not empty, and a hash, a path or non-empty row text to read it from. */
    private static boolean hasRestorableContent(DocVersion v) {
        boolean notEmpty = v.getSizeBytes() == null || v.getSizeBytes() > 0;
        boolean readable = v.getContentHash() != null || v.getStoragePath() != null
                || (v.getContent() != null && !v.getContent().isEmpty());
        return notEmpty && readable;
    }

    /**
     * Restores a version with no base hash: for in-process callers that replace the text on purpose. Callers acting
     * on text they read use the overload that takes the hash they read.
     */
    public ProjectDoc restoreVersion(String projectId, String docId, String versionId, ProjectActor actor) {
        return restoreVersion(projectId, docId, versionId, null, true, actor).doc();
    }

    /**
     * Sets, changes or clears (blank) a version's name: metadata only, one UPDATE, no content, no new version. Over
     * 100 characters or any control character is a 422.
     */
    @Transactional
    public Entry nameVersion(String projectId, String docId, String versionId, String rawName) {
        projectDocService.requireDocExists(projectId, docId);
        String name = DocumentVersionService.normalizeName(rawName);
        DocVersionRepository.Summary existing = docVersionRepository.findSummaryById(versionId)
                .filter(v -> v.getDocId().equals(docId))
                .orElseThrow(() -> new EntityNotFoundException("Version not found: " + versionId));
        docVersionRepository.updateName(existing.getId(), name);
        return entryOf(docVersionRepository.findSummaryById(versionId).orElseThrow());
    }

    /** A version row as the API shows it: shared summary, attribution label, and a source for rows that predate it. */
    public static Entry entryOf(DocVersionRepository.Summary v) {
        String owner = v.getAuthorId() == null ? null : firstNonBlank(v.getAuthorDisplayName(), v.getAuthorName(),
                v.getAuthorEmail());
        String author = DocumentVersionService.attribution(v.getAuthorId(), v.getAuthorLabel(), owner);
        // A row from before history fields existed has no source until the backfill fills it.
        String source = v.getSource() == null ? "migration" : v.getSource();
        return new Entry(v.getId(), v.getDocId(), new DocumentVersionService.Summary(v.getVersionNumber(), v.getContentHash(),
                v.getSizeBytes(), v.getAuthorId(), author, source, v.getName(), v.getRestoredFrom(),
                v.getCreatedAt()));
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return null;
    }
}
