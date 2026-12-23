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
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-189: renaming a Work Item document (TP-28, TP-31, TP-32, TP-115). Over HTTP against real Postgres: the id, versions,
 * comments and search row follow the new name, a live name is taken (409), a trashed one is free, and only an Editor may rename.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemDocumentRenameTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders projectKey;
    String tag;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@wirename.test");
        String reviewerEmail = "reviewer-" + tag + "@wirename.test";
        reviewer = login(reviewerEmail);
        projectId = (String) post("/api/v1/projects", Map.of("name", "WIRename " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "bot-" + tag)).get("key"));
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    /** TP-28 / AC-P0-5.1: same id, 3 versions, 2 open comments on their lines; search shows the new name. */
    @Test
    void renameKeepsIdVersionsAndCommentsAndSearchFindsTheNewName() {
        String id = put("notes.md", "quokka one\n", null);
        put("notes.md", "quokka two\n", hashOf("notes.md"));
        put("notes.md", "quokka three\n", hashOf("notes.md"));
        String comments = "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/comments";
        post(comments, Map.of("documentId", id, "content", "first", "lineNumber", 1));
        post(comments, Map.of("documentId", id, "content", "second", "lineNumber", 1));
        String hashBefore = hashOf("notes.md");

        var resp = rename(id, "meeting-notes.md", admin);

        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("id")).isEqualTo(id);
        assertThat(resp.getBody().get("filename")).isEqualTo("meeting-notes.md");
        // COND-193 (intended change): the old name is remembered, so a read by it opens the renamed document.
        assertThat(getMap(docs() + "/by-filename/notes.md").get("filename")).isEqualTo("meeting-notes.md");
        assertThat(filenames(docs())).containsExactly("meeting-notes.md");
        assertThat(getMap(docs() + "/by-filename/meeting-notes.md").get("id")).isEqualTo(id);
        assertThat(hashOf("meeting-notes.md")).isEqualTo(hashBefore);
        assertThat(versionNumbers("meeting-notes.md")).containsExactly(3, 2, 1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM comments WHERE document_id = ? AND line_number = 1 "
                + "AND resolved_at IS NULL", Integer.class, id)).isEqualTo(2);
        assertThat(search("quokka")).extracting(h -> h.get("filename")).containsExactly("meeting-notes.md");
    }

    /** TP-31 / AC-P0-5.3: a live name is taken and nothing changes. */
    @Test
    void renamingOntoALiveNameIs409ThatNameIsTakenAndNothingChanges() {
        String a = put("a.md", "alpha\n", null);
        put("b.md", "beta\n", null);

        var resp = rename(a, "b.md", admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(String.valueOf(resp.getBody().get("detail"))).isEqualTo("That name is taken");
        assertThat(filenames(docs())).containsExactlyInAnyOrder("a.md", "b.md");
        assertThat(getMap(docs() + "/by-filename/a.md").get("id")).isEqualTo(a);
    }

    /** TP-31 / AC-P0-5.3: a trashed document's name is free. */
    @Test
    void aTrashedDocumentsNameIsFree() {
        String gone = put("b.md", "old\n", null);
        delete(docs() + "/" + gone, admin);
        String a = put("a.md", "alpha\n", null);

        var resp = rename(a, "b.md", admin);

        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(getMap(docs() + "/by-filename/b.md").get("id")).isEqualTo(a);
    }

    /** TP-115 / AC-P0-5.3: two renames to one name race; one wins, the other is 409, one live holder remains. */
    @Test
    void twoConcurrentRenamesToOneNameLeaveOneWinnerAndOne409() throws Exception {
        String a = put("a.md", "alpha\n", null);
        String b = put("b.md", "beta\n", null);
        CountDownLatch go = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<HttpStatus> fa = pool.submit(() -> { go.await(); return statusOf(rename(a, "c.md", admin)); });
            Future<HttpStatus> fb = pool.submit(() -> { go.await(); return statusOf(rename(b, "c.md", admin)); });
            go.countDown();
            assertThat(List.of(fa.get(), fb.get())).containsExactlyInAnyOrder(HttpStatus.OK, HttpStatus.CONFLICT);
        } finally {
            pool.shutdownNow();
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'c.md' "
                + "AND deleted_at IS NULL", Integer.class, workItemId)).isEqualTo(1);
        assertThat(filenames(docs())).containsExactlyInAnyOrder("c.md", a.equals(
                getMap(docs() + "/by-filename/c.md").get("id")) ? "b.md" : "a.md");
    }

    /** TP-32 / AC-P0-5.6: Reviewer-only 403, another project's key 404, nothing changes. */
    @Test
    void aReviewerGets403AndAnotherProjectsKeyGets404AndNothingChanges() {
        String id = put("a.md", "alpha\n", null);
        String other = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t")).get("id");
        HttpHeaders otherKey = json((String) post("/api/v1/projects/" + other + "/api-keys",
                Map.of("name", "other-" + tag)).get("key"));

        assertThat(rename(id, "z.md", reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(rename(id, "z.md", otherKey).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        assertThat(filenames(docs())).containsExactly("a.md");
    }

    @Test
    void anUnknownDocumentIs404() {
        assertThat(rename("no-such-id", "z.md", admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    private org.springframework.http.ResponseEntity<Map> rename(String id, String filename, HttpHeaders as) {
        return rest.exchange(url(docs() + "/" + id + "/rename"), HttpMethod.POST,
                new HttpEntity<>(Map.of("filename", filename), as), Map.class);
    }

    private static HttpStatus statusOf(org.springframework.http.ResponseEntity<?> response) {
        return HttpStatus.valueOf(response.getStatusCode().value());
    }

    // --- helpers ---

    private String docs() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents";
    }

    private String put(String filename, String content, String baseHash) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (baseHash != null) {
            body.put("baseContentHash", baseHash);
        }
        var resp = rest.exchange(url(docs() + "/" + filename), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return (String) resp.getBody().get("id");
    }

    private String hashOf(String filename) {
        return (String) getMap(docs() + "/by-filename/" + filename).get("contentHash");
    }

    private List<Integer> versionNumbers(String filename) {
        Map page = getMap(docs() + "/" + filename + "/versions?limit=50");
        return ((List<Map>) page.get("versions")).stream().map(v -> (Integer) v.get("number")).toList();
    }

    private List<Object> filenames(String path) {
        return ((List<Map>) getList(path)).stream().map(d -> d.get("filename")).toList();
    }

    private List<Map> search(String q) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/search?q=" + q + "&kind=all"),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private List getList(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private Map getMap(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private HttpStatus delete(String path, HttpHeaders as) {
        return status(HttpMethod.DELETE, path, as);
    }

    private HttpStatus status(HttpMethod method, String path, HttpHeaders as) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(as), String.class)
                .getStatusCode().value());
    }

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        return json((String) login.getBody().get("accessToken"));
    }

    private static HttpHeaders json(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
