package com.conductor.service;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import com.conductor.entity.DocFolder;
import com.conductor.entity.DocVersion;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectDoc;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ConflictException;
import com.conductor.exception.DocumentConflictException;
import com.conductor.exception.PreconditionRequiredException;
import com.conductor.repository.DocVersionRepository;
import com.conductor.repository.ProjectDocRepository;
import com.conductor.repository.ProjectRepository;
import jakarta.persistence.EntityNotFoundException;
import com.conductor.service.anchoring.CommentAnchorService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class ProjectDocService {

    /**
     * One GFM task list item. Tolerates leading indent (nested lists), blockquote prefixes, all four
     * marker forms ({@code - * +} and {@code 1.} / {@code 1)}), and either checked state. Group 1 is
     * everything up to and including the opening bracket; the state character follows it. Kept in sync
     * with {@code toggleTaskLine} in the frontend's {@code src/lib/task-list.ts}.
     */
    private static final Pattern TASK_LIST_ITEM =
            Pattern.compile("^(\\s*(?:>\\s*)*(?:[-*+]|\\d{1,9}[.)])\\s+\\[)[ xX]\\]");

    private static final Logger LOG = LoggerFactory.getLogger(ProjectDocService.class);

    private static final int MAX_TITLE_BEFORE_SUFFIX = 230;

    /** A toggle that loses the race to another save re-reads and tries again this many times before giving up. */
    private static final int TASK_TOGGLE_ATTEMPTS = 3;

    private final ProjectDocRepository projectDocRepository;
    private final DocVersionRepository docVersionRepository;
    private final DocFolderService docFolderService;
    private final ProjectRepository projectRepository;
    private final StorageService storageService;
    private final ProjectDocContentReader contentReader;
    private final ProjectSecurityService projectSecurityService;
    private final TransactionTemplate tx;
    /** Also keep each doc's and version's text in its row (see {@code conductor.project-docs.row-copy.enabled}). */
    private final boolean rowCopyEnabled;

    /**
     * Re-reads a row after locking it. The locking query returns the instance this transaction already holds
     * without reloading it, so a caller that read the document earlier in the same transaction would compare
     * against the text it read before the lock. Null only in plain unit tests.
     */
    @PersistenceContext
    private EntityManager entityManager;

    @Lazy
    @Autowired
    private CommentAnchorService commentAnchorService;

    public ProjectDocService(
            ProjectDocRepository projectDocRepository,
            DocVersionRepository docVersionRepository,
            DocFolderService docFolderService,
            ProjectRepository projectRepository,
            StorageService storageService,
            ProjectDocContentReader contentReader,
            ProjectSecurityService projectSecurityService,
            PlatformTransactionManager transactionManager,
            @Value("${conductor.project-docs.row-copy.enabled:true}") boolean rowCopyEnabled) {
        this.projectDocRepository = projectDocRepository;
        this.docVersionRepository = docVersionRepository;
        this.docFolderService = docFolderService;
        this.projectRepository = projectRepository;
        this.storageService = storageService;
        this.contentReader = contentReader;
        this.projectSecurityService = projectSecurityService;
        this.tx = transactionManager == null ? null : new TransactionTemplate(transactionManager);
        this.rowCopyEnabled = rowCopyEnabled;
    }

    /**
     * What a save needs beyond its text. {@code source} overrides how the save arrived (an accepted suggestion, a
     * restore); {@code restoredFrom} is the version number a restore came from; {@code duringCommit} runs in the
     * commit transaction after the base check and before the save re-anchors comments (an accepted suggestion
     * resolves its thread there); {@code reanchor} is false for a checkbox flip, which moves no line.
     */
    public record SaveOptions(String source, Integer restoredFrom, Runnable duringCommit, boolean reanchor) {
        static final SaveOptions DEFAULT = new SaveOptions(null, null, null, true);

        public static SaveOptions suggestion(Runnable duringCommit) {
            return new SaveOptions(DocumentVersionService.SUGGESTION, null, duringCommit, true);
        }

        public static SaveOptions restore(int restoredFrom) {
            return new SaveOptions(DocumentVersionService.RESTORE, restoredFrom, null, true);
        }
    }

    /**
     * What a save wrote: the doc, and the version it recorded (null when the text was already current or empty).
     * {@code changed} is decided under the row lock: false when the text equalled the current text.
     */
    public record Saved(ProjectDoc doc, DocVersion version, boolean changed) { }

    /** A save's text, hashed and (unless it changes nothing) already in storage when its transaction starts. */
    private record Staged(String text, String hash, long size, String storagePath) { }

    /**
     * Documents in one folder, or every document in the project when {@code recursive}. Recursive
     * exists so a client building the whole tree makes one call rather than one per folder.
     */
    @Transactional(readOnly = true)
    public List<ProjectDoc> getDocs(String projectId, String folderId, boolean recursive) {
        if (recursive) {
            return projectDocRepository.findAllByProjectId(projectId);
        }
        if (folderId == null) {
            return projectDocRepository.findByProjectIdAndFolderIsNull(projectId);
        }
        // Resolve the folder first so one from another project reads as "not found" rather than
        // silently returning an empty list.
        docFolderService.getFolder(projectId, folderId);
        return projectDocRepository.findByProjectIdAndFolderId(projectId, folderId);
    }

    /** Same listing as {@link #getDocs} but without loading any doc {@code content}. */
    @Transactional(readOnly = true)
    public List<ProjectDocRepository.Summary> getDocSummaries(String projectId, String folderId, boolean recursive) {
        if (recursive) {
            return projectDocRepository.findSummariesByProjectId(projectId);
        }
        if (folderId == null) {
            return projectDocRepository.findSummariesByProjectIdAndFolderIsNull(projectId);
        }
        docFolderService.getFolder(projectId, folderId);
        return projectDocRepository.findSummariesByProjectIdAndFolderId(projectId, folderId);
    }

    /**
     * Existence-only twin of {@link #getDoc}: same project assertion and the same 404, but one cheap
     * query that never loads the doc's {@code content}.
     */
    @Transactional(readOnly = true)
    public void requireDocExists(String projectId, String docId) {
        if (!projectDocRepository.existsByIdAndProjectIdAndDeletedAtIsNull(docId, projectId)) {
            throw new EntityNotFoundException("Document not found: " + docId);
        }
    }

    /**
     * Not transactional itself: the text goes to storage first, then one short transaction inserts the doc and its
     * first version, so no upload holds a connection. When the transaction fails the object is an orphan and is
     * left in storage (see the shortcut note below).
     */
    public ProjectDoc createDoc(String projectId, String folderId, String title, String content, ProjectActor actor) {
        // Refused before anything is uploaded.
        inTransaction(() -> requireCreatable(projectId, folderId, title));

        String stored = textOf(DocImageMarkers.normalize(content));
        String docId = UUID.randomUUID().toString();
        Staged staged = stage(projectId, docId, stored);
        return inTransaction(() -> insertDoc(projectId, folderId, title, docId, staged, actor));
    }

    private DocFolder requireCreatable(String projectId, String folderId, String title) {
        projectRepository.findById(projectId).orElseThrow(() -> new EntityNotFoundException("Project not found"));

        DocFolder folder = null;
        boolean titleConflict;
        if (folderId == null) {
            titleConflict = projectDocRepository.existsByProjectIdAndFolderIsNullAndTitleAndDeletedAtIsNull(projectId, title);
        } else {
            folder = docFolderService.getFolder(projectId, folderId);
            titleConflict = projectDocRepository.existsByProjectIdAndFolderIdAndTitleAndDeletedAtIsNull(projectId, folderId, title);
        }
        if (titleConflict) {
            throw new ConflictException("A document titled '" + title + "' already exists in this location");
        }
        return folder;
    }

    private ProjectDoc insertDoc(String projectId, String folderId, String title, String docId, Staged staged,
                                 ProjectActor actor) {
        DocFolder folder = requireCreatable(projectId, folderId, title);
        Project project = projectRepository.findById(projectId)
                .orElseThrow(() -> new EntityNotFoundException("Project not found"));

        ProjectDoc doc = new ProjectDoc();
        doc.setId(docId);
        doc.setProject(project);
        doc.setFolder(folder);
        doc.setTitle(title);
        doc.setCreatedBy(actor.user());
        doc.setCreatedByLabel(actor.label());
        applyContent(doc, staged);
        applyEditor(doc, actor);

        doc.setSearchText(staged.text());
        // Persisted, not saved: the id is assigned (it names the storage object), which makes save() merge into a
        // copy that keeps neither the actor's user instance nor the transient search text.
        if (entityManager != null) {
            entityManager.persist(doc);
        } else {
            doc = projectDocRepository.save(doc);
        }

        if (DocumentVersionService.hasContent(staged.hash(), staged.size())) {
            recordVersion(doc, 1, staged, actor, SaveOptions.DEFAULT);
        }
        return doc;
    }

    /**
     * Loads a doc, asserting it belongs to {@code projectId}. Every path that reaches a doc by id goes
     * through here: without the project assertion a credential scoped to one project could reach
     * another project's docs simply by putting its own project id in the URL. A mismatch reads as 404
     * rather than 403 so ids can't be enumerated.
     */
    @Transactional(readOnly = true)
    public ProjectDoc getDoc(String projectId, String docId) {
        ProjectDoc doc = projectDocRepository.findByIdWithUsers(docId)
                .orElseThrow(() -> new EntityNotFoundException("Document not found: " + docId));
        if (!doc.getProject().getId().equals(projectId)) {
            throw new EntityNotFoundException("Document not found: " + docId);
        }
        return doc;
    }

    /**
     * Overwrites without a base hash: for in-process callers that replace the text on purpose (restoring a
     * version). A caller acting on text it read passes the hash it read.
     */
    public ProjectDoc updateDoc(String projectId, String docId, String content, ProjectActor actor) {
        return updateDoc(projectId, docId, content, actor, null, true);
    }

    /** Strict: the base hash is required (428 without it) and must be the current one (409 otherwise). */
    public ProjectDoc updateDoc(String projectId, String docId, String content, ProjectActor actor,
                                String baseContentHash) {
        return updateDoc(projectId, docId, content, actor, baseContentHash, false);
    }

    /**
     * The hash clients pass back as {@code baseContentHash}. A row that holds text is hashed from that text, which is
     * what a read serves: the release before cloud storage rewrites only the row's text, leaving a stored hash behind
     * that no longer describes it. A row without text (the row copy is off) has its stored hash.
     */
    public static String contentHash(ProjectDoc doc) {
        if (doc.getContent() == null && doc.getContentHash() != null) {
            return doc.getContentHash();
        }
        return DocumentContent.sha256Hex(doc.getContent() == null ? "" : doc.getContent());
    }

    /**
     * The doc's text, from the row when it holds it, else downloaded from storage and verified against its hash. A
     * missing or mismatching object throws; other text is never returned. Call it outside any transaction.
     */
    public String readContent(ProjectDoc doc) {
        String text = contentReader.read(doc);
        return text == null ? "" : text;
    }

    /** As {@link #readContent(ProjectDoc)} for one version. */
    public String readContent(DocVersion version) {
        String text = contentReader.read(version);
        return text == null ? "" : text;
    }

    /**
     * For a list of search hits: a doc whose text cannot be read shows an empty snippet instead of failing the whole
     * list. The reason is logged (the doc id, never its text).
     */
    public String readContentOrEmpty(ProjectDoc doc) {
        try {
            return readContent(doc);
        } catch (RuntimeException e) {
            LOG.warn("Project doc {} text is unavailable ({}); continuing without it", doc.getId(),
                    e.getClass().getSimpleName());
            return "";
        }
    }

    /**
     * {@code allowMissingBase} is the transition for clients that predate the base hash (COND-145): a missing
     * base is accepted and the write wins, but a wrong one is still a 409.
     */
    public ProjectDoc updateDoc(String projectId, String docId, String content, ProjectActor actor,
                                String baseContentHash, boolean allowMissingBase) {
        return updateDoc(projectId, docId, content, actor, baseContentHash, allowMissingBase, SaveOptions.DEFAULT);
    }

    /**
     * Saves {@code content} as the doc's new text and records a version. Not transactional itself: a refused save
     * (428, 409) is decided from a first read and uploads nothing; otherwise the text goes to storage as a hash-named
     * object, then one short transaction locks the row, checks the base hash again, and points the doc and its new
     * version at the object. A save whose text equals the current text changes nothing and adds no version. When the
     * transaction fails the object is an orphan and is deleted if no row points at it.
     */
    public ProjectDoc updateDoc(String projectId, String docId, String content, ProjectActor actor,
                                String baseContentHash, boolean allowMissingBase, SaveOptions options) {
        return save(projectId, docId, content, actor, baseContentHash, allowMissingBase, options).doc();
    }

    /** As {@link #updateDoc(String, String, String, ProjectActor, String, boolean, SaveOptions)}, naming the version the save wrote. */
    public Saved save(String projectId, String docId, String content, ProjectActor actor,
                      String baseContentHash, boolean allowMissingBase, SaveOptions options) {
        ProjectDoc current = getDoc(projectId, docId);
        requireBase(current, baseContentHash, allowMissingBase);

        // Signed image URLs never reach storage or the database: a client that read this doc got freshly signed
        // URLs back, and writing those through verbatim would store links that expire in minutes.
        String stored = textOf(DocImageMarkers.normalize(content));
        String hash = DocumentContent.sha256Hex(stored);
        if (options.duringCommit() == null && hash.equals(contentHash(current))) {
            return new Saved(current, null, false);
        }
        Staged staged = stage(projectId, docId, stored);
        return inTransaction(() -> commitUpdate(projectId, docId, staged, actor, baseContentHash,
                allowMissingBase, options));
    }

    private Saved commitUpdate(String projectId, String docId, Staged staged, ProjectActor actor,
                                    String baseContentHash, boolean allowMissingBase, SaveOptions options) {
        // Lock the row first so concurrent updates run one after the other and the hash check sees the current text.
        projectDocRepository.lockById(docId);
        ProjectDoc doc = getDoc(projectId, docId);
        if (entityManager != null) {
            entityManager.refresh(doc);
        }
        requireBase(doc, baseContentHash, allowMissingBase);
        if (options.duringCommit() != null) {
            options.duringCommit().run();
        }
        if (staged.hash().equals(contentHash(doc))) {
            return new Saved(doc, null, false);
        }

        applyContent(doc, staged);
        doc.setSearchText(staged.text());
        applyEditor(doc, actor);
        projectDocRepository.save(doc);

        DocVersion recorded = null;
        if (DocumentVersionService.hasContent(staged.hash(), staged.size())) {
            int nextVersion = docVersionRepository.findTopByDocIdOrderByVersionNumberDesc(docId)
                    .map(v -> v.getVersionNumber() + 1)
                    .orElse(1);
            recorded = recordVersion(doc, nextVersion, staged, actor, options);
        }

        // Open comments follow their text to its new place, or are orphaned / flagged stale (CommentAnchorService).
        if (options.reanchor()) {
            commentAnchorService.reanchor(
                    new CommentTarget.ProjectDoc(docId), staged.text(), staged.hash(), "text/markdown");
        }
        return new Saved(doc, recorded, true);
    }

    private void requireBase(ProjectDoc doc, String baseContentHash, boolean allowMissingBase) {
        boolean missingBase = baseContentHash == null || baseContentHash.isBlank();
        if (missingBase && !allowMissingBase) {
            throw new PreconditionRequiredException(
                    "This doc already exists, so nothing was saved. Update your Conductor client (CLI 0.73.0 or "
                            + "later), or read the doc and send its contentHash as baseContentHash.");
        }
        String currentHash = contentHash(doc);
        if (!missingBase && !baseContentHash.equalsIgnoreCase(currentHash)) {
            throw new DocumentConflictException(
                    "Document changed since you read it — read it again before writing.", currentHash);
        }
    }

    /**
     * Flips a single GFM task list item in place so a reader can tick a checkbox without entering the
     * editor. The flip is a save like any other: it records a version (source web or agent, by how the caller
     * authenticated). Comments are not re-anchored, because {@code [ ]} and {@code [x]} are the same width, so no
     * line moves and every existing line anchor still points where it did.
     *
     * <p>Taking a line number rather than the whole document keeps the lost-update race away from the full-content
     * PUT: the flip is made on the text as it is when the row is locked. The text is read first (outside any
     * transaction, as it may come from storage), and the save names the hash it read; when another save got in
     * between, the flip is redone on the new text, a few times, before it gives up with a conflict.
     */
    public ProjectDoc setTaskState(String projectId, String docId, int lineNumber, boolean checked, ProjectActor actor) {
        for (int attempt = 1; ; attempt++) {
            ProjectDoc doc = getDoc(projectId, docId);
            String content = readContent(doc);
            String updated = withTaskState(content, lineNumber, checked);
            try {
                return updateDoc(projectId, docId, updated, actor, contentHash(doc), false,
                        new SaveOptions(null, null, null, false));
            } catch (DocumentConflictException e) {
                if (attempt >= TASK_TOGGLE_ATTEMPTS) {
                    throw new ConflictException("The document keeps changing — try ticking the box again");
                }
            }
        }
    }

    private static String withTaskState(String content, int lineNumber, boolean checked) {
        // Two-arg split: the 1-arg form drops trailing empty strings, which would silently eat the
        // document's trailing newline on every single toggle.
        String[] lines = content.split("\n", -1);

        if (lineNumber < 1 || lineNumber > lines.length) {
            throw new BusinessException("Line " + lineNumber + " is out of range for this document");
        }

        String line = lines[lineNumber - 1];
        Matcher matcher = TASK_LIST_ITEM.matcher(line);
        if (!matcher.find()) {
            throw new ConflictException(
                    "Line " + lineNumber + " is no longer a task list item — the document has changed");
        }

        // group(1) ends just before the state character, so the remainder of the line (starting at the
        // closing bracket, and including any trailing \r on CRLF content) is everything after it.
        lines[lineNumber - 1] =
                matcher.group(1) + (checked ? "x" : " ") + line.substring(matcher.end(1) + 1);
        return String.join("\n", lines);
    }

    // --- storage ---

    private static String textOf(String content) {
        return content == null ? "" : content;
    }

    private static String storagePathFor(String projectId, String docId, String hash) {
        return projectId + "/docs/" + docId + "/" + hash;
    }

    /** Hashes {@code text} and uploads it as an immutable object named by the hash, outside any transaction of ours. */
    private Staged stage(String projectId, String docId, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        String hash = DocumentContent.sha256HexOf(bytes);
        String path = storagePathFor(projectId, docId, hash);
        storageService.uploadIfAbsent(path, bytes, "text/markdown");
        return new Staged(text, hash, bytes.length, path);
    }

    /** Points the doc at the staged object; the row keeps the text too only while the row copy is on. */
    private void applyContent(ProjectDoc doc, Staged staged) {
        doc.setContent(rowCopyEnabled ? staged.text() : null);
        doc.setContentHash(staged.hash());
        doc.setStoragePath(staged.storagePath());
        doc.setSizeBytes(staged.size());
    }

    private DocVersion recordVersion(ProjectDoc doc, int number, Staged staged, ProjectActor actor,
                                     SaveOptions options) {
        DocVersion version = new DocVersion();
        version.setDoc(doc);
        version.setVersionNumber(number);
        version.setContent(rowCopyEnabled ? staged.text() : null);
        version.setContentHash(staged.hash());
        version.setStoragePath(staged.storagePath());
        version.setSizeBytes(staged.size());
        String credentialSource = DocumentVersionService.sourceFor(projectSecurityService.credentialType());
        // A restore by an agent's credential stays "agent" so History shows who really did it (restoredFrom says restore).
        boolean agentRestore = DocumentVersionService.RESTORE.equals(options.source())
                && DocumentVersionService.AGENT.equals(credentialSource);
        version.setSource(options.source() != null && !agentRestore ? options.source() : credentialSource);
        version.setRestoredFrom(options.restoredFrom());
        version.setAuthor(actor.user());
        // A key's name labels what it saved: beside its owner for a user key, alone for a project key.
        String keyName = projectSecurityService.credentialName();
        version.setAuthorLabel(keyName != null ? keyName : actor.label());
        return docVersionRepository.save(version);
    }

    /*
     * shortcut: a failed or conflicting save leaves the object it uploaded in storage; objects are immutable and named
     * by their content, and deleting one races an identical save that points a row at it (a missing object reads as
     * 503 once rows hold no text). Upgrade to a Cloud Scheduler sweep (live = any doc or version storage_path, with a
     * grace window) when orphans show up in bucket size.
     */

    private <T> T inTransaction(Supplier<T> step) {
        return tx == null ? step.get() : tx.execute(status -> step.get());
    }

    /**
     * Renames and/or moves a document as one operation.
     *
     * <p>Deliberately a single transactional method rather than a rename call followed by a move call.
     * Sequenced separately, the rename checks its new title against the <em>source</em> folder — which
     * is not where the document is going, so it can reject a title that is free at the destination —
     * and a conflict on the second call leaves the document renamed but unmoved.
     *
     * @param newTitle      new title, or null to keep the current one
     * @param targetFolderId destination folder, or null for the project root
     * @param moveRequested  whether {@code targetFolderId} is meaningful; false leaves the document
     *                       where it is. The caller decides this, because "no folder given" and "move
     *                       to root" are the same payload once the generated models drop the
     *                       distinction between an absent and a null field.
     */
    @Transactional
    public ProjectDoc relocate(String projectId, String docId, String newTitle,
                               String targetFolderId, boolean moveRequested) {
        ProjectDoc doc = getDoc(projectId, docId);

        String title = newTitle != null ? newTitle : doc.getTitle();
        String currentFolderId = doc.getFolder() != null ? doc.getFolder().getId() : null;
        String destinationFolderId = moveRequested ? targetFolderId : currentFolderId;

        DocFolder destination = destinationFolderId == null
                ? null
                : docFolderService.getFolder(projectId, destinationFolderId);

        // Checked against the destination, and excluding this doc so a no-op rename doesn't collide
        // with itself.
        boolean titleConflict = destinationFolderId == null
                ? projectDocRepository.existsByProjectIdAndFolderIsNullAndTitleAndIdNotAndDeletedAtIsNull(projectId, title, docId)
                : projectDocRepository.existsByProjectIdAndFolderIdAndTitleAndIdNotAndDeletedAtIsNull(projectId, destinationFolderId, title, docId);

        if (titleConflict) {
            throw new ConflictException(
                    "A document titled '" + title + "' already exists in the target location");
        }

        doc.setTitle(title);
        doc.setFolder(destination);
        return projectDocRepository.save(doc);
    }

    /**
     * Moves the doc to the Workspace trash (COND-161): the row, its versions, comments and stored objects stay, and only
     * {@code deleted_at} is stamped, which every read path excludes. Nothing is removed until a purge does it.
     */
    @Transactional
    public void deleteDoc(String projectId, String docId, ProjectActor actor) {
        getDoc(projectId, docId);
        // A key's name labels what it deleted, as it labels what it saved (see recordVersion).
        String keyName = projectSecurityService.credentialName();
        // An UPDATE of the three trash columns alone: saving the loaded entity would revert a concurrent edit.
        int trashed = projectDocRepository.trash(docId, OffsetDateTime.now(), actor.user(),
                keyName != null ? keyName : actor.label());
        if (trashed == 0) {
            throw new EntityNotFoundException("Document not found: " + docId);
        }
    }

    /** A project's trashed docs, newest first. */
    @Transactional(readOnly = true)
    public List<ProjectDoc> getTrashedDocs(String projectId) {
        return projectDocRepository.findTrashedByProjectId(projectId);
    }

    /**
     * Takes a doc out of the trash: back in its folder (the root when the folder is gone), under its old title or, when
     * a live doc has taken it, "{title} (restored)", then "(restored 2)" and so on. Not a save: no version is added and
     * the text is not touched.
     */
    @Transactional
    public ProjectDoc restoreDoc(String projectId, String docId) {
        ProjectDoc doc = projectDocRepository.findTrashedById(docId)
                .filter(d -> d.getProject().getId().equals(projectId))
                .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + docId));
        // Concurrent restores are idempotent: the entity is already managed, so lockById does not refresh it.
        // The lock comes first: a purge holding it deletes the row, and then there is nothing to restore.
        projectDocRepository.lockById(docId)
                .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + docId));

        String folderId = doc.getFolder() != null ? doc.getFolder().getId() : null;
        doc.setTitle(freeTitle(projectId, folderId, doc.getTitle(), docId));
        doc.setDeletedAt(null);
        doc.setDeletedBy(null);
        doc.setDeletedByLabel(null);
        return projectDocRepository.save(doc);
    }

    private String freeTitle(String projectId, String folderId, String title, String docId) {
        if (!titleTaken(projectId, folderId, title, docId)) {
            return title;
        }
        // Leaves room for the suffix inside the 255-character title column.
        String base = title.length() > MAX_TITLE_BEFORE_SUFFIX ? title.substring(0, MAX_TITLE_BEFORE_SUFFIX) : title;
        String candidate = base + " (restored)";
        for (int n = 2; titleTaken(projectId, folderId, candidate, docId); n++) {
            candidate = base + " (restored " + n + ")";
        }
        return candidate;
    }

    private boolean titleTaken(String projectId, String folderId, String title, String docId) {
        return folderId == null
                ? projectDocRepository.existsByProjectIdAndFolderIsNullAndTitleAndIdNotAndDeletedAtIsNull(projectId, title, docId)
                : projectDocRepository.existsByProjectIdAndFolderIdAndTitleAndIdNotAndDeletedAtIsNull(projectId, folderId, title, docId);
    }

    /** @param limit caps the ranked result set at the query level -- callers pass whatever they intend
     *                to actually use (the REST endpoint's own page size, or an agent tool's already-
     *                clamped {@code limit} argument) rather than fetching everything and truncating after. */
    @Transactional(readOnly = true)
    public List<ProjectDoc> searchDocs(String projectId, String query, int limit) {
        return projectDocRepository.searchByProjectIdAndQuery(projectId, query, limit);
    }

    /**
     * Best-effort snippet around the first case-insensitive hit of {@code query} in {@code content},
     * falling back to a leading clip when there's no hit. Shared by {@code
     * ProjectDocsController#searchProjectDocs} (REST) and the coordinator's {@code search_project_docs}
     * tool (machine) -- both already rank-order docs via {@link #searchDocs}, so this only picks WHERE
     * within each doc's content to cut the snippet.
     *
     * <p>Runs {@link DocImageMarkers#summarize} on {@code content} itself rather than asking callers to
     * do it first. A snippet is prose shown as-is (to a human in search results, or to a model via a
     * tool result) and a raw {@code conductor-image:} storage-path marker has no business surfacing in
     * either -- see {@link DocImageMarkers}'s javadoc. Leaving that to the caller is how the coordinator
     * tool came to leak markers into a model's context in the first place while the REST path didn't:
     * both call sites wrapped this identically, so the wrapping belongs here, where it can't be
     * forgotten by the next caller.
     */
    public static String extractSnippet(String rawContent, String query) {
        String content = DocImageMarkers.summarize(rawContent);
        if (content == null || content.isBlank()) {
            return "";
        }
        int index = content.toLowerCase().indexOf(query.toLowerCase());
        if (index < 0) {
            return content.length() > 200 ? content.substring(0, 200) : content;
        }
        int start = Math.max(0, index - 50);
        int end = Math.min(content.length(), index + query.length() + 150);
        return content.substring(start, end);
    }

    /** Records who last touched the doc — a user, or a machine actor's label. */
    private void applyEditor(ProjectDoc doc, ProjectActor actor) {
        doc.setUpdatedBy(actor.user());
        doc.setUpdatedByLabel(actor.label());
    }
}
