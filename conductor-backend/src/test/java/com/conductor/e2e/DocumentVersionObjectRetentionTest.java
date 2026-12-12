package com.conductor.e2e;

import com.conductor.service.DocumentContent;
import com.conductor.service.StorageService;
import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** A refused or failed save never deletes a hash-named object, because an earlier version may point at it. */
class DocumentVersionObjectRetentionTest extends AbstractE2ETest {

    private static final String A = "first\n";
    private static final String X = "text X\n";
    private static final String Y = "text Y\n";

    @Autowired JdbcTemplate jdbc;
    @Autowired StorageService storage;

    HttpHeaders admin;
    String projectId;
    String workItemId;
    String docId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@retain.test", "password", "conductor"), Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) post("/api/v1/projects", Map.of("name", "Retain " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        put(A, null);
        put(X, DocumentContent.sha256Hex(A)); // v2
        put(Y, DocumentContent.sha256Hex(X)); // v3, the row is now at Y
        docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class, workItemId);
    }

    @Test
    void aStaleBaseSaveOfEarlierContentIs409_andTheEarlierVersionStillReads() {
        var stale = putRaw(X, DocumentContent.sha256Hex(A));

        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(storage.download(objectOf(X))).isNotNull();
        assertThat(version(2)).isEqualTo(X);
    }

    @Test
    void aRevertSaveWhoseCommitFails_neverDeletesTheObjectAnEarlierVersionUses() {
        failVersionInserts(() -> {
            // A valid base: typing text X again is a new save, and its upload finds P_X already there.
            var failed = putRaw(X, DocumentContent.sha256Hex(Y));
            assertThat(failed.getStatusCode().is5xxServerError()).isTrue();
        });

        assertThat(storage.download(objectOf(X))).isNotNull();
        assertThat(version(2)).isEqualTo(X);
        assertThat(version(3)).isEqualTo(Y);
    }

    private void failVersionInserts(Runnable body) {
        jdbc.execute("CREATE OR REPLACE FUNCTION fail_save_x() RETURNS trigger AS $$ BEGIN "
                + "RAISE EXCEPTION 'version write refused'; END $$ LANGUAGE plpgsql");
        jdbc.execute("CREATE TRIGGER fail_save BEFORE INSERT ON document_versions FOR EACH ROW "
                + "WHEN (NEW.document_id = '" + docId + "') EXECUTE FUNCTION fail_save_x()");
        try {
            body.run();
        } finally {
            jdbc.execute("DROP TRIGGER fail_save ON document_versions");
            jdbc.execute("DROP FUNCTION fail_save_x()");
        }
    }

    @Test
    void aStaleRestore_andARestoreWhoseCommitFails_neverDeleteAnObject() {
        var stale = rest.exchange(docUrl() + "/versions/2/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", DocumentContent.sha256Hex(A)), admin), Map.class);
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(version(2)).isEqualTo(X);

        jdbc.execute("CREATE OR REPLACE FUNCTION fail_restore_x() RETURNS trigger AS $$ BEGIN "
                + "RAISE EXCEPTION 'version write refused'; END $$ LANGUAGE plpgsql");
        jdbc.execute("CREATE TRIGGER fail_restore BEFORE INSERT ON document_versions FOR EACH ROW "
                + "WHEN (NEW.document_id = '" + docId + "') EXECUTE FUNCTION fail_restore_x()");
        try {
            var failed = rest.exchange(docUrl() + "/versions/2/restore", HttpMethod.POST,
                    new HttpEntity<>(Map.of("baseContentHash", DocumentContent.sha256Hex(Y)), admin), Map.class);
            assertThat(failed.getStatusCode().is5xxServerError()).isTrue();
        } finally {
            jdbc.execute("DROP TRIGGER fail_restore ON document_versions");
            jdbc.execute("DROP FUNCTION fail_restore_x()");
        }

        assertThat(storage.download(objectOf(X))).isNotNull();
        assertThat(storage.download(objectOf(Y))).isNotNull();
        assertThat(version(2)).isEqualTo(X);
        assertThat(version(3)).isEqualTo(Y);
    }

    private String objectOf(String text) {
        return projectId + "/issues/" + workItemId + "/" + docId + "/" + DocumentContent.sha256Hex(text);
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md");
    }

    @SuppressWarnings("unchecked")
    private String version(int number) {
        var resp = rest.exchange(docUrl() + "/versions/" + number, HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return (String) resp.getBody().get("content");
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> putRaw(String content, String base) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (base != null) {
            body.put("baseContentHash", base);
        }
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(admin);
        headers.add("X-Conductor-Client", "test");
        return rest.exchange(docUrl(), HttpMethod.PUT, new HttpEntity<>(body, headers), Map.class);
    }

    private void put(String content, String base) {
        var resp = putRaw(content, base);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
