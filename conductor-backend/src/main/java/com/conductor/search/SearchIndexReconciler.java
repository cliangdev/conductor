package com.conductor.search;

import com.conductor.knowledge.page.FrontmatterParser;
import com.conductor.service.DocumentContentReader;
import com.conductor.service.ProjectDocContentReader;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;

/**
 * Brings {@code document_search_index} back in line with Project Docs, Work Item documents and wiki pages. It is also the
 * backfill that indexes existing Work Item documents (COND-159); a document whose content file is missing is skipped and logged. Needed because an
 * older backend revision (a rolling deploy, or a preview sharing the database) writes those tables without
 * knowing the index exists. Idempotent: it upserts rows that are missing or whose source {@code updated_at}
 * is newer than the index row's, and deletes rows whose source is gone, tombstoned, or no longer a page.
 * Text goes through {@link SearchTextExtractor}, so HTML and image markers are handled as on a normal save.
 * A row that holds no text (cloud storage is its only copy, COND-151) is read from storage, downloaded outside any
 * transaction and verified against its hash; a row whose object cannot be read is skipped so its good index row is
 * never replaced by the title alone. At most {@link #MAX_DOWNLOADS_PER_KIND} downloads per kind per run; the rest
 * wait for the next run. Runs as a Cloud Scheduler job ({@code search-index-reconcile}); bounded per run.
 */
@Component
public class SearchIndexReconciler {

    private static final Logger LOG = LoggerFactory.getLogger(SearchIndexReconciler.class);

    static final int BATCH_SIZE = 200;
    static final int MAX_BATCHES_PER_KIND = 50;
    /** shortcut: failed downloads count against this too, so 200+ unreadable rows starve the rest; split by id range if that happens. */
    static final int MAX_DOWNLOADS_PER_KIND = 200;

    private final JdbcTemplate jdbc;
    private final SearchIndexWriter writer;
    private final ProjectDocContentReader storedText;
    private final FrontmatterParser frontmatterParser;
    private final DocumentContentReader documentObjects;

    public SearchIndexReconciler(JdbcTemplate jdbc, SearchIndexWriter writer, ProjectDocContentReader storedText,
                                 FrontmatterParser frontmatterParser, DocumentContentReader documentObjects) {
        this.jdbc = jdbc;
        this.writer = writer;
        this.storedText = storedText;
        this.frontmatterParser = frontmatterParser;
        this.documentObjects = documentObjects;
    }

    /** @return the number of index rows upserted or deleted */
    public int run() {
        int changed = 0;
        changed += removeOrphans();
        changed += reconcile(SearchIndexWriter.KIND_PROJECT_DOC, """
                SELECT d.id, d.project_id, d.title, NULL AS description, d.content AS body, d.updated_at,
                       d.storage_path, d.content_hash
                FROM project_docs d
                LEFT JOIN document_search_index i ON i.kind = 'project_doc' AND i.document_id = d.id
                WHERE d.id > ? AND (i.document_id IS NULL OR d.updated_at > i.updated_at)
                ORDER BY d.id LIMIT ?
                """);
        changed += reconcile(SearchIndexWriter.KIND_WIKI_PAGE, """
                SELECT p.id, p.project_id, p.title, p.description, p.body, p.updated_at,
                       p.storage_path, p.content_hash
                FROM knowledge_pages p
                LEFT JOIN document_search_index i ON i.kind = 'wiki_page' AND i.document_id = p.id
                WHERE p.deleted = false AND p.id > ? AND (i.document_id IS NULL OR p.updated_at > i.updated_at)
                ORDER BY p.id LIMIT ?
                """);
        changed += reconcile(SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, """
                SELECT d.id, w.project_id, d.filename AS title, NULL AS description, d.content AS body, d.updated_at,
                       d.storage_path, d.content_hash
                FROM documents d
                JOIN work_items w ON w.id = d.work_item_id
                LEFT JOIN document_search_index i ON i.kind = 'work_item_document' AND i.document_id = d.id
                WHERE d.id > ? AND (i.document_id IS NULL OR d.updated_at > i.updated_at)
                ORDER BY d.id LIMIT ?
                """);
        LOG.info("search-index-reconcile: changed={}", changed);
        return changed;
    }

    private int removeOrphans() {
        return jdbc.update("""
                DELETE FROM document_search_index i
                WHERE (i.kind = 'project_doc' AND NOT EXISTS (SELECT 1 FROM project_docs d WHERE d.id = i.document_id))
                   OR (i.kind = 'work_item_document' AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = i.document_id))
                   OR (i.kind = 'wiki_page' AND NOT EXISTS (
                        SELECT 1 FROM knowledge_pages p WHERE p.id = i.document_id AND p.deleted = false))
                """);
    }

    private int reconcile(String kind, String sql) {
        int changed = 0;
        int downloads = 0;
        String after = "";
        for (int batch = 0; batch < MAX_BATCHES_PER_KIND; batch++) {
            List<Map<String, Object>> rows = jdbc.queryForList(sql, after, BATCH_SIZE);
            for (Map<String, Object> row : rows) {
                String id = (String) row.get("id");
                after = id;
                try {
                    String body = (String) row.get("body");
                    String path = (String) row.get("storage_path");
                    if (body == null && path != null) {
                        if (downloads >= MAX_DOWNLOADS_PER_KIND) {
                            continue;
                        }
                        downloads++;
                        body = storedBody(kind, id, path, (String) row.get("content_hash"));
                    }
                    writer.upsert(kind, id, (String) row.get("project_id"), (String) row.get("title"),
                            (String) row.get("description"), body,
                            ((java.sql.Timestamp) row.get("updated_at")).toInstant().atOffset(OffsetDateTime.now().getOffset()));
                    changed++;
                } catch (RuntimeException e) {
                    LOG.warn("search-index-reconcile: {} {} skipped: {}", kind, id, e.toString());
                }
            }
            if (rows.size() < BATCH_SIZE) {
                break;
            }
        }
        return changed;
    }

    /** The searchable text of a row that keeps none: the stored doc text, or the body of the stored wiki page. */
    private String storedBody(String kind, String id, String path, String hash) {
        if (SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT.equals(kind)) {
            // A document saved before cloud storage became the only copy has no hash-named object to read: no text.
            return hash != null && path.endsWith("/" + hash) ? documentObjects.readObject(id, path, hash) : null;
        }
        String text = storedText.read(id, null, path, hash);
        if (text == null || !SearchIndexWriter.KIND_WIKI_PAGE.equals(kind)) {
            return text;
        }
        return frontmatterParser.parse(text).body();
    }
}
