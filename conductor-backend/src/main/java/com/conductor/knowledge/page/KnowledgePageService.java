package com.conductor.knowledge.page;

import com.conductor.exception.BusinessException;
import com.conductor.knowledge.Actor;
import com.conductor.knowledge.KnowledgeCurationPaths;
import com.conductor.knowledge.KnowledgeSourceRepository;
import com.conductor.knowledge.domain.KnowledgeDomain;
import com.conductor.knowledge.domain.KnowledgeDomainRepository;
import com.conductor.knowledge.domain.KnowledgeDomainState;
import com.conductor.knowledge.domain.KnowledgeDomainTemplates;
import com.conductor.service.DocumentContent;
import com.conductor.service.DocumentContentCorruptException;
import com.conductor.service.DocumentContentMissingException;
import com.conductor.service.DocumentContentReader;
import com.conductor.service.DocumentVersionService;
import com.conductor.service.StorageService;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Read/write path for the wiki bundle: page path normalization, optimistic-concurrency batch writes
 * with revision history + link-graph maintenance, and the two virtual pages ({@code index.md},
 * {@code log.md}) an LLM librarian reads to orient itself. Auth is out of scope in this phase --
 * controllers (Phase 2) check project membership before calling in.
 */
@Service
public class KnowledgePageService {

    private static final Logger log = LoggerFactory.getLogger(KnowledgePageService.class);

    static final String VIRTUAL_INDEX = "index.md";
    static final String VIRTUAL_LOG = "log.md";
    private static final int MAX_PATH_LENGTH = 512;
    private static final int LOG_REVISION_LIMIT = 100;
    private static final int MAX_REASON_LENGTH = 2000;
    /** Mirrors {@code KnowledgeWorkflowProvisioner#SCHEMA_PAGE_PATH} -- the root {@code _schema.md} filename,
     *  also valid as a domain-relative filename ({@code <slug>/_schema.md}). */
    private static final String SCHEMA_FILE_NAME = "_schema.md";
    /** Same classpath resources {@code KnowledgeWorkflowProvisioner} seeds from -- used here only to
     *  self-heal a missing curation page at dismiss time (see {@link #dismissPage}). */
    private static final String CURATION_RESOURCE = "/knowledge/_curation.md";
    private static final String DOMAIN_CURATION_SKELETON_RESOURCE = "/knowledge/domains/_curation-skeleton.md";

    private static final Pattern PATH_PATTERN = Pattern.compile("^[a-z0-9_][a-z0-9_/.-]*\\.md$");
    private static final Pattern MARKDOWN_LINK = Pattern.compile("\\[[^\\]]*]\\(([^)]+)\\)");
    private static final Pattern URI_SCHEME = Pattern.compile("^[a-zA-Z][a-zA-Z0-9+.-]*://");
    private static final Pattern DO_NOT_FILE_HEADING = Pattern.compile("(?m)^## Do-not-file rules\\s*$");
    private static final Pattern HEADING_LINE = Pattern.compile("(?m)^## ");

    private final KnowledgePageRepository pageRepository;
    private final KnowledgePageRevisionRepository revisionRepository;
    private final KnowledgeLinkRepository linkRepository;
    private final KnowledgeSourceRepository sourceRepository;
    private final KnowledgeDomainRepository domainRepository;
    private final FrontmatterParser frontmatterParser;
    private final ObjectMapper objectMapper;
    private final StorageService storageService;
    /** Runs the database step of a write; null only in plain unit tests, where the step runs directly. */
    private final TransactionTemplate tx;
    /** Also keep each page's and revision's text in its row (see {@code conductor.knowledge.row-copy.enabled}). */
    private final boolean rowCopyEnabled;

    public KnowledgePageService(KnowledgePageRepository pageRepository,
                                KnowledgePageRevisionRepository revisionRepository,
                                KnowledgeLinkRepository linkRepository,
                                KnowledgeSourceRepository sourceRepository,
                                KnowledgeDomainRepository domainRepository,
                                FrontmatterParser frontmatterParser,
                                ObjectMapper objectMapper,
                                StorageService storageService,
                                PlatformTransactionManager transactionManager,
                                @Value("${conductor.knowledge.row-copy.enabled:true}") boolean rowCopyEnabled) {
        this.pageRepository = pageRepository;
        this.revisionRepository = revisionRepository;
        this.linkRepository = linkRepository;
        this.sourceRepository = sourceRepository;
        this.domainRepository = domainRepository;
        this.frontmatterParser = frontmatterParser;
        this.objectMapper = objectMapper;
        this.storageService = storageService;
        this.tx = transactionManager == null ? null : new TransactionTemplate(transactionManager);
        this.rowCopyEnabled = rowCopyEnabled;
    }

    /**
     * A write that's been validated and concurrency-checked, ready to apply. {@code current} is the
     * pre-write row (possibly a soft-deleted tombstone, possibly absent). {@code create} distinguishes
     * a fresh row (or resurrecting a tombstone) from a version-bump update, for revision change-kind.
     */
    private record Prepared(String path, KnowledgePage current, FrontmatterParser.Parsed parsed, boolean delete, boolean create) {
    }

    /**
     * The rendered page of one upsert, hashed and (unless it changes nothing) already in storage when the batch
     * transaction starts. {@code storagePath} is null when the content equals the current version's.
     */
    private record Staged(String pageId, String canonical, String hash, long size, String storagePath) {
    }

    /**
     * Applies every write in {@code writes} atomically: any optimistic-concurrency conflict across the
     * whole batch aborts the entire batch (nothing written) with a {@link KnowledgeConflictException}
     * carrying every conflicting path. On success, rebuilds each written page's outgoing links, re-resolves
     * dangling links that now point at a newly-live path, and (if {@code sourceIds} is non-empty) marks
     * those ingestion sources PROCESSED in the same transaction -- so a crash never leaves a source
     * re-processed or a write silently lost.
     *
     * <p>Concurrency rules per write: a live page requires a matching {@code baseVersion} (null or stale
     * is a conflict). A path with no page, or only a soft-deleted tombstone, is "creatable" with
     * {@code baseVersion == null}; supplying a {@code baseVersion} against either is a conflict (the
     * page the caller thinks they're updating has vanished). Deletes require an exact {@code baseVersion}
     * match against a live page.
     *
     * <p>An upsert whose rendered page equals the live page's records nothing: no version, no revision
     * (the {@code baseVersion} is still checked, and the current version is returned).
     *
     * <p>Page text goes to cloud storage as a hash-named object <em>before</em> the transaction opens, so no
     * storage call holds a connection. When the transaction then conflicts or fails the object is an orphan and is
     * left in storage: objects are immutable and named by their content, and deleting one races an identical write
     * that points a row at it (a missing object reads as 503 once rows hold no text).
     * shortcut: a failed or conflicting commit, a crash between upload and commit, or a caller's outer transaction
     * rolling back after this returns, leaves an orphan object; upgrade to a Cloud Scheduler sweep (live = any page or revision
     * storage_path, with a grace window) when orphans show up in bucket size.
     *
     * <p>{@code writes} may be empty while {@code sourceIds} and/or {@code skipped} are not: that's the
     * librarian settling a batch it read in full without a page-worthy change from every source in it --
     * {@code sourceIds} marks its filed sources PROCESSED, {@code skipped} marks its declined sources
     * SKIPPED with the librarian's reason, so neither rots through the stale-processing sweep into DEAD.
     * A source id must belong to exactly one of the two lists -- appearing in both throws a
     * {@link BusinessException}, since {@code markProcessed} runs first and a silent PROCESSED win would
     * drop the skip reason with no signal. A {@code skipped} entry with a blank/null {@code reason} or
     * {@code sourceId} throws for the same reason: the reason is the entire point of a skip. A
     * {@code skipped} entry referencing a source outside this batch, or one that already settled
     * (PROCESSED/DEAD), is left to {@link KnowledgeSourceRepository#markSkipped}'s own guard to silently
     * no-op -- aborting an otherwise-good batch over one rotted id is strictly worse.
     */
    public List<PageWriteResult> batchWrite(String projectId, List<PageWrite> writes, List<String> sourceIds,
                                            List<SkippedSource> skipped, Actor actor) {
        return batchWrite(projectId, writes, sourceIds, skipped, actor, null);
    }

