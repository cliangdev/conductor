package com.conductor.e2e;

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

/** COND-168: a save of null or empty content records no version, and old empty or contentless rows are hidden. */
@SuppressWarnings({"rawtypes", "unchecked"})
class EmptyVersionsNotRecordedTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@empty.test", "password", "conductor"), Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) post("/api/v1/projects", Map.of("name", "Empty " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    // --- Work Item documents ---

    @Test
    void creatingWithEmptyContentRecordsNoVersion_andTheNextTextSaveIsVersion1AndListed() {
        var created = putDoc("", null);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(workItemVersionCount()).isZero();

        var saved = putDoc("# Plan\n", (String) created.getBody().get("contentHash"));
        assertThat(saved.getStatusCode().is2xxSuccessful()).isTrue();

        assertThat(workItemVersionCount()).isEqualTo(1);
        assertThat(numbers(get(docUrl() + "/versions"))).containsExactly(1);
    }

    @Test
    void updatingToEmptyRecordsNoNewVersion() {
        var created = putDoc("# Plan\n", null);
        var cleared = putDoc("", (String) created.getBody().get("contentHash"));
        assertThat(cleared.getStatusCode().is2xxSuccessful()).as(String.valueOf(cleared.getBody())).isTrue();
        assertThat(workItemVersionCount()).isEqualTo(1);
    }

    @Test
    void listingHidesOldNullHashAndZeroByteVersions_keepsNullSizeWithHash_andPagesPastThem() {
        putDoc("# Plan\n", null);
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class, workItemId);
        insertWorkItemVersion(docId, 2, null, null, "contentless");
        insertWorkItemVersion(docId, 3, "a".repeat(64), 0L, "empty");
        insertWorkItemVersion(docId, 4, "b".repeat(64), null, "rollout");
        insertWorkItemVersion(docId, 5, null, 5L, "nullhash");

        assertThat(numbers(get(docUrl() + "/versions"))).containsExactly(4, 1);
        assertThat(numbers(get(docUrl() + "/versions?named=true"))).containsExactly(4);
        // The page is filled from visible rows: limit 1 then the cursor skips the hidden ones.
        Map first = get(docUrl() + "/versions?limit=1");
        assertThat(numbers(first)).containsExactly(4);
        assertThat(numbers(get(docUrl() + "/versions?limit=1&cursor=" + first.get("nextCursor"))))
                .containsExactly(1);
    }

    @Test
    void readingAContentlessOrEmptyVersionReturns200WithEmptyContent() {
        putDoc("# Plan\n", null);
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class, workItemId);
        insertWorkItemVersion(docId, 2, null, null, null);
        insertWorkItemVersion(docId, 3, "a".repeat(64), 0L, null);

        for (int n : new int[] {2, 3}) {
            var resp = rest.exchange(docUrl() + "/versions/" + n, HttpMethod.GET, new HttpEntity<>(admin), Map.class);
            assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(resp.getBody().get("content")).isEqualTo("");
        }
    }

    // --- Project Docs ---

    @Test
    void projectDocWithEmptyContentRecordsNoVersion_thenTextIsVersion1_thenClearingAddsNone() {
        var created = post("/api/v1/projects/" + projectId + "/docs", Map.of("title", "Plan", "content", ""));
        String docId = (String) created.get("id");
        assertThat(projectDocVersionCount(docId)).isZero();

        var saved = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/" + docId), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", "text\n", "baseContentHash", created.get("contentHash")), admin),
                Map.class);
        assertThat(saved.getStatusCode().is2xxSuccessful()).as(String.valueOf(saved.getBody())).isTrue();
        assertThat(projectDocVersionCount(docId)).isEqualTo(1);

        var cleared = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/" + docId), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", "", "baseContentHash", saved.getBody().get("contentHash")), admin),
                Map.class);
        assertThat(cleared.getStatusCode().is2xxSuccessful()).as(String.valueOf(cleared.getBody())).isTrue();
        assertThat(projectDocVersionCount(docId)).isEqualTo(1);
    }

    @Test
    void projectDocListHidesOldEmptyAndNullHashVersions_andKeepsNullSizeWithHash() {
        var created = post("/api/v1/projects/" + projectId + "/docs", Map.of("title", "Plan", "content", "one\n"));
        String docId = (String) created.get("id");
        insertDocVersion(docId, 2, null, null);
        insertDocVersion(docId, 3, "a".repeat(64), 0L);
        insertDocVersion(docId, 4, "b".repeat(64), null);

        String versions = "/api/v1/projects/" + projectId + "/docs/" + docId + "/versions";
        assertThat(numbers(get(url(versions + "?limit=50")))).containsExactly(4, 1);
        Map first = get(url(versions + "?limit=1"));
        assertThat(numbers(first)).containsExactly(4);
        assertThat(numbers(get(url(versions + "?limit=1&cursor=" + first.get("nextCursor"))))).containsExactly(1);
    }

    @Test
    void legacyProjectDocVersionWithTextAndNoHashStaysListedAndReadable_butOneWithEmptyTextIsHidden() {
        var created = post("/api/v1/projects/" + projectId + "/docs", Map.of("title", "Plan", "content", "one\n"));
        String docId = (String) created.get("id");
        // Exactly what V223 leaves: no hash, no size, no storage path, the text in the row.
        insertLegacyDocVersion(docId, 2, "legacy text\n");
        insertLegacyDocVersion(docId, 3, "");
        insertLegacyDocVersion(docId, 4, null);

        String versions = "/api/v1/projects/" + projectId + "/docs/" + docId + "/versions";
        assertThat(numbers(get(url(versions + "?limit=50")))).containsExactly(2, 1);
        String legacyId = jdbc.queryForObject("SELECT id FROM doc_versions WHERE doc_id = ? AND version_number = 2",
                String.class, docId);
        assertThat(get(url(versions + "/" + legacyId)).get("content")).isEqualTo("legacy text\n");
    }

    @Test
    void workItemVersionWithAPathAndNoHashStaysListed() {
        putDoc("# Plan\n", null);
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class, workItemId);
        jdbc.update("INSERT INTO document_versions (id, document_id, version_number, storage_path, source, "
                + "author_label, created_at) VALUES (?, ?, 2, 'some/path/obj', 'agent', 'Seeder', now())",
                UUID.randomUUID().toString(), docId);

        assertThat(numbers(get(docUrl() + "/versions"))).containsExactly(2, 1);
    }

    @Test
    void restoringAContentlessWorkItemVersionIs422WithAPlainMessage_not503() {
        var created = putDoc("# Plan\n", null);
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class, workItemId);
        insertWorkItemVersion(docId, 2, null, null, null);

        var resp = rest.exchange(docUrl() + "/versions/2/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", created.getBody().get("contentHash")), admin), Map.class);

        assertThat(resp.getStatusCode().value()).isEqualTo(422);
        assertThat((String) resp.getBody().get("detail")).isEqualTo("This version has no text to restore");
    }

    @Test
    void afterTheWorkItemDocIsSavedEmpty_restoringVersion1WorksAndRecordsANewVersion() {
        var created = putDoc("# Plan\n", null);
        var cleared = putDoc("", (String) created.getBody().get("contentHash"));
        assertThat(workItemVersionCount()).isEqualTo(1);

        var resp = rest.exchange(docUrl() + "/versions/1/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", cleared.getBody().get("contentHash")), admin), Map.class);

        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(false);
        assertThat(numbers(get(docUrl() + "/versions"))).containsExactly(2, 1);
    }

    @Test
    void restoringAHiddenEmptyProjectDocVersionChangesTheDocAndIsNotAlreadyCurrent() {
        var created = post("/api/v1/projects/" + projectId + "/docs", Map.of("title", "Plan", "content", "one\n"));
        String docId = (String) created.get("id");
        insertLegacyDocVersion(docId, 2, "");
        String hiddenId = jdbc.queryForObject("SELECT id FROM doc_versions WHERE doc_id = ? AND version_number = 2",
                String.class, docId);
        int before = projectDocVersionCount(docId);

        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/" + docId + "/versions/" + hiddenId
                + "/restore"), HttpMethod.POST, new HttpEntity<>(Map.of("baseContentHash", created.get("contentHash")),
                withClient("cli/0.73.0")), Map.class);

        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(false);
        assertThat(projectDocVersionCount(docId)).isEqualTo(before);
        var doc = get(url("/api/v1/projects/" + projectId + "/docs/" + docId));
        assertThat(doc.get("content")).isEqualTo("");
    }

    @Test
    void afterTheProjectDocIsSavedEmpty_restoringVersion1WorksAndRecordsANewVersion() {
        var created = post("/api/v1/projects/" + projectId + "/docs", Map.of("title", "Plan", "content", "one\n"));
        String docId = (String) created.get("id");
        var cleared = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/" + docId), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", "", "baseContentHash", created.get("contentHash")), admin), Map.class);
        assertThat(projectDocVersionCount(docId)).isEqualTo(1);
        String v1 = jdbc.queryForObject("SELECT id FROM doc_versions WHERE doc_id = ? AND version_number = 1",
                String.class, docId);

        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/" + docId + "/versions/" + v1
                + "/restore"), HttpMethod.POST, new HttpEntity<>(
                Map.of("baseContentHash", cleared.getBody().get("contentHash")), withClient("cli/0.73.0")), Map.class);

        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(false);
        assertThat(projectDocVersionCount(docId)).isEqualTo(2);
    }

    private HttpHeaders withClient(String client) {
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(admin);
        headers.set("X-Conductor-Client", client);
        return headers;
    }

    // --- helpers ---

    private void insertLegacyDocVersion(String docId, int number, String content) {
        jdbc.update("INSERT INTO doc_versions (id, doc_id, version_number, content, author_label, created_at) "
                + "VALUES (?, ?, ?, ?, 'Seeder', now())", UUID.randomUUID().toString(), docId, number, content);
    }


    private void insertWorkItemVersion(String docId, int number, String hash, Long size, String name) {
        jdbc.update("INSERT INTO document_versions (id, document_id, version_number, content_hash, size_bytes, "
                + "source, author_label, name, created_at) VALUES (?, ?, ?, ?, ?, 'agent', 'Seeder', ?, now())",
                UUID.randomUUID().toString(), docId, number, hash, size, name);
    }

    private void insertDocVersion(String docId, int number, String hash, Long size) {
        jdbc.update("INSERT INTO doc_versions (id, doc_id, version_number, content_hash, size_bytes, source, "
                + "author_label, created_at) VALUES (?, ?, ?, ?, ?, 'agent', 'Seeder', now())",
                UUID.randomUUID().toString(), docId, number, hash, size);
    }

    private int workItemVersionCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM document_versions v JOIN documents d ON d.id = v.document_id "
                + "WHERE d.work_item_id = ?", Integer.class, workItemId);
    }

    private int projectDocVersionCount(String docId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM doc_versions WHERE doc_id = ?", Integer.class, docId);
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md");
    }

    private org.springframework.http.ResponseEntity<Map> putDoc(String content, String base) {
        Map<String, Object> body = new HashMap<>();
        body.put("content", content);
        body.put("contentType", "text/markdown");
        if (base != null) {
            body.put("baseContentHash", base);
        }
        return rest.exchange(docUrl(), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
    }

    private Map get(String url) {
        var resp = rest.exchange(url, HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private static List<Object> numbers(Map page) {
        return ((List<Map>) page.get("versions")).stream().map(v -> v.containsKey("number") ? v.get("number") : v.get("versionNumber")).toList();
    }

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
