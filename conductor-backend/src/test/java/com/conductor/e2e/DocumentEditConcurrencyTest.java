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
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-126: an edit on a stale base is refused and never rebased, even when it would apply cleanly. Over HTTP
 * against real Postgres: the reviewer saves through the PUT the web app uses, the agent edits through the PATCH.
 */
class DocumentEditConcurrencyTest extends AbstractE2ETest {

    private static final String V0 = "# Plan\n\nIntro paragraph.\n\nShipping date is March.\n\nClosing paragraph.";
    private static final String NAME = "prd.html";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String projectId;
    String workItemId;
    String documentId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@doc-conc.test", "password", "conductor"), Map.class);
        admin = bearer((String) login.getBody().get("accessToken"));
        projectId = (String) post("/api/v1/projects", Map.of("name", "Conc " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        documentId = put(NAME, V0, null).getBody().get("id").toString();
    }

    /** TP-24 */
    @Test
    @SuppressWarnings("rawtypes")
    void aReviewersChangeToAnotherParagraphMakesTheAgentsOldHashEditA409WithTheCurrentHashAndSavesNothing() {
        String h0 = DocumentContent.sha256Hex(V0);
        String reviewed = V0.replace("Intro paragraph.", "Intro paragraph, reworded by the reviewer.");
        assertThat(put(NAME, reviewed, h0).getStatusCode()).isEqualTo(HttpStatus.OK);
        String h1 = DocumentContent.sha256Hex(reviewed);
        var before = snapshot();

        ResponseEntity<Map> refused = edit(h0, List.of(e("March", "April")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).containsEntry("currentContentHash", h1);
        assertThat(refused.getBody().get("detail")).isInstanceOf(String.class);
        assertThat(refused.getBody().toString()).doesNotContain("reworded").doesNotContain("Closing")
                .doesNotContain("Shipping");
        assertThat(snapshot()).isEqualTo(before);
        assertThat(stored()).isEqualTo(reviewed);
    }

    /** TP-25 */
    @Test
    @SuppressWarnings("rawtypes")
    void afterThe409TheSameEditResentWithTheNewHashSavesAndKeepsTheReviewersChange() {
        String h0 = DocumentContent.sha256Hex(V0);
        String reviewed = V0.replace("Intro paragraph.", "Intro paragraph, reworded by the reviewer.");
        put(NAME, reviewed, h0);
        String h1 = DocumentContent.sha256Hex(reviewed);
        assertThat(edit(h0, List.of(e("March", "April"))).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);

        ResponseEntity<Map> ok = edit(h1, List.of(e("March", "April")));

        String expected = "# Plan\n\nIntro paragraph, reworded by the reviewer.\n\nShipping date is April.\n\n"
                + "Closing paragraph.";
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
        assertThat(stored()).isEqualTo(expected);
        var get = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId
                + "/documents/by-filename/" + NAME), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(get.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
    }

    /** TP-25 variant: the reviewer changed the very text the agent wanted: new hash, but no match any more. */
    @Test
    @SuppressWarnings("rawtypes")
    void ifTheReviewerChangedTheAgentsOldTextTheResendIs422AndNothingIsSaved() {
        String h0 = DocumentContent.sha256Hex(V0);
        String reviewed = V0.replace("March", "May");
        put(NAME, reviewed, h0);
        var before = snapshot();

        ResponseEntity<Map> refused = edit(DocumentContent.sha256Hex(reviewed), List.of(e("March", "April")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(snapshot()).isEqualTo(before);
    }

    /** TP-26: recreated with different content, the old hash is refused. */
    @Test
    @SuppressWarnings("rawtypes")
    void aDocumentDeletedAndRecreatedWithOtherContentRejectsTheOldHashEdit() {
        String h0 = DocumentContent.sha256Hex(V0);
        delete(NAME);
        String recreated = "# Plan v2\n\nShipping date is March.";
        assertThat(put(NAME, recreated, null).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        var before = snapshot();

        ResponseEntity<Map> refused = edit(h0, List.of(e("March", "April")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).containsEntry("currentContentHash", DocumentContent.sha256Hex(recreated));
        assertThat(snapshot()).isEqualTo(before);
    }

    /**
     * Characterization of a limit, not a guarantee: the only version marker in the request is the content hash, so
     * a document recreated with byte-identical content is the same document to the server and the edit applies.
     */
    @Test
    @SuppressWarnings("rawtypes")
    void aDocumentRecreatedWithIdenticalContentHasTheSameHashSoTheOldHashEditApplies() {
        String h0 = DocumentContent.sha256Hex(V0);
        delete(NAME);
        put(NAME, V0, null);

        ResponseEntity<Map> ok = edit(h0, List.of(e("March", "April")));

        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored()).contains("Shipping date is April.");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aDocumentDeletedAndNotRecreatedIs404() {
        String h0 = DocumentContent.sha256Hex(V0);
        delete(NAME);
        assertThat(edit(h0, List.of(e("March", "April"))).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void anEditRacingADeleteSavesBeforeItOrGets404AndNeverResurrectsTheRow() throws Exception {
        for (int round = 0; round < 6; round++) {
            String name = "race-" + round + ".md";
            put(name, "alpha " + round, null);
            String hash = DocumentContent.sha256Hex("alpha " + round);
            List<ResponseEntity<Map>> results = race(
                    () -> editNamed(name, hash, List.of(e("alpha", "beta"))),
                    () -> {
                        var r = rest.exchange(docUrl(name), HttpMethod.DELETE, new HttpEntity<>(admin), Map.class);
                        return ResponseEntity.status(r.getStatusCode()).<Map>body(Map.of());
                    });
            assertThat(results.get(0).getStatusCode()).isIn(HttpStatus.OK, HttpStatus.NOT_FOUND);
            assertThat(results.get(1).getStatusCode().is2xxSuccessful()).isTrue();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = ? "
                    + "AND deleted_at IS NULL", Integer.class, workItemId, name)).isZero();
        }
    }

    /** Never rebases: every edit still matches the current text, and the batch is refused all the same. */
    @Test
    @SuppressWarnings("rawtypes")
    void aBatchWhoseEditsAllStillMatchIsRefusedWhenTheBaseIsStale() {
        String h0 = DocumentContent.sha256Hex(V0);
        put(NAME, V0 + "\n\nAppended by the reviewer.", h0);
        var before = snapshot();

        ResponseEntity<Map> refused = edit(h0, List.of(e("March", "April"), e("Intro", "Opening")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(snapshot()).isEqualTo(before);
    }

    /** The hash check comes first: a stale caller learns nothing about the current text from a 422. */
    @Test
    @SuppressWarnings("rawtypes")
    void aStaleBaseWithATextThatMatchesNothingIs409Not422() {
        String h0 = DocumentContent.sha256Hex(V0);
        put(NAME, V0 + " more", h0);

        ResponseEntity<Map> refused = edit(h0, List.of(e("not anywhere in the document", "x")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).doesNotContainKeys("editIndex", "matchCount");
    }

    // ---------------------------------------------------------------------------------------------------

    @SuppressWarnings("rawtypes")
    private List<ResponseEntity<Map>> race(Callable<ResponseEntity<Map>> a, Callable<ResponseEntity<Map>> b)
            throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<ResponseEntity<Map>>> futures = new ArrayList<>();
            for (var call : List.of(a, b)) {
                futures.add(pool.submit(() -> {
                    go.await();
                    return call.call();
                }));
            }
            go.countDown();
            List<ResponseEntity<Map>> out = new ArrayList<>();
            for (var f : futures) {
                out.add(f.get(60, TimeUnit.SECONDS));
            }
            return out;
        } finally {
            pool.shutdownNow();
        }
    }

    private static Map<String, Object> e(String oldText, String newText) {
        return Map.of("oldText", oldText, "newText", newText);
    }

    private String docUrl(String filename) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + filename);
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> put(String filename, String content, String base) {
        Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/html"));
        if (base != null) {
            body.put("baseContentHash", base);
        }
        return rest.exchange(docUrl(filename), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
    }

    private void delete(String filename) {
        var r = rest.exchange(docUrl(filename), HttpMethod.DELETE, new HttpEntity<>(admin), Map.class);
        assertThat(r.getStatusCode().is2xxSuccessful()).as(String.valueOf(r.getBody())).isTrue();
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> edit(String base, List<Map<String, Object>> edits) {
        return editNamed(NAME, base, edits);
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> editNamed(String filename, String base, List<Map<String, Object>> edits) {
        return rest.exchange(docUrl(filename), HttpMethod.PATCH,
                new HttpEntity<>(Map.of("baseContentHash", base, "edits", edits), admin), Map.class);
    }

    private String stored() {
        return com.conductor.support.StoredDocuments.text(jdbc, "work_item_id = ? AND filename = ? AND deleted_at IS NULL",
                workItemId, NAME);
    }

    private List<Map<String, Object>> snapshot() {
        List<Map<String, Object>> rows = new ArrayList<>(jdbc.queryForList(
                "SELECT * FROM documents WHERE work_item_id = ? AND filename = ?", workItemId, NAME));
        rows.addAll(jdbc.queryForList("SELECT * FROM comments WHERE document_id IN "
                + "(SELECT id FROM documents WHERE work_item_id = ? AND filename = ?) ORDER BY id", workItemId, NAME));
        return rows;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private static HttpHeaders bearer(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
