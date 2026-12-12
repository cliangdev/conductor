package db.migration;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** V220 fills document_search_index from existing Project Docs and live wiki pages. */
class SearchIndexMigrationTest {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:18-alpine");

    @BeforeAll
    static void start() { POSTGRES.start(); }

    @AfterAll
    static void stop() { POSTGRES.stop(); }

    @Test
    void fillsEntriesForExistingProjectDocsAndLiveWikiPagesOnly() throws Exception {
        String url = POSTGRES.getJdbcUrl();
        Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).target("212").load().migrate();
        try (Connection c = DriverManager.getConnection(url, POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement s = c.createStatement()) {
            String user = UUID.randomUUID().toString();
            s.execute("INSERT INTO users (id, firebase_uid, email) VALUES ('%s', 'uid-%s', '%s@example.com')".formatted(user, user, user));
            String project = UUID.randomUUID().toString();
            s.execute("INSERT INTO projects (id, name, key, created_by) VALUES ('%s', 'P', '%s', '%s')".formatted(project, project.substring(0, 8), user));
            s.execute("INSERT INTO project_docs (id, project_id, title, content, created_by, updated_by) VALUES ('doc-1', '%s', 'Doc One', 'narwhal facts', '%s', '%s')".formatted(project, user, user));
            s.execute("INSERT INTO knowledge_pages (id, project_id, path, page_type, title, description, frontmatter, body, content_hash) VALUES ('pg-live', '%s', 'a.md', 'note', 'Live', 'desc', '{}', 'walrus body', 'h')".formatted(project));
            s.execute("INSERT INTO knowledge_pages (id, project_id, path, page_type, title, frontmatter, body, content_hash, deleted) VALUES ('pg-dead', '%s', 'b.md', 'note', 'Dead', '{}', 'walrus gone', 'h', true)".formatted(project));

            Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword()).load().migrate();

            assertThat(one(s, "SELECT count(*) FROM document_search_index WHERE project_id = '" + project + "'")).isEqualTo("2");
            assertThat(one(s, "SELECT count(*) FROM document_search_index WHERE kind='project_doc' AND document_id='doc-1' AND search_vector @@ websearch_to_tsquery('english','narwhal')")).isEqualTo("1");
            assertThat(one(s, "SELECT count(*) FROM document_search_index WHERE kind='wiki_page' AND document_id='pg-live' AND search_vector @@ websearch_to_tsquery('english','walrus')")).isEqualTo("1");
            assertThat(one(s, "SELECT count(*) FROM document_search_index WHERE document_id='pg-dead'")).isEqualTo("0");
        }
    }

    private static String one(Statement s, String sql) throws Exception {
        try (ResultSet rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getString(1);
        }
    }
}
