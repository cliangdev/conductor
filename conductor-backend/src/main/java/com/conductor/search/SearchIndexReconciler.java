package com.conductor.search;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;

/**
 * Brings {@code document_search_index} back in line with Project Docs and wiki pages. Needed because an
 * older backend revision (a rolling deploy, or a preview sharing the database) writes those tables without
 * knowing the index exists. Idempotent: it upserts rows that are missing or whose source {@code updated_at}
 * is newer than the index row's, and deletes rows whose source is gone, tombstoned, or no longer a page.
 * Text goes through {@link SearchTextExtractor}, so HTML and image markers are handled as on a normal save.
 * Runs as a Cloud Scheduler job ({@code search-index-reconcile}); bounded per run.
 */
@Component
public class SearchIndexReconciler {

    private static final Logger LOG = LoggerFactory.getLogger(SearchIndexReconciler.class);

    static final int BATCH_SIZE = 200;
    static final int MAX_BATCHES_PER_KIND = 50;

    private final JdbcTemplate jdbc;
    private final SearchIndexWriter writer;

    public SearchIndexReconciler(JdbcTemplate jdbc, SearchIndexWriter writer) {
        this.jdbc = jdbc;
        this.writer = writer;
    }

    /** @return the number of index rows upserted or deleted */
    public int run() {
        int changed = 0;
        changed += removeOrphans();
        // A Project Doc with no row copy of its text (row copy off) has it only in storage, which this job does not
        // read: re-indexing it would replace its good index row with the title alone, so it is skipped. shortcut:
        // COND-151 (the backfill) must make this read from storage before the Project Doc row copy can be turned off,
        // or such docs never self-heal if their index row is lost.
        changed += reconcile(SearchIndexWriter.KIND_PROJECT_DOC, """
                SELECT d.id, d.project_id, d.title, NULL AS description, d.content AS body, d.updated_at
                FROM project_docs d
                LEFT JOIN document_search_index i ON i.kind = 'project_doc' AND i.document_id = d.id
                WHERE NOT (d.content IS NULL AND d.storage_path IS NOT NULL) AND d.id > ? AND (i.document_id IS NULL OR d.updated_at > i.updated_at)
                ORDER BY d.id LIMIT ?
                """);
        // A wiki page with no row copy of its body (row copy off) has its text only in storage, which this job does
        // not read: re-indexing it would replace its good index row with title and description alone, so it is
        // skipped. shortcut: COND-151 (the backfill) must make this read from storage before the wiki row copy
        // can be turned off, or such pages never self-heal if their index row is lost.
        changed += reconcile(SearchIndexWriter.KIND_WIKI_PAGE, """
                SELECT p.id, p.project_id, p.title, p.description, p.body, p.updated_at
                FROM knowledge_pages p
                LEFT JOIN document_search_index i ON i.kind = 'wiki_page' AND i.document_id = p.id
                WHERE p.deleted = false AND NOT (p.body IS NULL AND p.storage_path IS NOT NULL) AND p.id > ? AND (i.document_id IS NULL OR p.updated_at > i.updated_at)
                ORDER BY p.id LIMIT ?
                """);
        LOG.info("search-index-reconcile: changed={}", changed);
        return changed;
    }

    private int removeOrphans() {
        return jdbc.update("""
                DELETE FROM document_search_index i
                WHERE (i.kind = 'project_doc' AND NOT EXISTS (SELECT 1 FROM project_docs d WHERE d.id = i.document_id))
                   OR (i.kind = 'wiki_page' AND NOT EXISTS (
                        SELECT 1 FROM knowledge_pages p WHERE p.id = i.document_id AND p.deleted = false))
                """);
    }

    private int reconcile(String kind, String sql) {
        int changed = 0;
        String after = "";
        for (int batch = 0; batch < MAX_BATCHES_PER_KIND; batch++) {
            List<Map<String, Object>> rows = jdbc.queryForList(sql, after, BATCH_SIZE);
            for (Map<String, Object> row : rows) {
                String id = (String) row.get("id");
                after = id;
                try {
                    writer.upsert(kind, id, (String) row.get("project_id"), (String) row.get("title"),
                            (String) row.get("description"), (String) row.get("body"),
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
}
