package com.conductor.search;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Writes {@code document_search_index} rows. Plain JDBC on the DataSource, which the JPA transaction
 * manager shares with the running transaction, so a row lands (or rolls back) with the save that caused it.
 */
@Component
public class SearchIndexWriter {

    public static final String KIND_PROJECT_DOC = "project_doc";
    public static final String KIND_WIKI_PAGE = "wiki_page";

    private final JdbcTemplate jdbc;

    public SearchIndexWriter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void upsert(String kind, String documentId, String projectId, String title, String description,
                       String content) {
        jdbc.update("""
                INSERT INTO document_search_index (kind, document_id, project_id, title, description, plain_text, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, now())
                ON CONFLICT (kind, document_id) DO UPDATE SET
                    project_id = EXCLUDED.project_id, title = EXCLUDED.title, description = EXCLUDED.description,
                    plain_text = EXCLUDED.plain_text, updated_at = now()
                """, kind, documentId, projectId, title, description, SearchTextExtractor.extract(content));
    }

    public void remove(String kind, String documentId) {
        jdbc.update("DELETE FROM document_search_index WHERE kind = ? AND document_id = ?", kind, documentId);
    }
}