    /**
     * As above, recording {@code stamp} on each revision written: who saved (a user id and/or a label) and how it
     * arrived. Null stamps the revision from {@code actor} alone, as callers without a request credential always did.
     */
    public List<PageWriteResult> batchWrite(String projectId, List<PageWrite> writes, List<String> sourceIds,
                                            List<SkippedSource> skipped, Actor actor, DocumentVersionService.Stamp stamp) {
        List<SkippedSource> normalizedSkips = validateAndNormalizeSkips(sourceIds, skipped);

        if (writes == null || writes.isEmpty()) {
            return inTransaction(() -> {
                markSources(projectId, sourceIds, normalizedSkips);
                return List.<PageWriteResult>of();
            });
        }

        // A batch that would conflict uploads nothing: this read-only pass throws before any storage write.
        Map<String, Staged> staged = stage(projectId, classify(projectId, writes));
        DocumentVersionService.Stamp recorded = stamp != null ? stamp : stampOf(actor);
        return inTransaction(() -> applyBatch(projectId, writes, sourceIds, normalizedSkips, actor, recorded, staged));
    }

    private List<PageWriteResult> applyBatch(String projectId, List<PageWrite> writes, List<String> sourceIds,
                                             List<SkippedSource> skipped, Actor actor,
                                             DocumentVersionService.Stamp stamp, Map<String, Staged> staged) {
        List<Prepared> prepared = classify(projectId, writes);
        Map<String, Object> actorMap = toMap(actor);
        List<PageWriteResult> results = new ArrayList<>();
        for (Prepared p : prepared) {
            results.add(p.delete() ? applyDelete(p, sourceIds, stamp, actorMap)
                    : applyUpsert(projectId, p, staged.get(p.path()), sourceIds, stamp, actorMap));
        }
        markSources(projectId, sourceIds, skipped);
        return results;
    }

    /** Validates every write and checks it against the current rows; throws one conflict listing every clash. */
    private List<Prepared> classify(String projectId, List<PageWrite> writes) {
        List<Prepared> prepared = new ArrayList<>();
        List<KnowledgeConflictException.Conflict> conflicts = new ArrayList<>();
        Set<String> seenPaths = new HashSet<>();

        for (PageWrite write : writes) {
            String path = normalizePath(write.path());
            if (!seenPaths.add(path)) {
                throw new BusinessException("Duplicate path in batch: " + path);
            }
            KnowledgePage current = pageRepository.findByProjectIdAndPath(projectId, path).orElse(null);

            if (write.delete()) {
                boolean ok = current != null && !current.isDeleted()
                        && write.baseVersion() != null && write.baseVersion() == current.getVersion();
                if (!ok) {
                    conflicts.add(conflictFor(path, current));
                    continue;
                }
                prepared.add(new Prepared(path, current, null, true, false));
                continue;
            }

            FrontmatterParser.Parsed parsed = frontmatterParser.parse(write.content());

            if (current == null || current.isDeleted()) {
                if (write.baseVersion() != null) {
                    conflicts.add(conflictFor(path, current));
                    continue;
                }
                prepared.add(new Prepared(path, current, parsed, false, true));
            } else {
                if (write.baseVersion() == null || write.baseVersion() != current.getVersion()) {
                    conflicts.add(conflictFor(path, current));
                    continue;
                }
                prepared.add(new Prepared(path, current, parsed, false, false));
            }
        }

        if (!conflicts.isEmpty()) {
            throw new KnowledgeConflictException(conflicts);
        }
        return prepared;
    }

    /** Renders, hashes and uploads each upsert that changes its page, outside any transaction of ours. */
    private Map<String, Staged> stage(String projectId, List<Prepared> prepared) {
        Map<String, Staged> staged = new HashMap<>();
        for (Prepared p : prepared) {
            if (p.delete()) {
                continue;
            }
            String canonical = frontmatterParser.render(p.parsed().frontmatter(), p.parsed().body());
            String hash = DocumentContent.sha256Hex(canonical);
            byte[] bytes = canonical.getBytes(StandardCharsets.UTF_8);
            String pageId = p.current() != null ? p.current().getId() : UUID.randomUUID().toString();
            boolean unchanged = !p.create() && hash.equals(p.current().getContentHash());
            String storagePath = unchanged ? null : storagePathFor(projectId, pageId, hash);
            if (storagePath != null) {
                storageService.uploadIfAbsent(storagePath, bytes, "text/markdown");
            }
            staged.put(p.path(), new Staged(pageId, canonical, hash, bytes.length, storagePath));
        }
        return staged;
    }

    private static String storagePathFor(String projectId, String pageId, String hash) {
        return projectId + "/knowledge/" + pageId + "/" + hash;
    }

    private <T> T inTransaction(Supplier<T> step) {
        return tx == null ? step.get() : tx.execute(status -> step.get());
    }

    /**
     * Four-arg overload for callers that only ever settle a batch via {@code sourceIds} -- the system
     * seeds ({@code KnowledgeWorkflowProvisioner}, {@code KnowledgeDomainService}) that write classpath
     * template pages and never skip an ingestion source. Equivalent to passing an empty {@code skipped}.
     */
    public List<PageWriteResult> batchWrite(String projectId, List<PageWrite> writes, List<String> sourceIds, Actor actor) {
        return batchWrite(projectId, writes, sourceIds, List.of(), actor);
    }

    /** Result of {@link #dismissPage}: the dismissed page's new (tombstone) version, and the curation
     *  page the reason was recorded on plus its new version. */
    public record DismissResult(String path, int version, String curationPath, int curationVersion) {
    }

