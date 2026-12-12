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
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Overwriting an existing document needs the hash of the version the caller read (AC-P0-3.2, 3.3, 3.7): none is a
 * 428, a stale one a 409 with {@code currentContentHash}, and in both cases nothing is written. Creating needs no
 * hash. Everything runs over HTTP against real Postgres.
 */
class DocumentBaseHashRequiredTest extends AbstractE2ETest {

    private static final String V1 = "# Plan\nKeep this line\nShipping date is March\n";

    @Autowired JdbcTemplate jdbc;

    /** Identifies itself, as CLI 0.71 and the web app do: held to the base hash. */
    HttpHeaders admin;
    /** Sends no X-Conductor-Client, as CLI 0.69 and older do. */
    HttpHeaders legacy;
    String projectId;
    String workItemId;
    String documentId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@hash-required.test", "password", "conductor"), Map.class);
        legacy = bearer((String) login.getBody().get("accessToken"));
        admin = bearer((String) login.getBody().get("accessToken"));
        admin.set("X-Conductor-Client", "cli/0.71.0");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Hash " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        documentId = (String) put("spec.md", Map.of("content", V1, "contentType", "text/markdown"), admin)
                .getBody().get("id");
    }

    /** TP-12 */
    @Test
    void anOverwriteWithoutABaseHashIs428AndChangesNothing() {
        Map<String, Object> comment = commentOnQuote();
        var before = snapshot();

        var refused = put("spec.md", Map.of("content", "# Replaced\n", "contentType", "text/markdown"), admin);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        assertThat(String.valueOf(refused.getBody().get("detail"))).contains("Read it first").contains("baseContentHash");
        assertThat(refused.getBody().toString()).doesNotContain("Replaced");
        assertThat(snapshot()).as("row and comments untouched").isEqualTo(before);
        assertThat(comment).isNotEmpty();
    }

    /** TP-12, decision: identical content without a hash is still a 428, not a probe. */
    @Test
    void identicalContentWithoutABaseHashIsAlso428() {
        var before = snapshot();
        var refused = put("spec.md", Map.of("content", V1, "contentType", "text/markdown"), admin);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void aBlankBaseHashIsTreatedAsMissing() {
        var refused = put("spec.md", Map.of("content", "x", "contentType", "text/markdown", "baseContentHash", " "), admin);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
    }

    /** TP-13 */
    @Test
    void aStaleBaseHashIs409WithTheCurrentHashAndNoContent() {
        var before = snapshot();
        String stale = DocumentContent.sha256Hex("something older");

        var refused = put("spec.md", Map.of("content", "# Replaced\n", "contentType", "text/markdown",
                "baseContentHash", stale), admin);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(DocumentContent.sha256Hex(V1));
        assertThat(refused.getBody().get("detail")).isNotNull();
        assertThat(refused.getBody().toString()).doesNotContain("Replaced").doesNotContain("Shipping date");
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void theCurrentHashOverwritesAndIdenticalContentWithItIsANoOp() {
        String base = DocumentContent.sha256Hex(V1);
        var same = put("spec.md", Map.of("content", V1, "contentType", "text/markdown", "baseContentHash", base), admin);
        assertThat(same.getStatusCode()).isEqualTo(HttpStatus.OK);

        var changed = put("spec.md", Map.of("content", "v2", "contentType", "text/markdown",
                "baseContentHash", base), admin);
        assertThat(changed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(changed.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex("v2"));
    }

    /** TP-14: the old daemon's request exactly as it sends it (content + contentType, no hash, no client header). */
    @Test
    @SuppressWarnings("unchecked")
    void anOldDaemonsHashlessPutWithAnApiKeyStillWorksWithADeprecationWarning() {
        var key = rest.exchange(url("/api/v1/projects/" + projectId + "/api-keys"), HttpMethod.POST,
                new HttpEntity<>(Map.of("name", "daemon-" + System.nanoTime()), admin), Map.class);
        assertThat(key.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        HttpHeaders daemon = bearer((String) key.getBody().get("key"));

        var accepted = put("spec.md", Map.of("content", "edited locally", "contentType", "text/markdown"), daemon);

        assertThat(accepted.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(accepted.getHeaders().getFirst("Deprecation")).isEqualTo("true");
        assertThat(accepted.getHeaders().getFirst("Warning")).startsWith("299 -").contains("Update the Conductor CLI");
        assertThat(com.conductor.support.StoredDocuments.text(jdbc, "id = ?", documentId))
                .isEqualTo("edited locally");
    }

    @Test
    void aClientThatSendsTheHeaderGetsNoWarningAndTheStrictRulesStillHold() {
        var accepted = put("spec.md", Map.of("content", "v2", "contentType", "text/markdown",
                "baseContentHash", DocumentContent.sha256Hex(V1)), admin);
        assertThat(accepted.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(accepted.getHeaders().containsHeader("Deprecation")).isFalse();
        assertThat(accepted.getHeaders().containsHeader("Warning")).isFalse();
    }

    @Test
    void aLegacyClientWithAWrongHashIsStill409AndNothingChanges() {
        var before = snapshot();
        var refused = put("spec.md", Map.of("content", "x", "contentType", "text/markdown",
                "baseContentHash", DocumentContent.sha256Hex("something older")), legacy);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void aLegacyClientCreatingANewDocumentGetsNoWarning() {
        var created = put("fresh.md", Map.of("content", "hello", "contentType", "text/markdown"), legacy);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(created.getHeaders().containsHeader("Deprecation")).isFalse();
    }

    /** CLI 0.69 scaffold_document creates an empty document, then writes the text without any hash. */
    @Test
    void anEmptyDocumentTakesTheFirstWriteWithoutAHashFromAnyClient() {
        jdbc.update("INSERT INTO documents (id, work_item_id, filename, content_type, created_at, updated_at) "
                + "VALUES (?, ?, 'empty.md', 'text/markdown', now(), now())", UUID.randomUUID().toString(), workItemId);

        var viaLegacy = put("empty.md", Map.of("content", "first", "contentType", "text/markdown"), legacy);
        assertThat(viaLegacy.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(viaLegacy.getHeaders().containsHeader("Deprecation")).as("nothing was overwritten").isFalse();

        jdbc.update("UPDATE documents SET content = NULL, content_hash = NULL, storage_path = NULL "
                + "WHERE work_item_id = ? AND filename = 'empty.md'", workItemId);
        var viaStrict = put("empty.md", Map.of("content", "second", "contentType", "text/markdown"), admin);
        assertThat(viaStrict.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    @Test
    void creatingANewDocumentNeedsNoHash() {
        var created = put("new.md", Map.of("content", "hello", "contentType", "text/markdown"), admin);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(created.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex("hello"));
    }

    /** Decision: a hash for a document that does not exist is a 409 (it was deleted), never a silent create. */
    @Test
    void aHashForADocumentThatDoesNotExistIs409AndCreatesNothing() {
        var refused = put("gone.md", Map.of("content", "hello", "contentType", "text/markdown",
                "baseContentHash", DocumentContent.sha256Hex("hello")), admin);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).doesNotContainKey("currentContentHash");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'gone.md'",
                Integer.class, workItemId)).isZero();
    }

    /** Decision 5: of two concurrent creates of one filename exactly one wins; the loser is a 409, never a 500. */
    @Test
    void ofTwoConcurrentCreatesTheLoserGets409NotA500() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<HttpStatus>> futures = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                String mine = "writer-" + i;
                futures.add(pool.submit(() -> {
                    go.await();
                    return HttpStatus.valueOf(put("race.md", Map.of("content", mine, "contentType", "text/markdown"),
                            admin).getStatusCode().value());
                }));
            }
            go.countDown();
            List<HttpStatus> out = new ArrayList<>();
            for (var f : futures) {
                out.add(f.get(30, TimeUnit.SECONDS));
            }
            // One create wins. The other either loses the unique constraint (409) or, if it ran after the winner
            // committed, finds the row and is refused for want of a hash (428). Never a 500, never a second write.
            assertThat(out).contains(HttpStatus.CREATED).doesNotContain(HttpStatus.INTERNAL_SERVER_ERROR);
            assertThat(out.stream().filter(s -> s == HttpStatus.CREATED).count()).isEqualTo(1);
            assertThat(out).allMatch(s -> s == HttpStatus.CREATED || s == HttpStatus.CONFLICT
                    || s == HttpStatus.PRECONDITION_REQUIRED);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'race.md'",
                    Integer.class, workItemId)).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    // ---------------------------------------------------------------------------------------------------

    private List<Map<String, Object>> snapshot() {
        List<Map<String, Object>> rows = new ArrayList<>(jdbc.queryForList("SELECT * FROM documents WHERE id = ?",
                documentId));
        rows.addAll(jdbc.queryForList("SELECT * FROM comments WHERE document_id = ? ORDER BY id", documentId));
        return rows;
    }

    private Map<String, Object> commentOnQuote() {
        return post("/api/v2/projects/" + projectId + "/comments", Map.of(
                "target", Map.of("workItemId", workItemId, "documentId", documentId),
                "content", "note",
                "anchor", Map.of("exact", "Shipping date is March", "prefix", "Keep this line ")));
    }

    @SuppressWarnings("unchecked")
    private ResponseEntity<Map> put(String filename, Map<String, Object> body, HttpHeaders headers) {
        return rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/"
                + filename), HttpMethod.PUT, new HttpEntity<>(body, headers), Map.class);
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
