package db.migration;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * V222 (COND-146, TP-305): wiki pages written before it keep their text and stay readable; the columns the new
 * release needs exist; and the previous release's inserts (which know none of them) still work on the new schema.
 */
class KnowledgePageStorageMigrationTest {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:18-alpine");

    @BeforeAll
    static void start() {
        POSTGRES.start();
    }

    @AfterAll
    static void stop() {
        POSTGRES.stop();
    }

    @Test
    void oldRowsKeepTheirTextAndAnOlderBackendCanStillWrite() throws Exception {
        String url = "jdbc:postgresql://%s:%d/%s".formatted(POSTGRES.getHost(), POSTGRES.getMappedPort(5432),
                POSTGRES.getDatabaseName());
        Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).target("220").load()
                .migrate();
        String userId = UUID.randomUUID().toString();
        String projectId = UUID.randomUUID().toString();
        String pageId = UUID.randomUUID().toString();
        try (Connection c = DriverManager.getConnection(url, POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement s = c.createStatement()) {
            s.execute("INSERT INTO users (id, firebase_uid, email) VALUES ('" + userId + "', 'uid-" + userId
                    + "', '" + userId + "@example.com')");
            s.execute("INSERT INTO projects (id, name, key, created_by) VALUES ('" + projectId + "', 'P', 'k"
                    + projectId.substring(0, 6) + "', '" + userId + "')");
            s.execute("INSERT INTO knowledge_pages (id, project_id, path, page_type, frontmatter, body, content_hash) "
                    + "VALUES ('" + pageId + "', '" + projectId + "', 'old.md', 'note', '{\"type\":\"note\"}', "
                    + "'old body', repeat('a', 64))");
            s.execute("INSERT INTO knowledge_page_revisions (page_id, version, frontmatter, body, content_hash, change_kind) "
                    + "VALUES ('" + pageId + "', 1, '{\"type\":\"note\"}', 'old body', repeat('a', 64), 'CREATE')");

            Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).load().migrate();

            assertThat(one(s, "SELECT body FROM knowledge_pages WHERE id = '" + pageId + "'")).isEqualTo("old body");
            assertThat(one(s, "SELECT body FROM knowledge_page_revisions WHERE page_id = '" + pageId + "'"))
                    .isEqualTo("old body");
            assertThat(one(s, "SELECT coalesce(storage_path, 'none') || coalesce(source, 'none') "
                    + "FROM knowledge_page_revisions WHERE page_id = '" + pageId + "'")).isEqualTo("nonenone");

            // The previous release's insert shape, with no new column: still accepted.
            s.execute("INSERT INTO knowledge_pages (id, project_id, path, page_type, frontmatter, body, content_hash) "
                    + "VALUES (gen_random_uuid()::text, '" + projectId + "', 'older-backend.md', 'note', "
                    + "'{\"type\":\"note\"}', 'x', repeat('b', 64))");
            // The new release's shape: no row text, a pointer, and revision history fields.
            s.execute("INSERT INTO knowledge_pages (id, project_id, path, page_type, content_hash, storage_path, size_bytes) "
                    + "VALUES (gen_random_uuid()::text, '" + projectId + "', 'new.md', 'note', repeat('c', 64), "
                    + "'p/knowledge/x/" + "c".repeat(64) + "', 12)");
            s.execute("INSERT INTO knowledge_page_revisions (page_id, version, content_hash, storage_path, size_bytes, "
                    + "source, name, restored_from, author_label, change_kind) VALUES ('" + pageId + "', 2, repeat('c', 64), "
                    + "'p/knowledge/x/" + "c".repeat(64) + "', 12, 'agent', 'Named', 1, 'librarian', 'UPDATE')");
            assertThat(one(s, "SELECT count(*) FROM knowledge_pages WHERE project_id = '" + projectId + "' AND body IS NULL"))
                    .isEqualTo("1");
        }
    }

    private static String one(Statement s, String sql) throws SQLException {
        try (ResultSet rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getString(1);
        }
    }
}