    /**
     * "Not worth filing": soft-deletes {@code path} and, in the same {@link #batchWrite} call, appends a
     * dated rule recording {@code reason} to the {@code _curation.md} page that governs it ({@link
     * KnowledgeCurationPaths#forPage}) -- the page the librarian reads before every batch, so the same
     * class of source isn't refiled next time. One endpoint/method rather than two client-side {@code
     * batchWrite} calls, because the two halves must not come apart: a deleted page with no recorded
     * reason is one the librarian will cheerfully recreate from the next similar source. This still
     * produces two revisions (one per page, each with its own version lineage) -- that is correct and
     * unavoidable, never "simplify" it to a single revision row; what atomicity buys is a shared
     * actor/timestamp and no half-states, not fewer revisions.
     *
     * <p>The curation page is self-healed if missing: a project that predates curation seeding (or whose
     * seed failed) still gets a rule recorded, built from the same classpath template {@code
     * KnowledgeWorkflowProvisioner} seeds from ({@link #CURATION_RESOURCE} at root, {@link
     * #DOMAIN_CURATION_SKELETON_RESOURCE} rendered via {@link KnowledgeDomainTemplates} per domain).
     *
     * <p><b>Conflict handling: no retry, deliberately.</b> The curation page's version is read inside
     * this same transaction, with nothing awaited between that read and the write -- the identical
     * read-then-write-in-one-transaction window every {@link #batchWrite} caller already accepts ({@code
     * knowledge_pages.version} is app-managed, not a JPA {@code @Version}, so nothing would detect a
     * concurrent writer between the read and the write regardless of how this method is structured). A
     * retry loop here would need {@code REQUIRES_NEW} to escape this method's rollback-marked
     * transaction after a conflict, which breaks the atomicity this endpoint exists for. So the only
     * realistic 409 is the caller's own stale {@code baseVersion} on {@code path} -- the curation page
     * conflicting too would require a second human dismissing into the very same area in the very same
     * instant. The conflict is rethrown with a caller-friendly message (still carrying the original
     * {@code conflicts} extension) so the frontend needs no special-casing of which of the batch's two
     * writes actually lost the race.
     *
     * <p>Not itself transactional: the curation page's text may come from storage, and no download may hold a
     * connection. The two writes still commit together in {@link #batchWrite}'s transaction, and each is checked
     * against its {@code baseVersion} there.
     */
    public DismissResult dismissPage(String projectId, String path, Integer baseVersion, String reason,
                                     String dismissedByLabel, Actor actor) {
        return dismissPage(projectId, path, baseVersion, reason, dismissedByLabel, actor, null);
    }

    /** As above; {@code stamp} says who dismissed it, for the trash and History (null: stamped from {@code actor} alone). */
    public DismissResult dismissPage(String projectId, String path, Integer baseVersion, String reason,
                                     String dismissedByLabel, Actor actor, DocumentVersionService.Stamp stamp) {
        String normalizedPath = normalizePath(path);
        if (isPolicyPage(normalizedPath)) {
            throw new BusinessException("Policy pages are edited, not dismissed: " + normalizedPath);
        }
        String normalizedReason = normalizeReason("dismiss", reason);

        pageRepository.findByProjectIdAndPathAndDeletedFalse(projectId, normalizedPath)
                .orElseThrow(() -> new EntityNotFoundException("No live knowledge page at path: " + normalizedPath));

        List<KnowledgeDomain> activeDomains =
                domainRepository.findByProjectIdAndStateOrderBySlugAsc(projectId, KnowledgeDomainState.ACTIVE);
        String curationPath = KnowledgeCurationPaths.forPage(normalizedPath, activeDomains);

        KnowledgePage curationPage = pageRepository.findByProjectIdAndPathAndDeletedFalse(projectId, curationPath).orElse(null);
        Map<String, Object> curationFrontmatter;
        String curationBody;
        Integer curationBaseVersion;
        if (curationPage != null) {
            FrontmatterParser.Parsed stored = frontmatterParser.parse(renderedContent(curationPage));
            curationFrontmatter = stored.frontmatter();
            curationBody = stored.body();
            curationBaseVersion = curationPage.getVersion();
        } else {
            FrontmatterParser.Parsed templateParsed = frontmatterParser.parse(curationTemplateContent(curationPath, activeDomains));
            curationFrontmatter = templateParsed.frontmatter();
            curationBody = templateParsed.body();
            curationBaseVersion = null;
        }

        String ruleLine = buildDoNotFileRule(normalizedPath, normalizedReason, dismissedByLabel);
        String curationContent = frontmatterParser.render(curationFrontmatter, appendDoNotFileRule(curationBody, ruleLine));

        List<PageWrite> writes = List.of(
                new PageWrite(normalizedPath, null, baseVersion, true),
                new PageWrite(curationPath, curationContent, curationBaseVersion, false));

        List<PageWriteResult> results;
        try {
            results = batchWrite(projectId, writes, List.of(), List.of(), actor, stamp);
        } catch (KnowledgeConflictException e) {
            throw new KnowledgeConflictException(
                    "This page changed since you opened it — reload and try again.", e.conflicts());
        }

        PageWriteResult pageResult = results.get(0);
        PageWriteResult curationResult = results.get(1);
        return new DismissResult(pageResult.path(), pageResult.version(), curationResult.path(), curationResult.version());
    }

    /** True for the root {@code _curation.md}, any {@code <slug>/_curation.md}, the root {@code
     *  _schema.md}, or any {@code <slug>/_schema.md} -- {@link #dismissPage} rejects all of these:
     *  they're human/librarian-edited policy pages, not filed content, so "not worth filing" doesn't
     *  apply to them. */
    private boolean isPolicyPage(String normalizedPath) {
        return normalizedPath.equals(KnowledgeCurationPaths.ROOT)
                || normalizedPath.endsWith("/" + KnowledgeCurationPaths.FILE_NAME)
                || normalizedPath.equals(SCHEMA_FILE_NAME)
                || normalizedPath.endsWith("/" + SCHEMA_FILE_NAME);
    }

    /** The classpath template document for a missing curation page at {@code curationPath} -- the root
     *  resource verbatim, or the domain skeleton rendered for whichever active domain owns this prefix. */
    private String curationTemplateContent(String curationPath, List<KnowledgeDomain> activeDomains) {
        if (curationPath.equals(KnowledgeCurationPaths.ROOT)) {
            return readClasspathResource(CURATION_RESOURCE);
        }
        KnowledgeDomain domain = activeDomains.stream()
                .filter(d -> KnowledgeCurationPaths.forDomain(d).equals(curationPath))
                .findFirst()
                .orElseThrow(() -> new IllegalStateException(
                        "No active domain matches curation path: " + curationPath));
        return KnowledgeDomainTemplates.render(readClasspathResource(DOMAIN_CURATION_SKELETON_RESOURCE), domain);
    }

    private String readClasspathResource(String classpathPath) {
        try (InputStream in = getClass().getResourceAsStream(classpathPath)) {
            if (in == null) {
                throw new IllegalStateException("Missing classpath resource: " + classpathPath);
            }
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("Failed to read classpath resource: " + classpathPath, e);
        }
    }

    /** One dated, attributed do-not-file bullet, e.g. {@code - **2026-07-29** — `a/b.md` — reason —
     *  dismissed by Casey Liang}. Date is UTC -- a page has no timezone of its own. */
    private String buildDoNotFileRule(String path, String reason, String dismissedByLabel) {
        String date = LocalDate.now(ZoneOffset.UTC).toString();
        return "- **" + date + "** — `" + path + "` — " + reason + " — dismissed by " + dismissedByLabel;
    }

