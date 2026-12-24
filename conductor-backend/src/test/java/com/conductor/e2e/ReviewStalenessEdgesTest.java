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

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-192: edges of "Changed since you reviewed": restores, added and removed documents, renames (TP-45, 47, 49). */
@SuppressWarnings({"unchecked", "rawtypes"})
class ReviewStalenessEdgesTest extends AbstractE2ETest {

    private static final String PRD = "prd.html";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders agent;
    String projectId;
    String workItemId;
    String adminId;
    String hash;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        String email = "admin-" + tag + "@stale.test";
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) post("/api/v1/projects", Map.of("name", "Stale " + tag, "description", "t")).get("id");
        agent = new HttpHeaders();
        agent.setBearerAuth((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "agent-" + tag)).get("key"));
        agent.setContentType(MediaType.APPLICATION_JSON);
        adminId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, email);
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        post(wi() + "/reviewers", Map.of("userId", adminId));
    }

    /** TP-45 */
    @Test
    void restoringTheReviewedVersionClearsTheFlag() {
        for (int i = 1; i <= 4; i++) {
            save(PRD, "rev " + i + "\n", admin);
        }
        approve();
        save(PRD, "rev 5\n", admin);
        assertThat(onlyReview().get("stale")).isEqualTo(true);

        post(doc(PRD) + "/versions/4/restore", Map.of("baseContentHash", DocumentContent.sha256Hex("rev 5\n")));

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(false);
        assertThat((List) review.get("changedDocuments")).isEmpty();
    }

    /** TP-47: created after the verdict is named as added, with its filename. */
    @Test
    void aDocumentCreatedAfterTheVerdictIsNamedAsAdded() {
        save("a.md", "a\n", admin);
        approve();
        save("new.md", "n\n", admin);

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(true);
        List<Map> changed = (List<Map>) review.get("changedDocuments");
        assertThat(changed).hasSize(1);
        assertThat(changed.get(0)).containsEntry("filename", "new.md").containsEntry("change", "added")
                .containsEntry("documentId", docId("new.md"));
    }

    /** TP-47: deleted (to Trash) after the verdict is named as removed, under the filename it had then. */
    @Test
    void aDocumentTrashedAfterTheVerdictIsNamedAsRemovedUnderItsVerdictTimeName() {
        save("a.md", "a\n", admin);
        save("keep.md", "k\n", admin);
        approve();
        String id = docId("a.md");
        assertThat(exchange(HttpMethod.DELETE, url(wi() + "/documents/" + id)).getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);

        List<Map> changed = (List<Map>) onlyReview().get("changedDocuments");
        assertThat(changed).hasSize(1);
        assertThat(changed.get(0)).containsEntry("filename", "a.md").containsEntry("change", "removed")
                .containsEntry("documentId", id);
    }

    /** TP-47: a rename alone (same id, same content) does not flag. */
    @Test
    void aRenameAloneDoesNotFlagTheVerdict() {
        save("old.md", "same\n", admin);
        approve();
        post(wi() + "/documents/" + docId("old.md") + "/rename", Map.of("filename", "fresh.md"));

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(false);
        assertThat((List) review.get("changedDocuments")).isEmpty();
    }

    /** TP-47: a rename plus a content change flags it as changed, found by id. */
    @Test
    void aRenameWithAContentChangeFlagsItAsChangedUnderTheNewName() {
        save("old.md", "same\n", admin);
        approve();
        String id = docId("old.md");
        post(wi() + "/documents/" + id + "/rename", Map.of("filename", "fresh.md"));
        save("fresh.md", "different\n", admin);

        List<Map> changed = (List<Map>) onlyReview().get("changedDocuments");
        assertThat(changed).hasSize(1);
        assertThat(changed.get(0)).containsEntry("filename", "fresh.md").containsEntry("change", "changed")
                .containsEntry("documentId", id);
    }

    /** TP-49 */
    @Test
    void restoringATrashedDocumentWithTheReviewedContentClearsItsRemovedPart() {
        save("a.md", "a\n", admin);
        save("b.md", "b\n", admin);
        approve();
        String idA = docId("a.md");
        String idB = docId("b.md");
        exchange(HttpMethod.DELETE, url(wi() + "/documents/" + idA));
        exchange(HttpMethod.DELETE, url(wi() + "/documents/" + idB));
        assertThat((List<Map>) onlyReview().get("changedDocuments")).hasSize(2);

        post("/api/v1/projects/" + projectId + "/trash/work_item_document/" + idA + "/restore", Map.of());

        List<Map> changed = (List<Map>) onlyReview().get("changedDocuments");
        assertThat(changed).hasSize(1);
        assertThat(changed.get(0)).containsEntry("filename", "b.md").containsEntry("change", "removed");
    }

    /** TP-49: restored under a different name (the old one was taken) is still the same document, so not flagged. */
    @Test
    void aTrashedDocumentRestoredUnderAnotherNameIsNotFlagged() {
        save("a.md", "a\n", admin);
        approve();
        String idA = docId("a.md");
        exchange(HttpMethod.DELETE, url(wi() + "/documents/" + idA));
        hashes.remove("a.md");
        save("a.md", "other\n", admin);
        post("/api/v1/projects/" + projectId + "/trash/work_item_document/" + idA + "/restore", Map.of());

        List<Map> changed = (List<Map>) onlyReview().get("changedDocuments");
        assertThat(changed).extracting(c -> c.get("change") + ":" + c.get("documentId"))
                .containsExactly("added:" + docId("a.md"));
    }

    private org.springframework.http.ResponseEntity<String> exchange(HttpMethod method, String url) {
        return rest.exchange(url, method, new HttpEntity<>(admin), String.class);
    }

    private void approve() {
        post(wi() + "/reviews", Map.of("verdict", "APPROVED"));
    }

    private Map onlyReview() {
        var resp = rest.exchange(url(wi() + "/reviews"), HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody()).hasSize(1);
        return (Map) resp.getBody().get(0);
    }

    private String wi() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId;
    }

    private String doc(String filename) {
        return url(wi() + "/documents/" + filename);
    }

    private String docId(String filename) {
        return jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = ?", String.class,
                workItemId, filename);
    }

    private final Map<String, String> hashes = new HashMap<>();

    private void save(String filename, String content, HttpHeaders as) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content,
                "contentType", filename.endsWith(".html") ? "text/html" : "text/markdown"));
        if (hashes.containsKey(filename)) {
            body.put("baseContentHash", hashes.get(filename));
        }
        var resp = rest.exchange(doc(filename), HttpMethod.PUT, new HttpEntity<>(body, as), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        hashes.put(filename, (String) resp.getBody().get("contentHash"));
    }

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path.startsWith("http") ? path.substring(path.indexOf("/api")) : path),
                HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }
}
