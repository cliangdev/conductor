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

/** COND-174: "Changed since you reviewed" on a review verdict (TP-43, 44, 46, 48, 111). */
@SuppressWarnings({"unchecked", "rawtypes"})
class ReviewStalenessTest extends AbstractE2ETest {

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

    /** TP-43 */
    @Test
    void anAgentSaveAfterApprovalAtV4MakesTheVerdictStaleNamingTheDocumentAndVersions() {
        for (int i = 1; i <= 4; i++) {
            save(PRD, "rev " + i + "\n", admin);
        }
        approve();
        assertThat(onlyReview().get("stale")).isEqualTo(false);

        save(PRD, "rev 5\n", agent);

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(true);
        List<Map> changed = (List<Map>) review.get("changedDocuments");
        assertThat(changed).hasSize(1);
        assertThat(changed.get(0)).containsEntry("filename", PRD).containsEntry("change", "changed")
                .containsEntry("fromVersion", 4).containsEntry("toVersion", 5);
        assertThat(changed.get(0).get("documentId")).isEqualTo(docId(PRD));
        assertThat(review.get("verdict")).isEqualTo("APPROVED");
        assertThat(review.get("current")).isEqualTo(true);
    }

    /** TP-44 web */
    @Test
    void aWebSaveMakesTheVerdictStale() {
        save(PRD, "one\n", admin);
        approve();
        save(PRD, "two\n", admin);
        assertThat(onlyReview().get("stale")).isEqualTo(true);
    }

    /** TP-44 suggestion */
    @Test
    void anAcceptedSuggestionMakesTheVerdictStale() {
        save(PRD, "# Plan\n\nShip in March.\n", admin);
        approve();
        Map<String, Object> sug = post("/api/v2/projects/" + projectId + "/comments", Map.of(
                "target", Map.of("workItemId", workItemId, "documentId", docId(PRD)),
                "content", "Suggesting",
                "anchor", Map.of("exact", "Ship in March.", "prefix", "Plan\n\n", "suffix", "\n"),
                "suggestion", Map.of("text", "Ship in April.")));
        post("/api/v2/projects/" + projectId + "/comments/" + sug.get("id") + "/suggestion-decision",
                Map.of("decision", "ACCEPT"));

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(true);
        assertThat(((List<Map>) review.get("changedDocuments")).get(0)).containsEntry("fromVersion", 1)
                .containsEntry("toVersion", 2);
    }

    /** TP-44 restore */
    @Test
    void aRestoreMakesTheVerdictStale() {
        save(PRD, "one\n", admin);
        save(PRD, "two\n", admin);
        approve();
        post(doc(PRD) + "/versions/1/restore", Map.of("baseContentHash", DocumentContent.sha256Hex("two\n")));

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(true);
        assertThat(((List<Map>) review.get("changedDocuments")).get(0)).containsEntry("fromVersion", 2)
                .containsEntry("toVersion", 3);
    }

    /** TP-46 */
    @Test
    void aNewVerdictFromTheSameReviewerIsNotStaleAndOnlyTheLatestIsListed() {
        save(PRD, "one\n", admin);
        approve();
        save(PRD, "two\n", admin);
        assertThat(onlyReview().get("stale")).isEqualTo(true);

        post(wi() + "/reviews", Map.of("verdict", "COMMENTED", "body", "second look"));

        Map review = onlyReview();
        assertThat(review.get("verdict")).isEqualTo("COMMENTED");
        assertThat(review.get("stale")).isEqualTo(false);
        assertThat((List) review.get("changedDocuments")).isEmpty();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM review_document_snapshots WHERE review_id IN"
                + " (SELECT id FROM reviews WHERE work_item_id = ?)", Integer.class, workItemId)).isEqualTo(1);
    }

    @Test
    void aDocumentAddedOrRemovedAfterTheVerdictMakesItStale() {
        save("a.md", "a\n", admin);
        approve();
        save("b.md", "b\n", admin);
        Map review = onlyReview();
        assertThat(((List<Map>) review.get("changedDocuments")).get(0)).containsEntry("filename", "b.md")
                .containsEntry("change", "added");

        jdbc.update("UPDATE documents SET deleted_at = now() WHERE work_item_id = ? AND filename = 'a.md'",
                workItemId);
        List<Map> changed = (List<Map>) onlyReview().get("changedDocuments");
        assertThat(changed).extracting(c -> c.get("filename") + ":" + c.get("change"))
                .containsExactly("a.md:removed", "b.md:added");
    }

    @Test
    void aDocumentAddedToAnItemThatHadNoneAtVerdictTimeMakesItStale() {
        approve();
        assertThat(onlyReview().get("stale")).isEqualTo(false);
        save("a.md", "a\n", admin);
        assertThat(onlyReview().get("stale")).isEqualTo(true);
    }

    @Test
    void editingTheDescriptionDoesNotMakeAVerdictStale() {
        save(PRD, "one\n", admin);
        approve();
        jdbc.update("UPDATE work_items SET title = 'Renamed' WHERE id = ?", workItemId);
        assertThat(onlyReview().get("stale")).isEqualTo(false);
    }

    /** TP-48 and TP-111 */
    @Test
    void aVerdictWithNoSnapshotIsNeverStale() {
        save(PRD, "one\n", admin);
        approve();
        jdbc.update("UPDATE reviews SET documents_snapshot_at = NULL WHERE work_item_id = ?", workItemId);
        jdbc.update("DELETE FROM review_document_snapshots WHERE review_id IN"
                + " (SELECT id FROM reviews WHERE work_item_id = ?)", workItemId);
        save(PRD, "two\n", admin);

        Map review = onlyReview();
        assertThat(review.get("stale")).isEqualTo(false);
        assertThat((List) review.get("changedDocuments")).isEmpty();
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