    /**
     * Appends {@code ruleLine} to the end of {@code body}'s {@code ## Do-not-file rules} section --
     * immediately before the next {@code ## } heading if there is one, otherwise at the end of the body
     * (true for every seeded curation page today, where that section is always last). Appends the
     * heading itself, freshly, if the section is missing entirely -- e.g. an operator deleted it from a
     * page they otherwise kept.
     */
    private String appendDoNotFileRule(String body, String ruleLine) {
        String content = body == null ? "" : body;
        Matcher heading = DO_NOT_FILE_HEADING.matcher(content);
        if (!heading.find()) {
            return content.stripTrailing() + "\n\n## Do-not-file rules\n\n" + ruleLine + "\n";
        }
        Matcher nextHeading = HEADING_LINE.matcher(content);
        if (nextHeading.find(heading.end())) {
            String before = content.substring(0, nextHeading.start()).stripTrailing();
            String after = content.substring(nextHeading.start());
            return before + "\n" + ruleLine + "\n\n" + after;
        }
        return content.stripTrailing() + "\n" + ruleLine + "\n";
    }

    /** Marks {@code sourceIds} PROCESSED and {@code skipped} SKIPPED -- called on both the empty-writes
     *  ack path and the normal write path, so a batch that is entirely skips with no page writes still
     *  settles its sources instead of silently marking nothing. */
    private void markSources(String projectId, List<String> sourceIds, List<SkippedSource> skipped) {
        if (sourceIds != null && !sourceIds.isEmpty()) {
            markSourcesProcessed(projectId, sourceIds);
        }
        if (skipped != null && !skipped.isEmpty()) {
            markSourcesSkipped(projectId, skipped);
        }
    }

    private void markSourcesProcessed(String projectId, List<String> sourceIds) {
        int updated = sourceRepository.markProcessed(projectId, sourceIds);
        if (updated < sourceIds.size()) {
            log.warn("markProcessed updated {}/{} sources for project {} -- the rest were already "
                    + "PROCESSED/DEAD or don't exist", updated, sourceIds.size(), projectId);
        }
    }

    /** Marks each distinct reason's id group SKIPPED in one statement -- {@link
     *  KnowledgeSourceRepository#markSkipped} takes one reason per id set, so a 10-source batch with a
     *  handful of distinct reasons is a handful of statements, not ten. Same short-count-is-fine posture
     *  as {@link #markSourcesProcessed}: a stale, duplicate, or already-settled id here just means fewer
     *  rows moved, not a failed batch. */
    private void markSourcesSkipped(String projectId, List<SkippedSource> skipped) {
        Map<String, List<String>> idsByReason = new LinkedHashMap<>();
        for (SkippedSource skip : skipped) {
            idsByReason.computeIfAbsent(skip.reason(), r -> new ArrayList<>()).add(skip.sourceId());
        }
        for (Map.Entry<String, List<String>> entry : idsByReason.entrySet()) {
            List<String> ids = entry.getValue();
            int updated = sourceRepository.markSkipped(projectId, ids, entry.getKey());
            if (updated < ids.size()) {
                log.warn("markSkipped updated {}/{} sources for project {} -- the rest were already "
                        + "PROCESSED/DEAD, don't exist, or weren't part of this batch", updated, ids.size(), projectId);
            }
        }
    }

    /**
     * Validates {@code skipped} against {@code sourceIds} and against itself, and normalizes every
     * surviving entry's reason. Strict failures (thrown as {@link BusinessException}, aborting the whole
     * batch before anything is written) are the ones a model can't safely recover from: a source id
     * claimed by both lists (a later {@code markProcessed} would silently win over {@code markSkipped}'s
     * guard, dropping the reason with no signal), or a skip with a blank/null {@code sourceId}/{@code
     * reason}. A duplicate id within {@code skipped} itself is permissive -- the first occurrence wins,
     * silently.
     */
    private List<SkippedSource> validateAndNormalizeSkips(List<String> sourceIds, List<SkippedSource> skipped) {
        if (skipped == null || skipped.isEmpty()) {
            return List.of();
        }
        Set<String> processedIds = sourceIds == null ? Set.of() : new HashSet<>(sourceIds);
        List<SkippedSource> normalized = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (SkippedSource skip : skipped) {
            if (skip.sourceId() == null || skip.sourceId().isBlank()) {
                throw new BusinessException("Every skipped entry requires a sourceId");
            }
            String sourceId = skip.sourceId();
            if (processedIds.contains(sourceId)) {
                throw new BusinessException("Source " + sourceId + " appears in both sourceIds and skipped -- "
                        + "a source is either filed (PROCESSED) or deliberately not filed (SKIPPED), never both");
            }
            if (!seen.add(sourceId)) {
                continue;
            }
            normalized.add(new SkippedSource(sourceId, normalizeReason("skipped entry for source " + sourceId, skip.reason())));
        }
        return normalized;
    }

    /**
     * Collapses whitespace and trims -- a reason is rendered as a single Markdown bullet (a skip
     * reason in the Inbox, a do-not-file rule on {@code _curation.md} for {@link #dismissPage}), and an
     * embedded newline/tab would break that -- then truncates to {@value #MAX_REASON_LENGTH} chars with
     * a warning (the backing column is TEXT so the DB won't complain, but a model or a human pasting
     * page-sized content into it poisons the UI). Throws on a blank reason: the reason is the entire
     * point of both callers. {@code context} identifies the caller in the exception message only (e.g.
     * {@code "skipped entry for source <id>"}, {@code "dismiss"}) -- shared verbatim by {@link
     * #validateAndNormalizeSkips} and {@link #dismissPage} rather than forked, since the shape is
     * identical.
     */
    private String normalizeReason(String context, String rawReason) {
        if (rawReason == null || rawReason.isBlank()) {
            throw new BusinessException(context + " requires a non-blank reason");
        }
        String normalized = rawReason.replaceAll("\\s+", " ").trim();
        if (normalized.length() > MAX_REASON_LENGTH) {
            log.warn("Reason for {} truncated from {} to {} characters", context, normalized.length(), MAX_REASON_LENGTH);
            normalized = normalized.substring(0, MAX_REASON_LENGTH);
        }
        return normalized;
    }

    private KnowledgeConflictException.Conflict conflictFor(String path, KnowledgePage current) {
        if (current == null || current.isDeleted()) {
            return new KnowledgeConflictException.Conflict(path, current == null ? 0 : current.getVersion(), null);
        }
        return new KnowledgeConflictException.Conflict(path, current.getVersion(), renderedContent(current));
    }

