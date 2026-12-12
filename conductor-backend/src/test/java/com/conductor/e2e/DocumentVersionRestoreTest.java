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

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-147: restoring a version of a Work Item document (TP-15 to TP-19). */
class DocumentVersionRestoreTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    String projectId;
    String workItemId;
    String hash;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@vrestore.test");
        String reviewerEmail = "reviewer-" + tag + "@vrestore.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@vrestore.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "VRestore " + tag, "description", "t"))
                .get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    /** TP-15 */
    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void restoringVersion3AtVersion9MakesVersion10WithItsContentAndKeepsTheRest() {
        for (int i = 1; i <= 9; i++) {
            save("spec.md", i == 3 ? "Keep this line\nthree\n" : "Keep this line\nrev " + i + "\n");
        }
        Map comment = post("/api/v2/projects/" + projectId + "/comments", Map.of(
                "target", Map.of("workItemId", workItemId, "documentId", docId()), "content", "note",
                "anchor", Map.of("exact", "rev 9")));

        var resp = restore("spec.md", 3, hash, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(false);
        Map version = (Map) resp.getBody().get("version");
        assertThat(version.get("number")).isEqualTo(10);
        assertThat(version.get("source")).isEqualTo("restore");
        assertThat(version.get("restoredFrom")).isEqualTo(3);
        assertThat(version.get("contentHash")).isEqualTo(DocumentContent.sha256Hex("Keep this line\nthree\n"));

        var current = rest.exchange(docUrl("by-filename/spec.md"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(current.getBody().get("content")).isEqualTo("Keep this line\nthree\n");

        var list = rest.exchange(docUrl("spec.md") + "/versions", HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        List<Map> versions = (List<Map>) list.getBody().get("versions");
        assertThat(versions).extracting(v -> v.get("number")).containsExactly(10, 9, 8, 7, 6, 5, 4, 3, 2, 1);

        var comments = rest.exchange(url("/api/v2/projects/" + projectId + "/comments?workItemId=" + workItemId
                + "&documentId=" + docId()), HttpMethod.GET, new HttpEntity<>(admin), List.class);
        Map reanchored = (Map) ((List) comments.getBody()).stream()
                .filter(c -> comment.get("id").equals(((Map) c).get("id"))).findFirst().orElseThrow();
        assertThat(reanchored.get("anchorStatus")).isEqualTo("ORPHANED"); // "rev 9" is not in version 3's text
        assertThat(reanchored.get("documentHash")).isNotNull();
    }

    /** TP-16 */
    @Test
    void aReviewerOnlyMemberGets403AndANonMemberGets404AndNothingChanges() {
        save("spec.md", "one\n");
        save("spec.md", "two\n");

        assertThat(restore("spec.md", 1, hash, reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(restore("spec.md", 1, hash, outsider).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(versionCount()).isEqualTo(2);
    }

    /** TP-17 */
    @Test
    @SuppressWarnings("rawtypes")
    void aStaleBaseHashGets409WithTheCurrentHashAndNothingIsRestored() {
        save("spec.md", "one\n");
        String stale = hash;
        save("spec.md", "two\n");

        var resp = restore("spec.md", 1, stale, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(resp.getBody().get("currentContentHash")).isEqualTo(DocumentContent.sha256Hex("two\n"));
        assertThat(versionCount()).isEqualTo(2);
        var current = rest.exchange(docUrl("by-filename/spec.md"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(current.getBody().get("content")).isEqualTo("two\n");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aMissingBaseHashIsRefused400() {
        save("spec.md", "one\n");
        save("spec.md", "two\n");
        var resp = rest.exchange(docUrl("spec.md") + "/versions/1/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of(), admin), Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(versionCount()).isEqualTo(2);
    }

    /** TP-18 */
    @Test
    @SuppressWarnings("rawtypes")
    void restoringContentEqualToTheCurrentOneSucceedsAddsNothingAndSaysSo() {
        save("spec.md", "same\n");
        save("spec.md", "other\n");
        save("spec.md", "same\n");

        var resp = restore("spec.md", 1, hash, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(true);
        assertThat(resp.getBody().get("version")).isNull();
        assertThat(versionCount()).isEqualTo(3);
    }

    /** TP-19 */
    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void afterARestoreMakesVersion10TheNextSaveIsVersion11() {
        for (int i = 1; i <= 9; i++) {
            save("spec.md", "rev " + i + "\n");
        }
        assertThat(restore("spec.md", 2, hash, admin).getStatusCode()).isEqualTo(HttpStatus.OK);
        hash = DocumentContent.sha256Hex("rev 2\n");
        save("spec.md", "after\n");

        var list = rest.exchange(docUrl("spec.md") + "/versions", HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        List<Map> versions = (List<Map>) list.getBody().get("versions");
        assertThat(versions.get(0).get("number")).isEqualTo(11);
        assertThat(versions).extracting(v -> v.get("number")).doesNotHaveDuplicates().hasSize(11);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aVersionWithoutAHashCannotBeRestoredAndNothingChanges() {
        save("spec.md", "one\n");
        save("spec.md", "two\n");
        jdbc.update("UPDATE document_versions SET content_hash = NULL WHERE document_id = ? AND version_number = 1",
                docId());

        var resp = restore("spec.md", 1, hash, admin);

        assertThat(resp.getStatusCode().is5xxServerError()).isTrue();
        assertThat(versionCount()).isEqualTo(2);
    }

    @Test
    void anUnknownVersionIs404() {
        save("spec.md", "one\n");
        assertThat(restore("spec.md", 7, hash, admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    private int versionCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM document_versions WHERE document_id = ?", Integer.class,
                docId());
    }

    private String docId() {
        return jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = 'spec.md'",
                String.class, workItemId);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> restore(String filename, int number, String base,
                                                                  HttpHeaders as) {
        return rest.exchange(docUrl(filename) + "/versions/" + number + "/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", base), as), Map.class);
    }

    /** Saves with the previous save's hash as base, and remembers the new hash. */
    @SuppressWarnings("rawtypes")
    private void save(String filename, String content) {
        java.util.Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (hash != null) {
            body.put("baseContentHash", hash);
        }
        var resp = rest.exchange(docUrl(filename), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        hash = (String) resp.getBody().get("contentHash");
    }

    private String docUrl(String tail) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + tail);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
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
