package com.conductor.e2e;

import com.conductor.service.DocumentContent;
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

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-144: reading one version of a Work Item document (TP-7, TP-8). */
class WorkItemDocumentVersionReadTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders outsider;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@vread.test");
        outsider = login("outsider-" + tag + "@vread.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "VRead " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void readingAVersionReturnsItsContentAndSummary_andTheCurrentDocumentIsUnchanged() {
        put("spec.md", "first draft\n");
        put("spec.md", "second draft\n");

        var resp = get("spec.md", 1, "", admin);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("content")).isEqualTo("first draft\n");
        assertThat(((Map) resp.getBody().get("version")).get("number")).isEqualTo(1);
        assertThat(((Map) resp.getBody().get("version")).get("contentHash"))
                .isEqualTo(DocumentContent.sha256Hex("first draft\n"));
        assertThat(resp.getBody()).doesNotContainKey("partial");

        var current = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId
                + "/documents/by-filename/spec.md"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(current.getBody().get("content")).isEqualTo("second draft\n");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aLineRangeReturnsNumberedLines() {
        put("spec.md", "a\nb\nc\nd\n");
        put("spec.md", "changed\n");

        var resp = get("spec.md", 1, "?offset=2&limit=2", admin);
        assertThat(resp.getBody().get("content")).isEqualTo("     2\tb\n     3\tc");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aLargeVersionIsReturnedWholeAndRawByDefault() {
        String big = ("x".repeat(99) + "\n").repeat(2_000) + "y".repeat(20_000); // over 150,000, one 20,000 line
        put("spec.md", big);
        put("spec.md", "small\n");

        var resp = get("spec.md", 1, "", admin);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("content")).isEqualTo(big);
        assertThat(resp.getBody()).doesNotContainKeys("partial", "nextOffset");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aWindowedReadOfALargeVersionIsCutAtTheCapWithANextOffset() {
        String big = ("x".repeat(99) + "\n").repeat(2_000); // 200,000 characters
        put("spec.md", big);
        put("spec.md", "small\n");

        var resp = get("spec.md", 1, "?offset=1", admin);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("partial")).isEqualTo(true);
        int next = (Integer) resp.getBody().get("nextOffset");
        assertThat(next).isBetween(1_000, 1_999);
        assertThat(((String) resp.getBody().get("content")).length()).isLessThan(150_000);

        var rest2 = get("spec.md", 1, "?offset=" + next, admin);
        assertThat((String) rest2.getBody().get("content")).startsWith(String.format("%6d\t", next));
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aMissingObjectAHashMismatchAndNoHashAreErrorsNeverOtherContent() throws Exception {
        put("spec.md", "original one\n");
        put("spec.md", "original two\n");
        put("spec.md", "original three\n");
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = 'spec.md'",
                String.class, workItemId);

        // Mismatch: the object under version 1's hash-named path now holds other bytes.
        String path = jdbc.queryForObject(
                "SELECT storage_path FROM document_versions WHERE document_id = ? AND version_number = 1",
                String.class, docId);
        Path file = Paths.get(System.getProperty("java.io.tmpdir"), "conductor-test-storage", path);
        Files.writeString(file, "tampered");
        var mismatch = get("spec.md", 1, "", admin);
        assertThat(mismatch.getStatusCode().is5xxServerError()).isTrue();
        assertThat(String.valueOf(mismatch.getBody())).doesNotContain("tampered");

        // Missing: the object is gone.
        Files.delete(file);
        assertThat(get("spec.md", 1, "", admin).getStatusCode().is5xxServerError()).isTrue();

        // No hash on the version (COND-168): it holds no content, so it reads as empty text, never a 503.
        jdbc.update("UPDATE document_versions SET content_hash = NULL WHERE document_id = ? AND version_number = 2",
                docId);
        var contentless = get("spec.md", 2, "", admin);
        assertThat(contentless.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(contentless.getBody().get("content")).isEqualTo("");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void anUnknownVersionOrDocumentIs404() {
        put("spec.md", "one\n");
        assertThat(get("spec.md", 9, "", admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(get("nope.md", 1, "", admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aNonMemberGets404() {
        put("spec.md", "one\n");
        put("spec.md", "two\n");
        assertThat(get("spec.md", 1, "", outsider).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        var list = rest.exchange(docUrl("spec.md") + "/versions", HttpMethod.GET, new HttpEntity<>(outsider),
                Map.class);
        assertThat(list.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> get(String filename, int number, String query,
                                                              HttpHeaders as) {
        return rest.exchange(docUrl(filename) + "/versions/" + number + query, HttpMethod.GET,
                new HttpEntity<>(as), Map.class);
    }

    @SuppressWarnings("rawtypes")
    private void put(String filename, String content) {
        // No base hash and no client header: the legacy last-write-wins path.
        var resp = rest.exchange(docUrl(filename), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", content, "contentType", "text/markdown"), admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).isTrue();
    }

    private String docUrl(String filename) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + filename);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth((String) login.getBody().get("accessToken"));
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