    private PageWriteResult applyUpsert(String projectId, Prepared p, Staged staged, List<String> sourceIds,
                                        DocumentVersionService.Stamp stamp, Map<String, Object> actorMap) {
        FrontmatterParser.Parsed parsed = p.parsed();
        String hash = staged.hash();

        if (!p.create() && hash.equals(p.current().getContentHash())) {
            return new PageWriteResult(p.path(), p.current().getVersion(), hash);
        }
        if (staged.storagePath() == null) {
            // Cannot happen: the same version of a page has the same content, so "unchanged" cannot flip under us.
            throw new IllegalStateException("Wiki page " + p.path() + " changed between staging and commit");
        }

        KnowledgePage page = p.current() != null ? p.current() : new KnowledgePage();
        if (p.current() == null) {
            page.setId(staged.pageId());
            page.setProjectId(projectId);
            page.setPath(p.path());
        }
        int newVersion = p.current() == null ? 1 : p.current().getVersion() + 1;
        page.setVersion(newVersion);
        page.setDeleted(false);
        page.setPageType(parsed.type());
        page.setTitle(parsed.title());
        page.setDescription(parsed.description());
        page.setFrontmatter(rowCopyEnabled ? parsed.frontmatter() : null);
        page.setBody(rowCopyEnabled ? parsed.body() : null);
        page.setContentHash(hash);
        page.setStoragePath(staged.storagePath());
        page.setSizeBytes(staged.size());
        page = pageRepository.save(page);
        // After save: a new page is merged into a managed copy, which does not carry transient fields. The search
        // index listener runs at flush and reads this when the row keeps no copy of the body.
        page.setSearchText(parsed.body());

        saveRevision(page, newVersion, rowCopyEnabled ? parsed.frontmatter() : null, rowCopyEnabled ? parsed.body() : null,
                hash, staged.storagePath(), staged.size(),
                p.create() ? KnowledgePageRevision.ChangeKind.CREATE : KnowledgePageRevision.ChangeKind.UPDATE,
                stamp, actorMap, sourceIds);

        rebuildLinks(projectId, page, parsed.body());
        linkRepository.resolveDangling(projectId, p.path(), page.getId());

        return new PageWriteResult(p.path(), newVersion, hash);
    }

    private PageWriteResult applyDelete(Prepared p, List<String> sourceIds, DocumentVersionService.Stamp stamp,
                                        Map<String, Object> actorMap) {
        KnowledgePage page = p.current();
        int newVersion = page.getVersion() + 1;
        page.setVersion(newVersion);
        // Both flags: deleted keeps every query that hides tombstones hiding it (and an older revision during a rolling
        // deploy); deleted_at puts it in the trash, which is also what frees its path for a new page.
        page.setDeleted(true);
        page.setDeletedAt(OffsetDateTime.now());
        page.setDeletedBy(stamp.authorId());
        page.setDeletedByLabel(stamp.authorLabel());
        page = pageRepository.save(page);

        saveRevision(page, newVersion, null, null, null, null, null, KnowledgePageRevision.ChangeKind.DELETE,
                stamp, actorMap, sourceIds);

        linkRepository.deleteByFromPageId(page.getId());
        linkRepository.unresolveLinksTo(page.getId());

        return new PageWriteResult(p.path(), newVersion, page.getContentHash());
    }

    // Deliberately takes sourceIds only, never skipped -- knowledge_revision_sources means "this source
    // fed this edit", and a skipped source fed nothing into the page it was reviewed alongside.
    private void saveRevision(KnowledgePage page, int version, Map<String, Object> frontmatter, String body, String hash,
                              String storagePath, Long size, KnowledgePageRevision.ChangeKind changeKind,
                              DocumentVersionService.Stamp stamp, Map<String, Object> actorMap, List<String> sourceIds) {
        KnowledgePageRevision revision = new KnowledgePageRevision();
        revision.setPage(page);
        revision.setVersion(version);
        revision.setFrontmatter(frontmatter);
        revision.setBody(body);
        revision.setContentHash(hash);
        revision.setStoragePath(storagePath);
        revision.setSizeBytes(size);
        revision.setChangeKind(changeKind);
        revision.setActor(actorMap);
        revision.setSource(stamp.source());
        revision.setRestoredFrom(stamp.restoredFrom());
        revision.setAuthorId(stamp.authorId());
        revision.setAuthorLabel(stamp.authorLabel());
        revision = revisionRepository.save(revision);

        if (sourceIds != null) {
            for (String sourceId : sourceIds) {
                revisionRepository.linkSource(revision.getId(), sourceId);
            }
        }
    }

    /**
     * The stamp of a write whose caller named no credential: a person editing in the app is "web", librarians,
     * workflows and agents are "agent". The label is the actor kind, and no author id is recorded, because an actor
     * id is not guaranteed to be a users row.
     */
    static DocumentVersionService.Stamp stampOf(Actor actor) {
        String source = actor != null && "user".equals(actor.kind()) ? DocumentVersionService.WEB : DocumentVersionService.AGENT;
        return new DocumentVersionService.Stamp(null, actor == null || actor.kind() == null ? "Conductor" : actor.kind(), source);
    }

    /** Deletes and re-extracts every outgoing link for a just-written page from its (new) body. */
    private void rebuildLinks(String projectId, KnowledgePage page, String body) {
        linkRepository.deleteByFromPageId(page.getId());
        for (String rawTarget : extractLinkTargets(body)) {
            String resolvedPath = resolveLinkTarget(page.getPath(), rawTarget);
            if (resolvedPath == null) {
                continue; // external link, or a relative target that escapes the bundle root
            }
            KnowledgeLink link = new KnowledgeLink();
            link.setProjectId(projectId);
            link.setFromPageId(page.getId());
            link.setToPath(resolvedPath);
            pageRepository.findByProjectIdAndPathAndDeletedFalse(projectId, resolvedPath)
                    .ifPresent(target -> link.setResolvedPageId(target.getId()));
            linkRepository.save(link);
        }
    }

    private List<String> extractLinkTargets(String body) {
        List<String> targets = new ArrayList<>();
        if (body == null) {
            return targets;
        }
        Matcher matcher = MARKDOWN_LINK.matcher(body);
        while (matcher.find()) {
            String raw = matcher.group(1).trim();
            int spaceIdx = raw.indexOf(' ');
            String target = spaceIdx > 0 ? raw.substring(0, spaceIdx) : raw;
            if (target.toLowerCase(Locale.ROOT).endsWith(".md") && !URI_SCHEME.matcher(target).find()) {
                targets.add(target);
            }
        }
        return targets;
    }

    /** Resolves a bundle-absolute ({@code /a/b.md}) or relative link target against the writing page's directory. */
    private String resolveLinkTarget(String fromPath, String rawTarget) {
        if (rawTarget.startsWith("/")) {
            return rawTarget.substring(1).toLowerCase(Locale.ROOT);
        }
        String dir = dirOf(fromPath);
        String combined = dir.isEmpty() ? rawTarget : dir + "/" + rawTarget;
        return collapseRelativeSegments(combined);
    }

    /** Collapses {@code .}/{@code ..} segments; returns null if the path would escape the bundle root. */
    private String collapseRelativeSegments(String path) {
        Deque<String> stack = new ArrayDeque<>();
        for (String segment : path.split("/")) {
            if (segment.isEmpty() || segment.equals(".")) {
                continue;
            }
            if (segment.equals("..")) {
                if (stack.isEmpty()) {
                    return null;
                }
                stack.removeLast();
            } else {
                stack.addLast(segment);
            }
        }
        return String.join("/", stack).toLowerCase(Locale.ROOT);
    }

