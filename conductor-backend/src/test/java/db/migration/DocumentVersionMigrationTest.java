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
 * V213 gives every existing Work Item document one "Before history" version, from the row alone (TP-4, TP-300).
 * The database is migrated to V212, seeded, then migrated on.
 */
class DocumentVersionMigrationTest {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:18-alpine");

    @BeforeAll
    static void start() {
        POSTGRES.start();
    }

    @AfterAll
    static void stop() {
        POSTGRES.stop();
    }

    private static String sha256Sql(String literal) {
        return "encode(sha256(convert_to('" + literal + "', 'UTF8')), 'hex')";
    }

    @Test
    void everyExistingDocumentGetsOneBeforeHistoryVersionReadingBackItsContent() throws Exception {
        String url = "jdbc:postgresql://%s:%d/%s".formatted(POSTGRES.getHost(), POSTGRES.getMappedPort(5432),
                POSTGRES.getDatabaseName());
        Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).target("212").load()
                .migrate();
        String userId = UUID.randomUUID().toString();
        String projectId = UUID.randomUUID().toString();
        String itemId = UUID.randomUUID().toString();
        try (Connection c = DriverManager.getConnection(url, POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement s = c.createStatement()) {
            s.execute("INSERT INTO users (id, firebase_uid, email) VALUES ('" + userId + "', 'uid-" + userId
                    + "', '" + userId + "@example.com')");
            s.execute("INSERT INTO projects (id, name, key, created_by) VALUES ('" + projectId + "', 'P', 'k"
                    + projectId.substring(0, 6) + "', '" + userId + "')");
            s.execute("INSERT INTO work_items (id, project_id, item_type, title, created_by, sequence_number, workflow, workflow_version, current_status) VALUES ('" + itemId
                    + "', '" + projectId + "', 'PRD', 'Item', '" + userId + "', 1, 'ENGINEERING', 1, 'DRAFT')");
            // 1,000 documents in three shapes: legacy text only (no hash), text with hash, storage only (hash, no text).
            s.execute("""
                    INSERT INTO documents (id, work_item_id, filename, content_type, content, content_hash, storage_path)
                    SELECT gen_random_uuid()::text, '%s', 'doc-' || n || '.md', 'text/markdown',
                           CASE WHEN n %% 3 = 2 THEN NULL ELSE 'héllo ' || n END,
                           CASE WHEN n %% 3 = 0 THEN NULL
                                WHEN n %% 3 = 1 THEN encode(sha256(convert_to('héllo ' || n, 'UTF8')), 'hex')
                                ELSE repeat('a', 64) END,
                           CASE WHEN n %% 3 = 2 THEN 'p/' || n ELSE NULL END
                    FROM generate_series(1, 1000) n
                    """.formatted(itemId));

            Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).load().migrate();

            assertThat(one(s, "SELECT count(*) FROM documents d WHERE (SELECT count(*) FROM document_versions v "
                    + "WHERE v.document_id = d.id) <> 1")).as("documents without exactly one version").isEqualTo("0");
            assertThat(one(s, "SELECT count(*) FROM document_versions WHERE version_number = 1 AND source = 'migration' "
                    + "AND author_label = 'Conductor' AND author_id IS NULL AND name = 'Before history'"))
                    .isEqualTo("1000");
            // Legacy text row: hash computed from the text, size is its UTF-8 length ('é' is two bytes).
            assertThat(one(s, "SELECT v.content_hash FROM document_versions v JOIN documents d ON d.id = v.document_id "
                    + "WHERE d.filename = 'doc-3.md'")).isEqualTo(one(s, "SELECT " + sha256Sql("héllo 3")));
            assertThat(one(s, "SELECT v.size_bytes FROM document_versions v JOIN documents d ON d.id = v.document_id "
                    + "WHERE d.filename = 'doc-3.md'")).isEqualTo(String.valueOf("héllo 3".getBytes("UTF-8").length));
            // Hashed text row keeps its hash.
            assertThat(one(s, "SELECT v.content_hash FROM document_versions v JOIN documents d ON d.id = v.document_id "
                    + "WHERE d.filename = 'doc-4.md'")).isEqualTo(one(s, "SELECT " + sha256Sql("héllo 4")));
            // Storage row: hash from the row, pointer to the object, size not guessed.
            assertThat(one(s, "SELECT v.content_hash || ' ' || v.storage_path || ' ' || coalesce(v.size_bytes::text, 'null') "
                    + "FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.filename = 'doc-5.md'"))
                    .isEqualTo("a".repeat(64) + " p/5 null");
        }
    }

    private static String one(Statement s, String sql) throws SQLException {
        try (ResultSet rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getString(1);
        }
    }
}
