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

/** COND-142: every content-changing save of a Work Item document records one version, in the save's transaction. */
class DocumentVersionRecordTest extends AbstractE2ETest {

    private static final String MD = "# Plan\n\nShip in March.\n";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders webSession;
    /** What the browser app sends: the JWT in the Authorization header plus X-Conductor-Client: web. */
    HttpHeaders browser;
    String adminToken;
    HttpHeaders bearerOnly;
    HttpHeaders agent;
    String adminUserId;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@versions.test", "password", "conductor"), Map.class);
        String token = (String) login.getBody().get("accessToken");
        adminToken = token;
        admin = json(token);
        webSession = new HttpHeaders();
        webSession.add(HttpHeaders.COOKIE, "access_token=" + token);
        webSession.setContentType(MediaType.APPLICATION_JSON);
        bearerOnly = json(token);
        browser = json(token);
        browser.add("X-Conductor-Client", "web");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Versions " + tag, "description", "t"))
                .get("id");
        var key = post("/api/v1/projects/" + projectId + "/api-keys", Map.of("name", "agent-" + tag));
        agent = json((String) key.get("key"));
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        adminUserId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class,
                "admin-" + tag + "@versions.test");
    }

    @Test
    @SuppressWarnings("unchecked")
    void aWebSave_anAgentEdit_andAnAcceptedSuggestionAreThreeVersionsNewestFirst() {
        var created = put("spec.md", MD, null, browser);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String hash1 = DocumentContent.sha256Hex(MD);

        var edit = rest.exchange(docUrl("spec.md"), HttpMethod.PATCH, new HttpEntity<>(Map.of(
                "baseContentHash", hash1,
                "edits", List.of(Map.of("oldText", "Ship in March.", "newText", "Ship in April."))), agent), Map.class);
        assertThat(edit.getStatusCode()).isEqualTo(HttpStatus.OK);
        String afterEdit = MD.replace("March", "April");

        String docId = (String) created.getBody().get("id");
        var suggestion = post("/api/v2/projects/" + projectId + "/comments", Map.of(
                "target", Map.of("workItemId", workItemId, "documentId", docId),
                "content", "Suggesting",
                "anchor", Map.of("exact", "Ship in April.", "prefix", "Plan ", "suffix", ""),
                "suggestion", Map.of("text", "Ship in May.")));
        var decided = rest.exchange(url("/api/v2/projects/" + projectId + "/comments/" + suggestion.get("id")
                + "/suggestion-decision"), HttpMethod.POST, new HttpEntity<>(Map.of("decision", "ACCEPT"), admin),
                Map.class);
        assertThat(decided.getStatusCode()).as(String.valueOf(decided.getBody())).isEqualTo(HttpStatus.OK);
        String afterAccept = afterEdit.replace("April", "May");

        List<Map<String, Object>> versions = versions("spec.md", admin);
        assertThat(versions).hasSize(3);
        assertThat(versions.stream().map(v -> v.get("number"))).containsExactly(3, 2, 1);
        assertThat(versions.stream().map(v -> v.get("source"))).containsExactly("suggestion", "agent", "web");
        assertThat(versions.stream().map(v -> v.get("contentHash"))).containsExactly(
                DocumentContent.sha256Hex(afterAccept), DocumentContent.sha256Hex(afterEdit), hash1);
        assertThat(versions.stream().map(v -> ((Number) v.get("sizeBytes")).intValue())).containsExactly(
                afterAccept.length(), afterEdit.length(), MD.length());
        assertThat(((Map<String, Object>) versions.get(0).get("author")).get("userId"))
                .as("the accepter, not the suggester or the agent").isEqualTo(adminUserId);
        assertThat(((Map<String, Object>) versions.get(1).get("author")).get("userId"))
                .as("a project key has no user behind it").isNull();
        assertThat(((Map<String, Object>) versions.get(1).get("author")).get("label")).asString()
                .as("the project key's name (COND-154)").startsWith("agent-");
        assertThat(((Map<String, Object>) versions.get(2).get("author")).get("userId")).isEqualTo(adminUserId);
        versions.forEach(v -> assertThat(v.get("createdAt")).isNotNull());
        versions.forEach(v -> assertThat(v).doesNotContainKey("content"));
    }

    @Test
    void aBearerSaveIsWebOnlyWhenItSaysItIsTheWebApp() {
        put("header-web.md", MD, null, browser);
        put("header-api.md", MD, null, bearerOnly);
        put("cookie.md", MD, null, webSession);
        HttpHeaders mixedCase = json(adminToken);
        mixedCase.add("X-Conductor-Client", "  WEB ");
        put("mixed.md", MD, null, mixedCase);

        assertThat(versions("header-web.md", admin).get(0).get("source")).isEqualTo("web");
        assertThat(versions("header-api.md", admin).get(0).get("source")).isEqualTo("api");
        assertThat(versions("cookie.md", admin).get(0).get("source")).isEqualTo("web");
        assertThat(versions("mixed.md", admin).get(0).get("source")).isEqualTo("web");
    }

    @Test
    void aSaveWithTheCurrentContentAddsNoVersion() {
        put("spec.md", MD, null, webSession);
        String base = DocumentContent.sha256Hex(MD);

        var same = put("spec.md", MD, base, webSession);

        assertThat(same.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(versions("spec.md", admin)).hasSize(1);
    }

    @Test
    void aRefused409Or428_andACommitThatFails_addNoVersion() {
        put("spec.md", MD, null, webSession);
        String base = DocumentContent.sha256Hex(MD);

        var stale = put("spec.md", "other", "0".repeat(64), webSession, true);
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        var noBase = put("spec.md", "other", null, webSession, true);
        assertThat(noBase.getStatusCode()).isEqualTo(HttpStatus.valueOf(428));
        assertThat(versions("spec.md", admin)).hasSize(1);

        // The commit fails while the version is being written: the row switch rolls back with it.
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = 'spec.md'",
                String.class, workItemId);
        jdbc.execute("CREATE OR REPLACE FUNCTION fail_version_" + "x() RETURNS trigger AS $$ BEGIN "
                + "RAISE EXCEPTION 'version write refused'; END $$ LANGUAGE plpgsql");
        jdbc.execute("CREATE TRIGGER fail_version BEFORE INSERT ON document_versions FOR EACH ROW "
                + "WHEN (NEW.document_id = '" + docId + "') EXECUTE FUNCTION fail_version_x()");
        try {
            var failed = put("spec.md", "changed", base, webSession, true);
            assertThat(failed.getStatusCode().is5xxServerError()).isTrue();
        } finally {
            jdbc.execute("DROP TRIGGER fail_version ON document_versions");
            jdbc.execute("DROP FUNCTION fail_version_x()");
        }

        assertThat(versions("spec.md", admin)).hasSize(1);
        assertThat(jdbc.queryForObject("SELECT content_hash FROM documents WHERE id = ?", String.class, docId))
                .as("the document row did not change either").isEqualTo(base);
    }

    @Test
    void twoConcurrentSavesGetDistinctConsecutiveNumbers() throws Exception {
        put("spec.md", MD, null, webSession);
        ExecutorService pool = Executors.newFixedThreadPool(4);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<HttpStatus>> results = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                String mine = "writer-" + i + "-" + UUID.randomUUID();
                results.add(pool.submit(() -> {
                    go.await();
                    // No base hash and no client header: the legacy last-write-wins path, so every writer succeeds.
                    return (HttpStatus) put("spec.md", mine, null, webSession).getStatusCode();
                }));
            }
            go.countDown();
            for (var f : results) {
                assertThat(f.get(30, TimeUnit.SECONDS)).isEqualTo(HttpStatus.OK);
            }
        } finally {
            pool.shutdownNow();
        }

        assertThat(versions("spec.md", admin).stream().map(v -> v.get("number")))
                .containsExactly(5, 4, 3, 2, 1);
    }

    // ---------------------------------------------------------------------------------------------------

    private String docUrl(String filename) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + filename);
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> put(String filename, String content, String base, HttpHeaders as) {
        return put(filename, content, base, as, false);
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> put(String filename, String content, String base, HttpHeaders as, boolean identified) {
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(as);
        if (identified) {
            headers.add("X-Conductor-Client", "test");
        }
        Map<String, Object> body = new java.util.HashMap<>();
        body.put("content", content);
        body.put("contentType", "text/markdown");
        if (base != null) {
            body.put("baseContentHash", base);
        }
        return rest.exchange(docUrl(filename), HttpMethod.PUT, new HttpEntity<>(body, headers), Map.class);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> versions(String filename, HttpHeaders as) {
        var resp = rest.exchange(docUrl(filename) + "/versions", HttpMethod.GET, new HttpEntity<>(as), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return (List<Map<String, Object>>) resp.getBody().get("versions");
    }

    private static HttpHeaders json(String bearer) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(bearer);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