    private String dirOf(String path) {
        int idx = path.lastIndexOf('/');
        return idx < 0 ? "" : path.substring(0, idx);
    }

    /**
     * Multi-get of full page content. {@code index.md}/{@code log.md} resolve to the generated virtual
     * pages instead of a stored row; unknown/deleted paths are silently omitted (multi-get semantics).
     * Not transactional: page text may come from storage, and a download must not hold a connection. A page
     * whose object is missing or does not match its hash fails the read; no other content is returned for it.
     */
    public List<PageView> getPages(String projectId, List<String> paths) {
        List<PageView> results = new ArrayList<>();
        List<String> realPaths = new ArrayList<>();
        boolean wantsIndex = false;
        boolean wantsLog = false;
        for (String raw : paths) {
            String p = normalizeForRead(raw);
            if (p == null || p.isEmpty()) {
                continue;
            }
            if (p.equals(VIRTUAL_INDEX)) {
                wantsIndex = true;
            } else if (p.equals(VIRTUAL_LOG)) {
                wantsLog = true;
            } else {
                realPaths.add(p);
            }
        }
        if (wantsIndex) {
            results.add(buildVirtualIndex(projectId));
        }
        if (wantsLog) {
            results.add(buildVirtualLog(projectId));
        }
        if (!realPaths.isEmpty()) {
            List<KnowledgePage> pages = pageRepository.findByProjectIdAndPathInAndDeletedFalse(projectId, realPaths);
            List<CompletableFuture<PageView>> views = pages.stream()
                    .map(page -> CompletableFuture.supplyAsync(() -> toPageViewBounded(page), PARALLEL))
                    .toList();
            for (CompletableFuture<PageView> view : views) {
                results.add(joinUnwrapped(view));
            }
        }
        return results;
    }

    private static final Executor PARALLEL = Executors.newVirtualThreadPerTaskExecutor();
    /** Most page downloads going at once across all multi-get requests, so a long {@code paths} list cannot flood storage. */
    private static final int MAX_CONCURRENT_DOWNLOADS = 8;
    private static final java.util.concurrent.Semaphore DOWNLOAD_SLOTS =
            new java.util.concurrent.Semaphore(MAX_CONCURRENT_DOWNLOADS);

    private PageView toPageViewBounded(KnowledgePage page) {
        DOWNLOAD_SLOTS.acquireUninterruptibly();
        try {
            return toPageView(page);
        } finally {
            DOWNLOAD_SLOTS.release();
        }
    }

    private static <T> T joinUnwrapped(CompletableFuture<T> future) {
        try {
            return future.join();
        } catch (java.util.concurrent.CompletionException e) {
            throw e.getCause() instanceof RuntimeException r ? r : e;
        }
    }

    /**
     * The page as one rendered document. A row that still holds its text answers from the row (a page written
     * before cloud storage, or while the row copy is on); otherwise the hash-named object is downloaded and must
     * hash to the row's hash.
     */
    private String renderedContent(KnowledgePage page) {
        return renderedContent(page.getId(), page.getFrontmatter(), page.getBody(), page.getStoragePath(), page.getContentHash());
    }

