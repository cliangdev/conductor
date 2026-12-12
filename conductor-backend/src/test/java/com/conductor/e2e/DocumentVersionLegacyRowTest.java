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
import org.springframework.jdbc.core.JdbcTemplate;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * TP-135: the "Before history" version of a document saved before hash-named storage stays readable, through a
 * later save, a restore and a storage move. The three shapes V213 can leave behind are built by rewriting a
 * document the API made: A text only in the row (no hash, no path), B text and hash but no object, C a mutable
 * legacy object path.
 */
class DocumentVersionLegacyRowTest extends AbstractE2ETest {

    private static final String ORIGINAL = "# Plan\n\nBefore history text.\n";
    private static final String UPDATED = "# Plan\n\nAfter the first save.\n";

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
                Map.of("email", "admin-" + tag + "@legacy.test", "password", "conductor"), Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) post("/api/v1/projects", Map.of("name", "Legacy " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        put(ORIGINAL, null);
        docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class, workItemId);
    }

    @Test
    void caseA_textOnlyInTheRow() {
        legacy(ORIGINAL, null, null);
        assertWholeHistoryReadable();
    }

    @Test
    void caseB_textAndHashButNoObject() {
        legacy(ORIGINAL, DocumentContent.sha256Hex(ORIGINAL), null);
        assertWholeHistoryReadable();
    }

    @Test
    void caseC_aMutableLegacyObjectPath_withTheTextOnlyInStorage() {
        String legacyPath = projectId + "/issues/" + workItemId + "/" + docId + "/spec.md";
        storage.upload(legacyPath, ORIGINAL.getBytes(StandardCharsets.UTF_8), "text/markdown");
        legacy(null, DocumentContent.sha256Hex(ORIGINAL), legacyPath);
        assertWholeHistoryReadable();
        assertThat(jdbc.queryForObject("SELECT storage_path FROM document_versions WHERE document_id = ? "
                + "AND version_number = 1", String.class, docId)).as("v1 now names its own immutable object")
                .isEqualTo(hashNamed(ORIGINAL));
    }

    @Test
    void aStorageMoveOfTheLegacyObjectKeepsVersionOneReadable() {
        String legacyPath = projectId + "/issues/" + workItemId + "/" + docId + "/spec.md";
        storage.upload(legacyPath, ORIGINAL.getBytes(StandardCharsets.UTF_8), "text/markdown");
        legacy(null, DocumentContent.sha256Hex(ORIGINAL), legacyPath);

        // What DocumentStorageBackfill does: write the hash-named object, repoint the row, drop the legacy object.
        storage.upload(hashNamed(ORIGINAL), ORIGINAL.getBytes(StandardCharsets.UTF_8), "text/markdown");
        jdbc.update("UPDATE documents SET storage_path = ? WHERE id = ?", hashNamed(ORIGINAL), docId);
        storage.delete(legacyPath);

        assertThat(version(1)).isEqualTo(ORIGINAL);
    }

    @Test
    void aMissingOrCorruptLegacyObjectDoesNotBlockTheSave_andTheObjectIsKept() {
        String legacyPath = projectId + "/issues/" + workItemId + "/" + docId + "/spec.md";
        legacy(null, DocumentContent.sha256Hex(ORIGINAL), legacyPath); // the object was never written: missing

        put(UPDATED, DocumentContent.sha256Hex(ORIGINAL));
        assertThat(version(2)).as("the repair save reads back").isEqualTo(UPDATED);

        // Corrupt: the row is back on its legacy path with bytes that do not hash to its hash.
        String repaired = "# Plan\n\nRepaired again.\n";
        storage.upload(legacyPath, "tampered".getBytes(StandardCharsets.UTF_8), "text/markdown");
        jdbc.update("UPDATE documents SET content = NULL, content_hash = ?, storage_path = ? WHERE id = ?",
                DocumentContent.sha256Hex(ORIGINAL), legacyPath, docId);
        put(repaired, DocumentContent.sha256Hex(ORIGINAL));

        assertThat(version(3)).isEqualTo(repaired);
        assertThat(new String(storage.download(legacyPath), StandardCharsets.UTF_8))
                .as("the unreadable legacy object is kept for manual recovery").isEqualTo("tampered");
    }

    // ---------------------------------------------------------------------------------------------------

    private void assertWholeHistoryReadable() {
        String originalHash = DocumentContent.sha256Hex(ORIGINAL);
        assertThat(version(1)).as("v1 before any save").isEqualTo(ORIGINAL);

        put(UPDATED, originalHash);
        assertThat(version(1)).as("v1 after the first save").isEqualTo(ORIGINAL);
        assertThat(version(2)).isEqualTo(UPDATED);

        var restored = rest.exchange(docUrl() + "/versions/1/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", DocumentContent.sha256Hex(UPDATED)), admin), Map.class);
        assertThat(restored.getStatusCode()).as(String.valueOf(restored.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(jdbc.queryForObject("SELECT max(version_number) FROM document_versions WHERE document_id = ?",
                Integer.class, docId)).isEqualTo(3);
        assertThat(version(3)).isEqualTo(ORIGINAL);
        assertThat(version(2)).as("v2 after the restore").isEqualTo(UPDATED);
        assertThat(version(1)).isEqualTo(ORIGINAL);
    }

    /** Rewrites the document and its first version into the state V213 leaves for a pre-storage row. */
    private void legacy(String rowText, String rowHash, String path) {
        storage.delete(hashNamed(ORIGINAL));
        jdbc.update("UPDATE documents SET content = ?, content_hash = ?, storage_path = ? WHERE id = ?",
                rowText, rowHash, path, docId);
        jdbc.update("UPDATE document_versions SET content_hash = ?, storage_path = ?, source = 'migration', "
                + "name = 'Before history' WHERE document_id = ? AND version_number = 1",
                DocumentContent.sha256Hex(ORIGINAL), path, docId);
    }

    private String hashNamed(String text) {
        return projectId + "/issues/" + workItemId + "/" + docId + "/" + DocumentContent.sha256Hex(text);
    }

    private String version(int number) {
        var resp = rest.exchange(docUrl() + "/versions/" + number, HttpMethod.GET, new HttpEntity<>(admin),
                Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return (String) resp.getBody().get("content");
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md");
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> putRaw(String content, String base) {
        Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (base != null) {
            body.put("baseContentHash", base);
        }
        return rest.exchange(docUrl(), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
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
