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
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-193 (TP-166): a write may say which document it means. A save names its target by filename; with {@code documentId}
 * the server refuses a filename that now belongs to another document, so an editor's text can never land on the wrong one.
 * Each case asserts the other document's content and versions did not change.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemDocumentWriteTargetTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    String tag;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        String token = loginToken("admin-" + tag + "@writetarget.test");
        admin = json(token);
        admin.set("X-Conductor-Client", "web/1");
        String reviewerEmail = "reviewer-" + tag + "@writetarget.test";
        reviewer = json(loginToken(reviewerEmail));
        reviewer.set("X-Conductor-Client", "web/1");
        projectId = (String) post("/api/v1/projects", Map.of("name", "WT " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites", Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        workItemId = newWorkItem(projectId);
    }

    /** Case A: A is renamed away, C takes the name and is renamed too; the "most recent rename" is C, not A. */
    @Test
    void caseAAnEditorsSaveNamesItsOwnDocumentNotTheMostRecentlyRenamedOne() {
        String a = put("notes.md", "alpha\n").id;
        rename(a, "x.md");
        String c = put("notes.md", "gamma\n").id;
        rename(c, "c.md");
        Snapshot before = snapshot(c, "c.md");

        var refused = write("notes.md", "alpha edited\n", hashOf("x.md"), a);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isEqualTo("x.md");
        assertThat(snapshot(c, "c.md")).isEqualTo(before);
        assertThat(contentOf("x.md")).isEqualTo("alpha\n");
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(hashOf("x.md"));

        var retried = write("x.md", "alpha edited\n", hashOf("x.md"), a);
        assertThat(retried.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(contentOf("x.md")).isEqualTo("alpha edited\n");
        assertThat(snapshot(c, "c.md")).isEqualTo(before);
    }

    /** Case A with identical content: the hashes match, and the wrong document would be overwritten silently. */
    @Test
    void caseAWithIdenticalContentStillRefuses() {
        String a = put("notes.md", "same\n").id;
        rename(a, "x.md");
        String c = put("notes.md", "same\n").id;
        rename(c, "c.md");
        Snapshot before = snapshot(c, "c.md");

        var refused = write("notes.md", "edited\n", hashOf("c.md"), a);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isEqualTo("x.md");
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(hashOf("x.md"));
        assertThat(snapshot(c, "c.md")).isEqualTo(before);
    }

    /** Case B: A was renamed, and a new document now holds the old name live. */
    @Test
    void caseBAWriteToANameAnotherDocumentNowHoldsLiveNamesTheRenamedOne() {
        String a = put("notes.md", "alpha\n").id;
        rename(a, "log.md");
        String b = put("notes.md", "beta\n").id;
        Snapshot before = snapshot(b, "notes.md");

        var refused = write("notes.md", "alpha edited\n", hashOf("log.md"), a);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isEqualTo("log.md");
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(hashOf("log.md"));
        assertThat(snapshot(b, "notes.md")).isEqualTo(before);
        assertThat(contentOf("log.md")).isEqualTo("alpha\n");
    }

    /** Case B with identical content: A's hash equals B's, so without the id the write would silently land on B. */
    @Test
    void caseBWithIdenticalContentStillRefuses() {
        String a = put("notes.md", "same\n").id;
        String sameHash = hashOf("notes.md");
        rename(a, "log.md");
        String b = put("notes.md", "same\n").id;
        Snapshot before = snapshot(b, "notes.md");

        var refused = write("notes.md", "edited\n", sameHash, a);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isEqualTo("log.md");
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(hashOf("log.md"));
        assertThat(snapshot(b, "notes.md")).isEqualTo(before);
    }

    /** The id of the document that holds the name is the document: a normal save goes through. */
    @Test
    void theIdOfTheDocumentThatHoldsTheNameSavesNormally() {
        String a = put("notes.md", "one\n").id;

        var saved = write("notes.md", "two\n", hashOf("notes.md"), a);

        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("id")).isEqualTo(a);
        assertThat(contentOf("notes.md")).isEqualTo("two\n");
    }

    /** In Trash: the existing "no longer exists" 409, no hint of a name, and nothing is created. */
    @Test
    void aDocumentInTrashIsTheNoLongerExistsConflictAndCreatesNothing() {
        String a = put("notes.md", "one\n").id;
        String hash = hashOf("notes.md");
        rename(a, "log.md");
        assertThat(exchange(HttpMethod.DELETE, docs() + "/" + a, admin, null).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);

        var refused = write("notes.md", "two\n", hash, a);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isNull();
        assertThat(refused.getBody().get("currentContentHash")).isNull();
        assertThat(String.valueOf(refused.getBody().get("detail"))).contains("no longer exists");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND deleted_at IS NULL",
                Integer.class, workItemId)).isZero();
    }

    /** Another Work Item's document id is "no longer exists": no hint that it exists elsewhere, and it is unchanged. */
    @Test
    void theIdOfADocumentOnAnotherWorkItemIsTheNoLongerExistsConflict() {
        String mine = put("notes.md", "mine\n").id;
        String otherItem = newWorkItem(projectId);
        String foreign = putTo(otherItem, "notes.md", "foreign\n").id;

        var refused = write("notes.md", "edited\n", hashOf("notes.md"), foreign);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isNull();
        assertThat(refused.getBody().get("currentContentHash")).isNull();
        assertThat(String.valueOf(refused.getBody().get("detail"))).contains("no longer exists");
        assertThat(contentOf("notes.md")).isEqualTo("mine\n");
        assertThat(jdbc.queryForObject("SELECT content FROM documents WHERE id = ?", String.class, foreign)).isEqualTo("foreign\n");
        assertThat(mine).isNotEqualTo(foreign);
    }

    /** A document id from a different project reads the same, and that project's document is unchanged. */
    @Test
    void theIdOfADocumentInAnotherProjectIsTheNoLongerExistsConflict() {
        put("notes.md", "mine\n");
        String otherProject = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t")).get("id");
        String otherItem = newWorkItem(otherProject);
        String foreign = putTo(otherProject, otherItem, "notes.md", "foreign\n").id;

        var refused = write("notes.md", "edited\n", hashOf("notes.md"), foreign);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isNull();
        assertThat(refused.getBody().get("currentContentHash")).isNull();
        assertThat(String.valueOf(refused.getBody().get("detail"))).contains("no longer exists");
        assertThat(jdbc.queryForObject("SELECT content FROM documents WHERE id = ?", String.class, foreign)).isEqualTo("foreign\n");
    }

    /** No id: exactly as before (the name decides), so older clients and the MCP tools are unaffected. */
    @Test
    void aWriteWithoutAnIdBehavesAsBefore() {
        String a = put("notes.md", "alpha\n").id;
        rename(a, "log.md");
        String b = put("notes.md", "beta\n").id;

        var saved = write("notes.md", "beta edited\n", hashOf("notes.md"), null);

        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("id")).isEqualTo(b);
        assertThat(contentOf("log.md")).isEqualTo("alpha\n");
    }

    /** Permissions come first: a Reviewer is 403 whatever the id says, and learns no filename. */
    @Test
    void aReviewerIs403AndLearnsNoFilename() {
        String a = put("notes.md", "alpha\n").id;
        String hash = hashOf("notes.md");
        rename(a, "secret-name.md");

        var refused = exchange(HttpMethod.PUT, docs() + "/notes.md", reviewer, Map.of("content", "x\n",
                "contentType", "text/markdown", "baseContentHash", hash, "documentId", a));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(String.valueOf(refused.getBody())).doesNotContain("secret-name.md");
    }

    /** Version restore and naming a version take the same optional check: case B must not restore a version of B. */
    @Test
    void restoreAndNameVersionAreRefusedForAWrongDocumentAndChangeNothing() {
        String a = put("notes.md", "alpha\n").id;
        rename(a, "log.md");
        String b = put("notes.md", "beta one\n").id;
        write("notes.md", "beta two\n", hashOf("notes.md"), b);
        Snapshot before = snapshot(b, "notes.md");

        var restore = exchange(HttpMethod.POST, docs() + "/notes.md/versions/1/restore", admin,
                Map.of("baseContentHash", hashOf("notes.md"), "documentId", a));
        var name = exchange(HttpMethod.PUT, docs() + "/notes.md/versions/1/name", admin, Map.of("name", "mine", "documentId", a));

        assertThat(restore.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(restore.getBody().get("currentFilename")).isEqualTo("log.md");
        assertThat(restore.getBody().get("currentContentHash")).isEqualTo(hashOf("log.md"));
        assertThat(name.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(name.getBody().get("currentFilename")).isEqualTo("log.md");
        assertThat(name.getBody().get("currentContentHash")).isEqualTo(hashOf("log.md"));
        assertThat(snapshot(b, "notes.md")).isEqualTo(before);

        var right = exchange(HttpMethod.POST, docs() + "/notes.md/versions/1/restore", admin,
                Map.of("baseContentHash", hashOf("notes.md"), "documentId", b));
        assertThat(right.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    // --- helpers ---

    private record Written(String id, boolean created) { }

    /** A document's text and version numbers: what "unchanged" means. */
    private record Snapshot(String content, String hash, List<Integer> versions) { }

    private Snapshot snapshot(String id, String filename) {
        Map doc = getMap(docs() + "/by-filename/" + filename);
        assertThat(doc.get("id")).isEqualTo(id);
        List<Integer> versions = jdbc.queryForList("SELECT version_number FROM document_versions WHERE document_id = ? ORDER BY version_number",
                Integer.class, id);
        return new Snapshot((String) doc.get("content"), (String) doc.get("contentHash"), versions);
    }

    private String newWorkItem(String project) {
        return (String) post("/api/v2/projects/" + project + "/work-items",
                Map.of("title", "PRD " + UUID.randomUUID(), "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    private String docs() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents";
    }

    private Written put(String filename, String content) {
        return putTo(projectId, workItemId, filename, content);
    }

    private Written putTo(String workItem, String filename, String content) {
        return putTo(projectId, workItem, filename, content);
    }

    private Written putTo(String project, String workItem, String filename, String content) {
        var resp = exchange(HttpMethod.PUT, "/api/v2/projects/" + project + "/work-items/" + workItem + "/documents/" + filename,
                admin, Map.of("content", content, "contentType", "text/markdown"));
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return new Written((String) resp.getBody().get("id"), resp.getStatusCode() == HttpStatus.CREATED);
    }

    private ResponseEntity<Map> write(String filename, String content, String baseHash, String documentId) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", "text/markdown",
                "baseContentHash", baseHash));
        if (documentId != null) {
            body.put("documentId", documentId);
        }
        return exchange(HttpMethod.PUT, docs() + "/" + filename, admin, body);
    }

    private void rename(String id, String filename) {
        var resp = exchange(HttpMethod.POST, docs() + "/" + id + "/rename", admin, Map.of("filename", filename));
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
    }

    private String hashOf(String filename) {
        return (String) getMap(docs() + "/by-filename/" + filename).get("contentHash");
    }

    private String contentOf(String filename) {
        return (String) getMap(docs() + "/by-filename/" + filename).get("content");
    }

    private ResponseEntity<Map> exchange(HttpMethod method, String path, HttpHeaders as, Object body) {
        return rest.exchange(url(path), method, new HttpEntity<>(body, as), Map.class);
    }

    private Map getMap(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }

    private String loginToken(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"), Map.class);
        return (String) login.getBody().get("accessToken");
    }

    private static HttpHeaders json(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