    /** As {@link #renderedContent(KnowledgePage)} for any row (page or revision) that holds the same text fields. */
    private String renderedContent(String rowId, Map<String, Object> frontmatter, String body, String path, String expected) {
        if (frontmatter != null && (body != null || (path == null && expected == null))) {
            // A frontmatter-only row (no body, no object, no hash) renders as its frontmatter alone; a row that lost
            // its object pointer but kept a hash still fails as missing.
            return frontmatterParser.render(frontmatter, body == null ? "" : body);
        }
        if (path == null || expected == null || !path.endsWith("/" + expected)) {
            throw new DocumentContentMissingException(rowId, path, null);
        }
        byte[] bytes;
        try {
            bytes = storageService.download(path);
        } catch (RuntimeException e) {
            if (!DocumentContentReader.isNotFound(e)) {
                throw e;
            }
            log.error("Wiki row {} points at {} but the object is missing", rowId, path);
            throw new DocumentContentMissingException(rowId, path, e);
        }
        String actual = DocumentContent.sha256HexOf(bytes);
        if (!actual.equals(expected)) {
            log.error("Wiki row {} object {} does not match its hash: row has {}, object hashes to {}",
                    rowId, path, expected, actual);
            throw new DocumentContentCorruptException(rowId, path);
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private PageView toPageView(KnowledgePage page) {
        String content = renderedContent(page);
        return new PageView(page.getPath(), page.getVersion(), page.getPageType(), page.getTitle(), page.getDescription(), content);
    }

    private PageView buildVirtualIndex(String projectId) {
        List<KnowledgePageRepository.IndexRow> pages = pageRepository.findIndexRowsByProjectId(projectId);
        Map<String, List<KnowledgePageRepository.IndexRow>> byDir = new LinkedHashMap<>();
        for (KnowledgePageRepository.IndexRow page : pages) {
            byDir.computeIfAbsent(dirOf(page.getPath()), d -> new ArrayList<>()).add(page);
        }

        StringBuilder sb = new StringBuilder("# Index\n\n");
        for (Map.Entry<String, List<KnowledgePageRepository.IndexRow>> entry : byDir.entrySet()) {
            sb.append("## ").append(entry.getKey().isEmpty() ? "/" : "/" + entry.getKey()).append("\n\n");
            for (KnowledgePageRepository.IndexRow page : entry.getValue()) {
                String title = page.getTitle() != null ? page.getTitle() : page.getPath();
                String desc = page.getDescription() != null ? " — " + page.getDescription() : "";
                sb.append("* [").append(title).append("](/").append(page.getPath()).append(")")
                        .append(desc).append(" (type: ").append(page.getPageType()).append(")\n");
            }
            sb.append('\n');
        }
        return new PageView(VIRTUAL_INDEX, 0, "index", "Index", null, sb.toString().stripTrailing() + "\n");
    }

    private PageView buildVirtualLog(String projectId) {
        List<KnowledgePageRevisionRepository.LogRow> revisions =
                revisionRepository.findLogRowsByProjectId(projectId, PageRequest.of(0, LOG_REVISION_LIMIT));
        Map<String, List<String>> refsByRevisionId = groupSourceRefs(revisions.stream().map(KnowledgePageRevisionRepository.LogRow::getId).toList());
        Map<LocalDate, List<KnowledgePageRevisionRepository.LogRow>> byDate = new LinkedHashMap<>();
        for (KnowledgePageRevisionRepository.LogRow revision : revisions) {
            byDate.computeIfAbsent(revision.getCreatedAt().toLocalDate(), d -> new ArrayList<>()).add(revision);
        }

        StringBuilder sb = new StringBuilder("# Log\n\n");
        for (Map.Entry<LocalDate, List<KnowledgePageRevisionRepository.LogRow>> entry : byDate.entrySet()) {
            sb.append("## ").append(entry.getKey()).append("\n\n");
            for (KnowledgePageRevisionRepository.LogRow revision : entry.getValue()) {
                List<String> refs = refsByRevisionId.getOrDefault(revision.getId(), List.of());
                String suffix = refs.isEmpty() ? "" : " ← " + String.join(", ", refs);
                // The day heading above is the finest grouping a human needs, but "last updated X ago"
                // UI reads need real precision -- a day-only value parses as UTC midnight, making every
                // same-day write since yesterday's midnight read as "hours ago" regardless of how
                // recent it actually was. Carry the instant per-line so the frontend can diff against
                // it instead (see conductor-frontend/src/lib/knowledgeLog.ts).
                sb.append("* **").append(changeLabel(revision.getChangeKind())).append("** (")
                        .append(revision.getCreatedAt().toInstant()).append("): ")
                        .append(revision.getPagePath()).append(suffix).append("\n");
            }
            sb.append('\n');
        }
        return new PageView(VIRTUAL_LOG, 0, "log", "Log", null, sb.toString().stripTrailing() + "\n");
    }

    /** Title-case label for a revision's changeKind, e.g. CREATE -> "Create" -- matches the frontend
     *  parser's {@code toAction} in {@code knowledgeLog.ts}. */
    private static String changeLabel(KnowledgePageRevision.ChangeKind changeKind) {
        String name = changeKind.name();
        return name.charAt(0) + name.substring(1).toLowerCase();
    }

    /** Revision history for one path, newest first, with actor + linked-source provenance. */
    @Transactional(readOnly = true)
    public List<RevisionView> getRevisions(String projectId, String path) {
        KnowledgePage page = pageRepository.findByProjectIdAndPath(projectId, normalizeForRead(path)).orElse(null);
        if (page == null) {
            return List.of();
        }
        return viewsOf(revisionRepository.findHistoryByPageId(page.getId()));
    }

    public record RevisionPage(List<RevisionView> revisions, String nextCursor) { }

    /** Newest first. The cursor is the last version number of the previous page; {@code namedOnly} filters before paging. */
    @Transactional(readOnly = true)
    public RevisionPage getRevisionPage(String projectId, String path, Integer limit, String cursor, boolean namedOnly) {
        KnowledgePage page = pageRepository.findByProjectIdAndPath(projectId, normalizeForRead(path)).orElse(null);
        if (page == null) {
            return new RevisionPage(List.of(), null);
        }
        int size = DocumentVersionService.pageSize(limit);
        int before = DocumentVersionService.beforeNumber(cursor);
        PageRequest window = PageRequest.of(0, size + 1);
        List<KnowledgePageRevisionRepository.HistoryRow> rows = namedOnly
                ? revisionRepository.findNamedHistoryPage(page.getId(), before, window)
                : revisionRepository.findHistoryPage(page.getId(), before, window);
        boolean more = rows.size() > size;
        List<KnowledgePageRevisionRepository.HistoryRow> shown = more ? rows.subList(0, size) : rows;
        String next = more ? String.valueOf(shown.get(shown.size() - 1).getVersion()) : null;
        return new RevisionPage(viewsOf(shown), next);
    }

    /** One revision with its rendered text (frontmatter and body), verified against its hash. */
    public record RevisionContent(RevisionView revision, String content) { }

    /**
     * Reads one revision of the page at {@code path}. A path or version that does not exist in this project is a 404; so
     * is a revision that deleted the page, which has no text. Not transactional: the text may come from storage, and a
     * download must not hold a connection. A missing or mismatching object fails the read (503), never returns text.
     */
    public RevisionContent readRevision(String projectId, String path, int version) {
        KnowledgePage page = requirePage(projectId, path);
        KnowledgePageRevision revision = requireRevision(page, version);
        return new RevisionContent(viewOf(page, version), textOf(page, revision));
    }

    /** The outcome of a restore: the version the page is at now, and the revision it wrote (null when already current). */
    public record RestoreResult(String path, int version, String contentHash, boolean alreadyCurrent, RevisionView revision) { }

    /**
     * Restores revision {@code version} as a new one: an ordinary {@link #batchWrite} of the old text with
     * {@code baseVersion} (the page version the caller last saw), so links rebuild, the search index updates, storage is
     * staged and a stale base is a {@link KnowledgeConflictException} (409 with the current text) that restores nothing.
     * Text equal to the current text writes nothing and answers {@code alreadyCurrent}. The old text is read before any
     * transaction. A page that has since been deleted is brought back when the base is its deleting version.
     */
    public RestoreResult restoreRevision(String projectId, String path, int version, Integer baseVersion,
                                         Actor actor, DocumentVersionService.Stamp stamp) {
        if (baseVersion == null) {
            throw new BusinessException("baseVersion is required: the page version you last read");
        }
        KnowledgePage page = requirePage(projectId, path);
        KnowledgePageRevision revision = requireRevision(page, version);
        String text = textOf(page, revision);
        Integer writeBase = page.isDeleted() && baseVersion == page.getVersion() ? null : baseVersion;
        List<PageWriteResult> written = batchWrite(projectId,
                List.of(new PageWrite(page.getPath(), text, writeBase, false)), List.of(), List.of(), actor,
                stamp.restoring(version));
        PageWriteResult result = written.get(0);
        boolean alreadyCurrent = writeBase != null && result.version() == baseVersion;
        RevisionView view = alreadyCurrent ? null : viewOf(page, result.version());
        return new RestoreResult(page.getPath(), result.version(), result.contentHash(), alreadyCurrent, view);
    }

    /** A project's trashed pages (COND-162), newest first. */
    @Transactional(readOnly = true)
    public List<KnowledgePage> getTrashedPages(String projectId) {
        return pageRepository.findTrashedByProjectId(projectId);
    }

    /**
     * Takes a page out of the trash: back at its path or, when a page has taken that path since, at "{stem}-restored.md",
     * then "{stem}-restored-2.md" and so on (a wiki path allows no spaces or brackets). Not a write: no revision or
     * version is added, so the next save continues the numbering. Links out of the page are rebuilt and links that
     * pointed at its path resolve to it again, and the search row is written from its text, read (it may be in
     * storage) under the page's row lock, before the write transaction opens.
     */
    public KnowledgePage restorePage(String projectId, String pageId) {
        // Lock first, then read: a purge holding the page makes this wait and then find it gone (404), never read
        // objects the purge has already deleted. The lock is released before the second transaction takes it again.
        FrontmatterParser.Parsed parsed = inTransaction(() -> {
            KnowledgePage seen = pageRepository.lockTrashedById(pageId, projectId)
                    .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + pageId));
            return frontmatterParser.parse(renderedContent(seen));
        });
        return inTransaction(() -> {
            KnowledgePage page = pageRepository.lockTrashedById(pageId, projectId)
                    .orElseThrow(() -> new EntityNotFoundException("Not in the trash: " + pageId));
            page.setPath(freePath(projectId, page.getPath(), pageId));
            page.setDeleted(false);
            page.setDeletedAt(null);
            page.setDeletedBy(null);
            page.setDeletedByLabel(null);
            page.setSearchText(parsed.body());
            page = pageRepository.save(page);
            rebuildLinks(projectId, page, parsed.body());
            linkRepository.resolveDangling(projectId, page.getPath(), page.getId());
            return page;
        });
    }

