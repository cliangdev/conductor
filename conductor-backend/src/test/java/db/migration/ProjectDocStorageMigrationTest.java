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
 * V223 (COND-149, TP-304): Project Docs and versions written before it keep their text and numbers and stay
 * readable; the columns the new release needs exist; and the previous release's inserts (which know none of them)
 * still work on the new schema.
 */
class ProjectDocStorageMigrationTest {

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
        Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).target("222").load()
                .migrate();
        String userId = UUID.randomUUID().toString();
        String projectId = UUID.randomUUID().toString();
        String docId = UUID.randomUUID().toString();
        try (Connection c = DriverManager.getConnection(url, POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement s = c.createStatement()) {
            s.execute("INSERT INTO users (id, firebase_uid, email) VALUES ('" + userId + "', 'uid-" + userId
                    + "', '" + userId + "@example.com')");
            s.execute("INSERT INTO projects (id, name, key, created_by) VALUES ('" + projectId + "', 'P', 'k"
                    + projectId.substring(0, 6) + "', '" + userId + "')");
            s.execute("INSERT INTO project_docs (id, project_id, title, content, created_by, updated_by) VALUES ('"
                    + docId + "', '" + projectId + "', 'Old', 'old text', '" + userId + "', '" + userId + "')");
            s.execute("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES ('" + docId
                    + "', 1, 'old text', '" + userId + "')");
            s.execute("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES ('" + docId
                    + "', 2, 'older text', '" + userId + "')");

            Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).load().migrate();

            assertThat(one(s, "SELECT content FROM project_docs WHERE id = '" + docId + "'")).isEqualTo("old text");
            assertThat(one(s, "SELECT string_agg(version_number || ':' || content, ',' ORDER BY version_number) "
                    + "FROM doc_versions WHERE doc_id = '" + docId + "'")).isEqualTo("1:old text,2:older text");
            assertThat(one(s, "SELECT coalesce(storage_path, 'none') || coalesce(source, 'none') "
                    + "FROM doc_versions WHERE doc_id = '" + docId + "' AND version_number = 1")).isEqualTo("nonenone");

            // The previous release's insert shape, with no new column: still accepted.
            s.execute("INSERT INTO doc_versions (doc_id, version_number, content, author_label) VALUES ('" + docId
                    + "', 3, 'from the older backend', 'Agent')");
            // The new release's shape: no row text, a pointer, and history fields.
            s.execute("INSERT INTO doc_versions (doc_id, version_number, content_hash, storage_path, size_bytes, source, "
                    + "name, restored_from, author_id) VALUES ('" + docId + "', 4, repeat('c', 64), '"
                    + projectId + "/docs/" + docId + "/" + "c".repeat(64) + "', 12, 'web', 'Named', 1, '" + userId + "')");
            s.execute("UPDATE project_docs SET content = NULL, content_hash = repeat('c', 64), storage_path = 'p/docs/x/"
                    + "c".repeat(64) + "', size_bytes = 12 WHERE id = '" + docId + "'");
            assertThat(one(s, "SELECT count(*) FROM doc_versions WHERE doc_id = '" + docId + "' AND content IS NULL"))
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
