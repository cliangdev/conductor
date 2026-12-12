package com.conductor.search;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.sql.Timestamp;
import java.time.OffsetDateTime;

/**
 * Writes {@code document_search_index} rows. Plain JDBC on the DataSource, which the JPA transaction
 * manager shares with the running transaction, so a row lands (or rolls back) with the save that caused it.
 *
 * <p>The index must never fail a save. Each upsert runs under a savepoint: if Postgres rejects the row
 * (a tsvector over its 1 MB limit, say) the savepoint is rolled back, the write is retried with a much
 * shorter text, and as a last resort the document's row leaves the index and a warning is logged. The
 * reconciler retries such a row later; the save itself has already succeeded.
 */
@Component
public class SearchIndexWriter {

    private static final Logger LOG = LoggerFactory.getLogger(SearchIndexWriter.class);

    public static final String KIND_PROJECT_DOC = "project_doc";
    public static final String KIND_WIKI_PAGE = "wiki_page";
    public static final String KIND_WORK_ITEM_DOCUMENT = "work_item_document";

    /** Bump when {@link SearchTextExtractor} changes; the reconciler re-extracts rows written by an older version. */
    public static final int EXTRACTOR_VERSION = 1;

    /** Fallback caps tried, in order, after the full text is rejected. */
    private static final int[] FALLBACK_CHARS = {100_000, 10_000};

    private static final String UPSERT = """
            INSERT INTO document_search_index (kind, document_id, project_id, title, description, plain_text, updated_at,
                                               extractor_version)
            VALUES (?, ?, COALESCE(?, (SELECT w.project_id FROM work_items w WHERE w.id = ?)), ?, ?, ?, ?, ?)
            ON CONFLICT (kind, document_id) DO UPDATE SET
                project_id = EXCLUDED.project_id, title = EXCLUDED.title, description = EXCLUDED.description,
                plain_text = EXCLUDED.plain_text, updated_at = EXCLUDED.updated_at,
                extractor_version = EXCLUDED.extractor_version
            """;

    private final JdbcTemplate jdbc;

    public SearchIndexWriter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** @param sourceUpdatedAt the source row's {@code updated_at}, stored so the reconciler can tell a row is current. */
    public void upsert(String kind, String documentId, String projectId, String title, String description,
                       String content, OffsetDateTime sourceUpdatedAt) {
        upsert(kind, documentId, projectId, null, title, description, content, sourceUpdatedAt);
    }

    /**
     * A Work Item document's row: its Workspace is read from the Work Item inside the statement, so the save never
     * loads the Work Item (and the Edit query budget grows by this one statement only).
     */
    public void upsertForWorkItem(String kind, String documentId, String workItemId, String title, String content,
                                  OffsetDateTime sourceUpdatedAt) {
        upsert(kind, documentId, null, workItemId, title, null, content, sourceUpdatedAt);
    }

    private void upsert(String kind, String documentId, String projectId, String workItemId, String title,
                        String description, String content, OffsetDateTime sourceUpdatedAt) {
        String text = SearchTextExtractor.extract(content);
        Timestamp stamp = Timestamp.from((sourceUpdatedAt != null ? sourceUpdatedAt : OffsetDateTime.now()).toInstant());
        jdbc.execute((Connection con) -> {
            if (tryUpsert(con, kind, documentId, projectId, workItemId, title, description, text, stamp)) {
                return null;
            }
            for (int cap : FALLBACK_CHARS) {
                if (text.length() > cap
                        && tryUpsert(con, kind, documentId, projectId, workItemId, title, description, text.substring(0, cap), stamp)) {
                    LOG.warn("search index: {} {} indexed from its first {} characters only", kind, documentId, cap);
                    return null;
                }
            }
            LOG.warn("search index: {} {} could not be indexed; it stays out of search until the reconciler succeeds",
                    kind, documentId);
            try (PreparedStatement ps = con.prepareStatement(
                    "DELETE FROM document_search_index WHERE kind = ? AND document_id = ?")) {
                ps.setString(1, kind);
                ps.setString(2, documentId);
                ps.executeUpdate();
            }
            return null;
        });
    }

    /**
     * Changes only the title of an existing index row, keeping its text (a source whose text is not at hand). The row's
     * {@code updated_at} is left alone: it records which source revision the text came from, and a retitle did not
     * read the text, so moving the stamp forward would hide a stale text from the reconciler.
     */
    public void retitle(String kind, String documentId, String title) {
        jdbc.update("UPDATE document_search_index SET title = ? WHERE kind = ? AND document_id = ?",
                title, kind, documentId);
    }

    public void remove(String kind, String documentId) {
        jdbc.update("DELETE FROM document_search_index WHERE kind = ? AND document_id = ?", kind, documentId);
    }

    private boolean tryUpsert(Connection con, String kind, String documentId, String projectId, String workItemId,
                              String title, String description, String text, Timestamp stamp) throws SQLException {
        // Autocommit (the reconciler, outside a transaction): a failed statement leaves nothing to roll back.
        Savepoint savepoint = con.getAutoCommit() ? null : con.setSavepoint();
        try (PreparedStatement ps = con.prepareStatement(UPSERT)) {
            ps.setString(1, kind);
            ps.setString(2, documentId);
            ps.setString(3, projectId);
            ps.setString(4, workItemId);
            ps.setString(5, title);
            ps.setString(6, description);
            ps.setString(7, text);
            ps.setTimestamp(8, stamp);
            ps.setInt(9, EXTRACTOR_VERSION);
            ps.executeUpdate();
            if (savepoint != null) {
                con.releaseSavepoint(savepoint);
            }
            return true;
        } catch (SQLException e) {
            if (savepoint == null) {
                return false;
            }
            con.rollback(savepoint);
            return false;
        }
    }
}