    private String freePath(String projectId, String path, String pageId) {
        if (!pathTaken(projectId, path, pageId)) {
            return path;
        }
        String stem = path.endsWith(".md") ? path.substring(0, path.length() - ".md".length()) : path;
        // Leaves room for the suffix inside the path limit.
        int room = MAX_PATH_LENGTH - "-restored-99.md".length();
        if (stem.length() > room) {
            stem = stem.substring(0, room);
        }
        String candidate = stem + "-restored.md";
        for (int n = 2; pathTaken(projectId, candidate, pageId); n++) {
            candidate = stem + "-restored-" + n + ".md";
        }
        return candidate;
    }

    /** A live page, or a tombstone from before the trash (which a write would revive), holds the path. */
    private boolean pathTaken(String projectId, String path, String pageId) {
        return pageRepository.existsByProjectIdAndPathAndDeletedAtIsNullAndIdNot(projectId, path, pageId);
    }

    /**
     * Sets, changes or clears (blank) a revision's name: metadata only, one UPDATE, no content, no new version. Over
     * 100 characters or any control character is a 422 (the rules every kind of document shares).
     */
    @Transactional
    public RevisionView nameRevision(String projectId, String path, int version, String rawName) {
        KnowledgePage page = requirePage(projectId, path);
        String name = DocumentVersionService.normalizeName(rawName);
        if (revisionRepository.updateName(page.getId(), version, name) == 0) {
            throw new EntityNotFoundException("No revision " + version + " of knowledge page: " + page.getPath());
        }
        return viewOf(page, version);
    }

    private KnowledgePage requirePage(String projectId, String path) {
        String p = normalizeForRead(path);
        if (p == null || p.isEmpty()) {
            throw new BusinessException("Path is required");
        }
        return pageRepository.findByProjectIdAndPath(projectId, p)
                .orElseThrow(() -> new EntityNotFoundException("No knowledge page at path: " + path));
    }

    private KnowledgePageRevision requireRevision(KnowledgePage page, int version) {
        return revisionRepository.findByPage_IdAndVersion(page.getId(), version)
                .orElseThrow(() -> new EntityNotFoundException(
                        "No revision " + version + " of knowledge page: " + page.getPath()));
    }

    private String textOf(KnowledgePage page, KnowledgePageRevision revision) {
        if (revision.getChangeKind() == KnowledgePageRevision.ChangeKind.DELETE) {
            throw new EntityNotFoundException("Revision " + revision.getVersion() + " of " + page.getPath()
                    + " deleted the page, so it has no text");
        }
        return renderedContent(revision.getId(), revision.getFrontmatter(), revision.getBody(),
                revision.getStoragePath(), revision.getContentHash());
    }

    private RevisionView viewOf(KnowledgePage page, int version) {
        return viewsOf(List.of(revisionRepository.findHistoryRow(page.getId(), version).orElseThrow(
                () -> new EntityNotFoundException("No revision " + version + " of knowledge page: " + page.getPath())))).get(0);
    }

    private List<RevisionView> viewsOf(List<KnowledgePageRevisionRepository.HistoryRow> revisions) {
        Map<String, List<String>> refsByRevisionId = groupSourceRefs(revisions.stream().map(KnowledgePageRevisionRepository.HistoryRow::getId).toList());
        List<RevisionView> views = new ArrayList<>();
        for (KnowledgePageRevisionRepository.HistoryRow revision : revisions) {
            List<String> refs = refsByRevisionId.getOrDefault(revision.getId(), List.of());
            Actor actor = revision.getActor() == null ? null : objectMapper.convertValue(revision.getActor(), Actor.class);
            // A row from before history fields existed has no source until the backfill fills it.
            String source = revision.getSource() == null ? "migration" : revision.getSource();
            views.add(new RevisionView(revision.getVersion(), revision.getChangeKind(), actor, revision.getCreatedAt(), refs,
                    source, revision.getSizeBytes(), revision.getName(), revision.getRestoredFrom(),
                    revision.getContentHash(), revision.getAuthorId(), authorText(revision)));
        }
        return views;
    }

    /** The byline: the owner's name, a key's name alone, or "key (owner)"; a legacy row shows the label it was given. */
    private static String authorText(KnowledgePageRevisionRepository.HistoryRow revision) {
        String owner = revision.getAuthorId() == null ? null
                : firstNonBlank(revision.getAuthorDisplayName(), revision.getAuthorName(), revision.getAuthorEmail());
        return DocumentVersionService.attribution(revision.getAuthorId(), revision.getAuthorLabel(), owner);
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return null;
    }

    /** One query for every revision's source refs, grouped by revision id -- instead of one query per
     *  revision (see {@link KnowledgePageRevisionRepository#findSourceRefsByRevisionIds}). */
    private Map<String, List<String>> groupSourceRefs(List<String> ids) {
        if (ids.isEmpty()) {
            return Map.of();
        }
        Map<String, List<String>> refsByRevisionId = new HashMap<>();
        for (KnowledgePageRevisionRepository.RevisionSourceRef row : revisionRepository.findSourceRefsByRevisionIds(ids)) {
            refsByRevisionId.computeIfAbsent(row.getRevisionId(), k -> new ArrayList<>()).add(row.getSourceRef());
        }
        return refsByRevisionId;
    }

    /**
     * Normalizes and validates a page path for a write: trims, strips a leading {@code /}, lowercases,
     * rejects {@code ..} segments, enforces the {@code [a-z0-9_][a-z0-9_/.-]*\.md} shape (underscore
     * allowed as a leading character so {@code _schema.md}/{@code _lint/...} are valid pages), a
     * {@value #MAX_PATH_LENGTH}-char length cap, and the two reserved virtual paths.
     */
    String normalizePath(String rawPath) {
        String p = normalizeForRead(rawPath);
        if (p == null || p.isEmpty()) {
            throw new BusinessException("Path is required");
        }
        if (p.length() > MAX_PATH_LENGTH) {
            throw new BusinessException("Path exceeds " + MAX_PATH_LENGTH + " characters: " + rawPath);
        }
        if (p.contains("..")) {
            throw new BusinessException("Path must not contain '..': " + rawPath);
        }
        if (!PATH_PATTERN.matcher(p).matches()) {
            throw new BusinessException("Invalid page path: " + rawPath);
        }
        if (p.equals(VIRTUAL_INDEX) || p.equals(VIRTUAL_LOG)) {
            throw new BusinessException("Path is reserved: " + p);
        }
        return p;
    }

    private String normalizeForRead(String rawPath) {
        if (rawPath == null) {
            return null;
        }
        String p = rawPath.trim();
        if (p.startsWith("/")) {
            p = p.substring(1);
        }
        return p.toLowerCase(Locale.ROOT);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> toMap(Actor actor) {
        return actor == null ? null : objectMapper.convertValue(actor, Map.class);
    }
}
