package com.conductor.service;

import com.conductor.knowledge.page.FrontmatterParser;
import com.conductor.knowledge.page.KnowledgePageRepository;
import com.conductor.knowledge.page.KnowledgePageRevisionRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * COND-151: moves the text that Project Docs and wiki pages still hold in their rows ({@code project_docs.content},
 * {@code doc_versions.content}, {@code knowledge_pages.frontmatter/body}, {@code knowledge_page_revisions.frontmatter/body})
 * to the hash-named object a save would have written, so those columns can be dropped later. The
 * {@code project-doc-wiki-storage-backfill} scheduled job runs one bounded batch per call (100 rows or ~20 s,
 * shared across the four tables in that order), under the job lease Cloud Scheduler's runner takes.
 *
 * <p>Per row: read a snapshot, hash <em>the row's current text</em> (a stored {@code content_hash} an older backend
 * left behind is never trusted), upload with {@code uploadIfAbsent} and download-verify, then clear the row with one
 * guarded {@code UPDATE ... WHERE <text still equals what was uploaded>}. No storage call happens inside a
 * transaction, and a row edited since the snapshot matches nothing and is skipped with its text intact (AC-P0-2.5).
 * The clearing statement is raw SQL on purpose: it changes only the content columns, so numbers, authors,
 * {@code updated_at} and the search index (which a JPA save would re-derive from the cleared body) stay as they were.
 * A failure leaves the row as it was; every step is idempotent. Never logs text.
 *
 * <p>Wiki text is stored exactly as {@code KnowledgePageService} stores it: the page rendered as frontmatter + body
 * by {@link FrontmatterParser#render}, at {@code {projectId}/knowledge/{pageId}/{sha256}}. Project Doc text is stored
 * as is at {@code {projectId}/docs/{docId}/{sha256}}.
 *
 * <p>Off by default and gated per source, like {@link DocumentStorageBackfill}: Project Docs by
 * {@code conductor.project-docs.backfill.enabled}, wiki pages by {@code conductor.knowledge.backfill.enabled}. A
 * source also refuses to run while its {@code row-copy.enabled} is true (rows would be refilled by saves, and a
 * rolled-back older backend reads only the rows). Separate switches, because the two row copies are turned off, and
 * can be rolled back, independently.
 */
@Component
public class ProjectDocWikiStorageBackfill {

    private static final Logger LOG = LoggerFactory.getLogger(ProjectDocWikiStorageBackfill.class);
    private static final String JOB = "project-doc-wiki-storage-backfill";
    private static final String CONTENT_TYPE = "text/markdown";

    /** What one table did in a run; {@code remaining} is counted after the batch. */
    public record TableResult(int moved, int skipped, int failed, long remaining) {
        static final TableResult NONE = new TableResult(0, 0, 0, 0);
    }

    /** What one run did, per table name ({@code project_docs}, {@code doc_versions}, ...). */
    public record Result(Map<String, TableResult> tables) {
        public int moved() { return tables.values().stream().mapToInt(TableResult::moved).sum(); }
        public int skipped() { return tables.values().stream().mapToInt(TableResult::skipped).sum(); }
        public int failed() { return tables.values().stream().mapToInt(TableResult::failed).sum(); }
        public long remaining() { return tables.values().stream().mapToLong(TableResult::remaining).sum(); }
        public TableResult table(String name) { return tables.getOrDefault(name, TableResult.NONE); }
    }

    private enum Outcome { MOVED, SKIPPED }

    /** One table's candidates, remaining count and per-row move. */
    private interface Mover {
        String table();
        List<String> candidates(String projectId, String after, int limit);
        long remaining(String projectId);
        Outcome move(String id);
    }

    private record Text(String projectId, String ownerId, String text) { }

    private final JdbcTemplate jdbc;
    private final StorageService storageService;
    private final FrontmatterParser frontmatterParser;
    private final KnowledgePageRepository pageRepository;
    private final KnowledgePageRevisionRepository revisionRepository;
    private final TransactionTemplate readTx;
    private final boolean docsEnabled;
    private final boolean docsRowCopy;
    private final boolean wikiEnabled;
    private final boolean wikiRowCopy;
    private final int batchSize;
    private final long maxNanos;
    private final LongSupplier nanoClock;
    private final List<Mover> movers;

    @Autowired
    public ProjectDocWikiStorageBackfill(
            JdbcTemplate jdbc, StorageService storageService, FrontmatterParser frontmatterParser,
            KnowledgePageRepository pageRepository, KnowledgePageRevisionRepository revisionRepository,
            PlatformTransactionManager transactionManager,
            @Value("${conductor.project-docs.backfill.enabled:false}") boolean docsEnabled,
            @Value("${conductor.project-docs.row-copy.enabled:true}") boolean docsRowCopy,
            @Value("${conductor.knowledge.backfill.enabled:false}") boolean wikiEnabled,
            @Value("${conductor.knowledge.row-copy.enabled:true}") boolean wikiRowCopy,
            @Value("${conductor.content-backfill.batch-size:100}") int batchSize,
            @Value("${conductor.content-backfill.max-seconds:20}") long maxSeconds) {
        this(jdbc, storageService, frontmatterParser, pageRepository, revisionRepository, transactionManager,
                docsEnabled, docsRowCopy, wikiEnabled, wikiRowCopy, batchSize, Duration.ofSeconds(maxSeconds),
                System::nanoTime);
    }

    ProjectDocWikiStorageBackfill(JdbcTemplate jdbc, StorageService storageService, FrontmatterParser frontmatterParser,
                                  KnowledgePageRepository pageRepository,
                                  KnowledgePageRevisionRepository revisionRepository,
                                  PlatformTransactionManager transactionManager, boolean docsEnabled,
                                  boolean docsRowCopy, boolean wikiEnabled, boolean wikiRowCopy, int batchSize,
                                  Duration budget, LongSupplier nanoClock) {
        this.jdbc = jdbc;
        this.storageService = storageService;
        this.frontmatterParser = frontmatterParser;
        this.pageRepository = pageRepository;
        this.revisionRepository = revisionRepository;
        this.readTx = new TransactionTemplate(transactionManager);
        this.readTx.setReadOnly(true);
        this.docsEnabled = docsEnabled;
        this.docsRowCopy = docsRowCopy;
        this.wikiEnabled = wikiEnabled;
        this.wikiRowCopy = wikiRowCopy;
        this.batchSize = Math.max(1, batchSize);
        this.maxNanos = budget.toNanos();
        this.nanoClock = nanoClock;
        this.movers = List.of(new DocMover(), new VersionMover(), new PageMover(), new RevisionMover());
    }

    /** The scheduled job body: one batch over every project. */
    public void run() {
        run(null);
    }

    /** One batch, restricted to one project when {@code projectId} is given (tests share a database). */
    Result run(String projectId) {
        boolean docs = sourceRuns("Project Docs", "conductor.project-docs", docsEnabled, docsRowCopy);
        boolean wiki = sourceRuns("wiki pages", "conductor.knowledge", wikiEnabled, wikiRowCopy);
        Map<String, int[]> counts = new LinkedHashMap<>();
        Map<String, Mover> active = new LinkedHashMap<>();
        long start = nanoClock.getAsLong();
        int[] budget = {batchSize};
        // Pass 0 gives every table an equal share, so rows that fail forever in one table cannot use up the budget
        // of the others; pass 1 hands what is left to whichever tables still have candidates, in order.
        int share = Math.max(1, batchSize / movers.size());
        java.util.Set<String> mayHaveMore = new java.util.HashSet<>();
        for (int pass = 0; pass < 2; pass++) {
            for (Mover mover : movers) {
                boolean isDocTable = mover instanceof DocMover || mover instanceof VersionMover;
                if (!(isDocTable ? docs : wiki) || budget[0] <= 0 || (pass == 1 && !mayHaveMore.contains(mover.table()))) {
                    continue;
                }
                active.put(mover.table(), mover);
                int[] c = counts.computeIfAbsent(mover.table(), k -> new int[3]);
                if (processBatch(mover, projectId, pass == 0 ? Math.min(share, budget[0]) : budget[0], start, budget, c)) {
                    mayHaveMore.add(mover.table());
                } else {
                    mayHaveMore.remove(mover.table());
                }
            }
        }
        Map<String, TableResult> results = new LinkedHashMap<>();
        for (Map.Entry<String, Mover> e : active.entrySet()) {
            int[] c = counts.get(e.getKey());
            // Counted only when there was work: an idle run costs one candidate query per table, not a scan.
            boolean worked = c[0] + c[1] + c[2] > 0;
            long remaining = worked ? e.getValue().remaining(projectId) : 0;
            if (worked) {
                LOG.info("{}: table={} moved={} skipped={} failed={} remaining={}", JOB, e.getKey(), c[0], c[1], c[2], remaining);
            }
            results.put(e.getKey(), new TableResult(c[0], c[1], c[2], remaining));
        }
        return new Result(results);
    }

    /** Where the next run resumes in each table (by id), so rows that keep failing are not re-selected every run. */
    private final Map<String, String> cursors = new java.util.concurrent.ConcurrentHashMap<>();

    /** One slice of {@code limit} rows after the table's cursor; {@code counts} is moved, skipped, failed. */
    private boolean processBatch(Mover mover, String projectId, int limit, long start, int[] budget, int[] counts) {
        String key = mover.table() + "|" + projectId;
        List<String> ids = mover.candidates(projectId, cursors.getOrDefault(key, ""), limit);
        // A short slice is the end of the table: the next run starts over, retrying rows that were skipped or failed.
        cursors.put(key, ids.size() < limit ? "" : ids.get(ids.size() - 1));
        for (String id : ids) {
            if (nanoClock.getAsLong() - start >= maxNanos) {
                cursors.put(key, id);
                return false;
            }
            budget[0]--;
            try {
                counts[mover.move(id) == Outcome.MOVED ? 0 : 1]++;
            } catch (RuntimeException e) {
                counts[2]++;
                LOG.warn("{}: {} {} left as it was: {}", JOB, mover.table(), id, e.toString());
            }
        }
        return ids.size() >= limit;
    }

    private boolean sourceRuns(String what, String prefix, boolean enabled, boolean rowCopy) {
        if (!enabled) {
            LOG.info("{}: {} disabled (set {}.backfill.enabled=true to run)", JOB, what, prefix);
            return false;
        }
        if (rowCopy) {
            // The backfill nulls the row text the row copy keeps for rollback, and saves would refill it.
            LOG.warn("{}: refusing to run for {} while {}.row-copy.enabled=true (turn the row copy off first)", JOB,
                    what, prefix);
            return false;
        }
        return true;
    }

    // ---- shared: upload, verify, then one guarded clear ----

    /** Uploads {@code text} under the hash of {@code text} and verifies it; returns the hash. Outside any transaction. */
    private String upload(String projectId, String area, String ownerId, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        String hash = DocumentContent.sha256HexOf(bytes);
        String path = pathFor(projectId, area, ownerId, hash);
        storageService.uploadIfAbsent(path, bytes, CONTENT_TYPE);
        if (!hash.equals(DocumentContent.sha256HexOf(storageService.download(path)))) {
            throw new IllegalStateException("object " + path + " does not hash to " + hash + " after upload");
        }
        return hash;
    }

    private static String pathFor(String projectId, String area, String ownerId, String hash) {
        return projectId + "/" + area + "/" + ownerId + "/" + hash;
    }

    private static long sizeOf(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }

    private static Outcome outcomeOf(int updated) {
        return updated == 1 ? Outcome.MOVED : Outcome.SKIPPED;
    }

    private static String and(String projectId, String column) {
        return projectId == null ? "" : " AND " + column + " = ?";
    }

    private List<String> ids(String sql, String projectId, String after, int limit) {
        return projectId == null ? jdbc.queryForList(sql, String.class, after, limit)
                : jdbc.queryForList(sql, String.class, after, projectId, limit);
    }

    private long count(String sql, String projectId) {
        Long n = projectId == null ? jdbc.queryForObject(sql, Long.class) : jdbc.queryForObject(sql, Long.class, projectId);
        return n == null ? 0 : n;
    }

    // ---- project_docs ----

    private final class DocMover implements Mover {
        public String table() { return "project_docs"; }

        public List<String> candidates(String projectId, String after, int limit) {
            return ids("SELECT id FROM project_docs WHERE content IS NOT NULL AND id > ?" + and(projectId, "project_id") + " ORDER BY id LIMIT ?",
                    projectId, after, limit);
        }

        public long remaining(String projectId) {
            return count("SELECT count(*) FROM project_docs WHERE content IS NOT NULL" + and(projectId, "project_id"), projectId);
        }

        public Outcome move(String id) {
            List<Text> seen = jdbc.query("SELECT project_id, id, content FROM project_docs WHERE id = ? AND content IS NOT NULL",
                    (rs, i) -> new Text(rs.getString(1), rs.getString(2), rs.getString(3)), id);
            if (seen.isEmpty()) {
                return Outcome.SKIPPED;
            }
            Text t = seen.get(0);
            String hash = upload(t.projectId(), "docs", t.ownerId(), t.text());
            return outcomeOf(jdbc.update("""
                    UPDATE project_docs SET content = NULL, content_hash = ?, storage_path = ?, size_bytes = ?
                    WHERE id = ? AND content = ?
                    """, hash, pathFor(t.projectId(), "docs", t.ownerId(), hash), sizeOf(t.text()), id, t.text()));
        }
    }

    // ---- doc_versions (stored under the doc's folder, as a save writes them) ----

    private final class VersionMover implements Mover {
        public String table() { return "doc_versions"; }

        public List<String> candidates(String projectId, String after, int limit) {
            return ids("SELECT v.id FROM doc_versions v JOIN project_docs d ON d.id = v.doc_id WHERE v.content IS NOT NULL AND v.id > ?"
                    + and(projectId, "d.project_id") + " ORDER BY v.id LIMIT ?", projectId, after, limit);
        }

        public long remaining(String projectId) {
            return count("SELECT count(*) FROM doc_versions v JOIN project_docs d ON d.id = v.doc_id WHERE v.content IS NOT NULL"
                    + and(projectId, "d.project_id"), projectId);
        }

        public Outcome move(String id) {
            List<Text> seen = jdbc.query("""
                    SELECT d.project_id, d.id, v.content FROM doc_versions v JOIN project_docs d ON d.id = v.doc_id
                    WHERE v.id = ? AND v.content IS NOT NULL
                    """, (rs, i) -> new Text(rs.getString(1), rs.getString(2), rs.getString(3)), id);
            if (seen.isEmpty()) {
                return Outcome.SKIPPED;
            }
            Text t = seen.get(0);
            String hash = upload(t.projectId(), "docs", t.ownerId(), t.text());
            return outcomeOf(jdbc.update("""
                    UPDATE doc_versions SET content = NULL, content_hash = ?, storage_path = ?, size_bytes = ?
                    WHERE id = ? AND content = ?
                    """, hash, pathFor(t.projectId(), "docs", t.ownerId(), hash), sizeOf(t.text()), id, t.text()));
        }
    }

    // ---- knowledge_pages ----

    /** A wiki row as the snapshot saw it: the rendered page that gets stored, and the raw body the clear is guarded by. */
    private record Wiki(String projectId, String pageId, int version, String body, String rendered,
                        Map<String, Object> frontmatter, String storedPath, String storedHash) { }

    /**
     * The hash of the object the row already points at, when that object exists, hashes to the row's hash and holds
     * the same logical page (same frontmatter map, order aside, and same body) as the row text; otherwise null and
     * the caller uploads a rendering. A save wrote that object from the YAML as authored, whereas the row's jsonb has
     * reordered the keys: re-rendering from the row would give another hash and orphan the object, and the next
     * identical write would then count as a change. Download happens outside any transaction.
     * shortcut: a row with no usable object is rendered from its jsonb key order, so a later identical write of the
     * original YAML order records one revision; upgrade if that is ever seen in practice.
     */
    private Stored keptObject(Wiki w) {
        String hash = w.storedHash();
        String path = w.storedPath();
        if (hash == null || path == null || !path.equals(pathFor(w.projectId(), "knowledge", w.pageId(), hash))) {
            return null;
        }
        try {
            byte[] bytes = storageService.download(path);
            if (!hash.equals(DocumentContent.sha256HexOf(bytes))) {
                return null;
            }
            FrontmatterParser.Parsed stored = frontmatterParser.parse(new String(bytes, StandardCharsets.UTF_8));
            Map<String, Object> rowFrontmatter = w.frontmatter() == null ? new LinkedHashMap<>() : w.frontmatter();
            return stored.frontmatter().equals(rowFrontmatter) && java.util.Objects.equals(stored.body(), w.body())
                    ? new Stored(hash, bytes.length) : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** What to point the row at: the object it already has when that is the same page, else a fresh upload. */
    private Stored storedFor(Wiki w) {
        Stored kept = keptObject(w);
        return kept != null ? kept
                : new Stored(upload(w.projectId(), "knowledge", w.pageId(), w.rendered()), sizeOf(w.rendered()));
    }

    private record Stored(String hash, long size) { }

    /** The page exactly as a save renders it. A row with a body but no frontmatter renders with an empty header. */
    private String render(Map<String, Object> frontmatter, String body) {
        return frontmatterParser.render(frontmatter == null ? new LinkedHashMap<>() : frontmatter, body);
    }

    private final class PageMover implements Mover {
        public String table() { return "knowledge_pages"; }

        public List<String> candidates(String projectId, String after, int limit) {
            return ids("SELECT id FROM knowledge_pages WHERE body IS NOT NULL AND id > ?" + and(projectId, "project_id") + " ORDER BY id LIMIT ?",
                    projectId, after, limit);
        }

        public long remaining(String projectId) {
            return count("SELECT count(*) FROM knowledge_pages WHERE body IS NOT NULL" + and(projectId, "project_id"), projectId);
        }

        public Outcome move(String id) {
            Wiki w = readTx.execute(status -> pageRepository.findById(id)
                    .filter(p -> p.getBody() != null)
                    .map(p -> new Wiki(p.getProjectId(), p.getId(), p.getVersion(), p.getBody(),
                            render(p.getFrontmatter(), p.getBody()),
                            p.getFrontmatter(), p.getStoragePath(), p.getContentHash()))
                    .orElse(null));
            if (w == null) {
                return Outcome.SKIPPED;
            }
            Stored stored = storedFor(w);
            String hash = stored.hash();
            // version: every write, including an older backend's, bumps it, so it covers a changed frontmatter too.
            return outcomeOf(jdbc.update("""
                    UPDATE knowledge_pages SET frontmatter = NULL, body = NULL, content_hash = ?, storage_path = ?, size_bytes = ?
                    WHERE id = ? AND version = ? AND body = ?
                    """, hash, pathFor(w.projectId(), "knowledge", w.pageId(), hash), stored.size(), id,
                    w.version(), w.body()));
        }
    }

    // ---- knowledge_page_revisions ----

    private final class RevisionMover implements Mover {
        public String table() { return "knowledge_page_revisions"; }

        public List<String> candidates(String projectId, String after, int limit) {
            return ids("SELECT r.id FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id "
                    + "WHERE r.body IS NOT NULL AND r.id > ?" + and(projectId, "p.project_id") + " ORDER BY r.id LIMIT ?", projectId, after, limit);
        }

        public long remaining(String projectId) {
            return count("SELECT count(*) FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id "
                    + "WHERE r.body IS NOT NULL" + and(projectId, "p.project_id"), projectId);
        }

        public Outcome move(String id) {
            String[] frontmatterMd5 = new String[1];
            Wiki w = readTx.execute(status -> revisionRepository.findById(id)
                    .filter(r -> r.getBody() != null)
                    .map(r -> {
                        frontmatterMd5[0] = jdbc.queryForObject(
                                "SELECT md5(frontmatter::text) FROM knowledge_page_revisions WHERE id = ?", String.class, id);
                        return r;
                    })
                    .map(r -> new Wiki(r.getPage().getProjectId(), r.getPage().getId(), r.getVersion(), r.getBody(),
                            render(r.getFrontmatter(), r.getBody()),
                            r.getFrontmatter(), r.getStoragePath(), r.getContentHash()))
                    .orElse(null));
            if (w == null) {
                return Outcome.SKIPPED;
            }
            Stored stored = storedFor(w);
            String hash = stored.hash();
            // Revisions are insert-only (no code path edits one), so body is a belt; frontmatter is compared as the
            // jsonb the snapshot read, in case something ever does.
            return outcomeOf(jdbc.update("""
                    UPDATE knowledge_page_revisions SET frontmatter = NULL, body = NULL, content_hash = ?, storage_path = ?, size_bytes = ?
                    WHERE id = ? AND body = ? AND md5(frontmatter::text) IS NOT DISTINCT FROM ?
                    """, hash, pathFor(w.projectId(), "knowledge", w.pageId(), hash), stored.size(), id, w.body(), frontmatterMd5[0]));
        }
    }
}
