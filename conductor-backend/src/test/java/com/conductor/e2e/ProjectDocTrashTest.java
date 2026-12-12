package com.conductor.e2e;

import com.conductor.entity.ProjectDoc;
import com.conductor.service.ProjectDocService;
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

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * COND-161: deleting a Project Doc moves it to the Workspace trash (TP-70..73, TP-131). Over HTTP against real
 * Postgres: a trashed doc is invisible on every surface, restore puts it back without a new version, and only an Editor
 * may delete or restore.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class ProjectDocTrashTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;
    @Autowired ProjectDocService docService;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    HttpHeaders projectKey;
    String tag;
    String projectId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@trash.test");
        String reviewerEmail = "reviewer-" + tag + "@trash.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@trash.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Trash " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "bot-" + tag)).get("key"));
    }

    /** TP-70 / AC-P0-8.1: an editor's delete hides the doc everywhere and the trash says who and when. */
    @Test
    void anEditorDeleteHidesTheDocFromListsSearchAndReadsAndTheTrashListsWhoAndWhen() {
        String id = createDoc("Quokka plan", "quokka notes\n", null);
        String other = createDoc("Other", "unrelated\n", null);

        assertThat(delete(docs() + "/" + id, admin)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(titles(get(docs(), admin))).containsExactly("Other");
        assertThat(titles(get(docs() + "?recursive=true", admin))).containsExactly("Other");
        assertThat(get(docs() + "/search?q=quokka", admin).getBody()).isEqualTo(List.of());
        assertThat(get(docs() + "/search?q=quokka&kind=all", admin).getBody()).isEqualTo(List.of());
        assertThat(status(HttpMethod.GET, docs() + "/" + id, admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/" + other, admin)).isEqualTo(HttpStatus.OK);

        Map trash = getMap(trash());
        assertThat(trash.get("retentionDays")).isEqualTo(30);
        List<Map> items = (List<Map>) trash.get("items");
        assertThat(items).hasSize(1);
        Map item = items.get(0);
        assertThat(item.get("kind")).isEqualTo("project_doc");
        assertThat(item.get("id")).isEqualTo(id);
        assertThat(item.get("name")).isEqualTo("Quokka plan");
        assertThat(item.get("location")).isEqualTo("Docs");
        assertThat(item.get("daysLeft")).isEqualTo(30);
        assertThat(item.get("deletedAt")).isNotNull();
        Map by = (Map) item.get("deletedBy");
        assertThat(by.get("id")).isEqualTo(jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class,
                "admin-" + tag + "@trash.test"));
        assertThat(by.get("name")).isNotNull();
    }

    /** TP-70: an agent (a project key, the path MCP takes) trashes a doc the same way and is named in the trash. */
    @Test
    void anAgentDeleteTrashesTheDocAndTheTrashNamesTheKey() {
        String id = createDoc("Agent doc", "words\n", null);

        assertThat(delete(docs() + "/" + id, projectKey)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(status(HttpMethod.GET, docs() + "/" + id, admin)).isEqualTo(HttpStatus.NOT_FOUND);
        Map item = ((List<Map>) getMap(trash()).get("items")).get(0);
        assertThat(((Map) item.get("deletedBy")).get("id")).isNull();
        assertThat(((Map) item.get("deletedBy")).get("name")).isEqualTo("bot-" + tag);
    }

    @Test
    void aTrashedDocsTitleIsFreeAgain() {
        String id = createDoc("Plan", "one\n", null);
        delete(docs() + "/" + id, admin);

        var again = rest.exchange(url(docs()), HttpMethod.POST,
                new HttpEntity<>(Map.of("title", "Plan", "content", "two\n"), admin), Map.class);

        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    /** TP-71 / AC-P0-8.2 / AC-P0-1.6: back in its folder with every version, and the restore adds none. */
    @Test
    void restoreReturnsTheDocToItsFolderWithEveryVersionAndAddsNoVersion() {
        String folder = (String) post(docs() + "/folders", Map.of("name", "Specs")).get("id");
        String id = createDoc("Plan", "one\n", folder);
        save(id, "two\n");
        delete(docs() + "/" + id, admin);

        var restored = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);

        assertThat(restored.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(restored.getBody().get("name")).isEqualTo("Plan");
        assertThat(restored.getBody().get("location")).isEqualTo("Docs/Specs");
        Map doc = getMap(docs() + "/" + id);
        assertThat(doc.get("folderId")).isEqualTo(folder);
        assertThat(doc.get("content")).isEqualTo("two\n");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM doc_versions WHERE doc_id = ?", Integer.class, id))
                .isEqualTo(2);
        assertThat(((List<Map>) getMap(trash()).get("items"))).isEmpty();
        assertThat(titles(get(docs() + "?folderId=" + folder, admin))).containsExactly("Plan");
    }

    /** TP-71: a doc whose folder was deleted comes back at the root. */
    @Test
    void restoreGoesToTheRootWhenItsFolderIsGone() {
        String folder = (String) post(docs() + "/folders", Map.of("name", "Gone")).get("id");
        String id = createDoc("Plan", "one\n", folder);
        delete(docs() + "/" + id, admin);
        assertThat(delete(docs() + "/folders/" + folder, admin)).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(((Map) ((List<Map>) getMap(trash()).get("items")).get(0)).get("location")).isEqualTo("Docs");

        var restored = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);

        assertThat(restored.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(restored.getBody().get("location")).isEqualTo("Docs");
        assertThat(getMap(docs() + "/" + id).get("folderId")).isNull();
    }

    /** TP-71 / AC-P0-8.2: a taken name comes back as "(restored)", then "(restored 2)". */
    @Test
    void aTakenNameComesBackWithARestoredSuffixThenANumberedOne() {
        String first = createDoc("Plan", "one\n", null);
        delete(docs() + "/" + first, admin);
        String second = createDoc("Plan", "two\n", null);
        delete(docs() + "/" + second, admin);
        createDoc("Plan", "three\n", null);

        assertThat(restoreName(first)).isEqualTo("Plan (restored)");
        assertThat(restoreName(second)).isEqualTo("Plan (restored 2)");
        assertThat(titles(get(docs(), admin))).containsExactlyInAnyOrder("Plan", "Plan (restored)", "Plan (restored 2)");
    }

    /** TP-72 / AC-P0-8.4: a Reviewer-only member may not delete or restore; a non-member gets 404 on the trash. */
    @Test
    void aReviewerOnlyMemberGets403OnDeleteAndRestoreAndANonMemberGets404OnTheTrash() {
        String id = createDoc("Plan", "one\n", null);
        String trashed = createDoc("Gone", "x\n", null);
        delete(docs() + "/" + trashed, admin);

        assertThat(delete(docs() + "/" + id, reviewer)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(status(HttpMethod.GET, docs() + "/" + id, admin)).isEqualTo(HttpStatus.OK);
        assertThat(status(HttpMethod.POST, restore(trashed), reviewer)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(((List<Map>) getMap(trash()).get("items"))).hasSize(1);

        assertThat(status(HttpMethod.GET, trash(), reviewer)).isEqualTo(HttpStatus.OK);
        assertThat(status(HttpMethod.GET, trash(), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, restore(trashed), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void restoringSomethingNotInTheTrashOrOfAnUnknownKindIs404() {
        String live = createDoc("Live", "x\n", null);

        assertThat(status(HttpMethod.POST, restore(live), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, trash() + "/mystery/" + live + "/restore", admin))
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, restore("no-such-id"), admin)).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void anotherWorkspacesTrashedDocCannotBeRestoredThroughThisOne() {
        String id = createDoc("Plan", "one\n", null);
        delete(docs() + "/" + id, admin);
        String otherProject = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t"))
                .get("id");

        assertThat(status(HttpMethod.POST, "/api/v1/projects/" + otherProject + "/trash/project_doc/" + id
                + "/restore", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(((List<Map>) getMap("/api/v1/projects/" + otherProject + "/trash").get("items"))).isEmpty();
    }

    /** TP-73 / AC-P0-9.4: search never returns a trashed doc, and returns it again once restored. */
    @Test
    void aTrashedDocIsNotSearchedForAndIsFoundAgainAfterRestore() {
        String id = createDoc("Wombat guide", "wombat habitat\n", null);
        assertThat(get(docs() + "/search?q=wombat", admin).getBody()).hasSize(1);
        delete(docs() + "/" + id, admin);

        assertThat(get(docs() + "/search?q=wombat", admin).getBody()).isEmpty();
        assertThat(get(docs() + "/search?q=wombat&kind=project_doc", admin).getBody()).isEmpty();
        assertThat(docService.searchDocs(projectId, "wombat", 10)).isEmpty();

        rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);

        assertThat(get(docs() + "/search?q=wombat", admin).getBody()).hasSize(1);
        assertThat(get(docs() + "/search?q=wombat&kind=all", admin).getBody()).hasSize(1);
    }

    /** TP-131: reads by service (coordinator and comment-agent tools), versions, comments and writes all see nothing. */
    @Test
    void aTrashedDocIsAbsentFromVersionsCommentsWritesAndServiceReads() {
        String id = createDoc("Plan", "one\n", null);
        var comment = rest.exchange(url(docs() + "/" + id + "/comments"), HttpMethod.POST,
                new HttpEntity<>(Map.of("content", "hello", "lineNumber", 1), admin), Map.class);
        assertThat(comment.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String commentId = (String) comment.getBody().get("id");
        String versionId = jdbc.queryForObject("SELECT id FROM doc_versions WHERE doc_id = ?", String.class, id);
        delete(docs() + "/" + id, admin);

        assertThat(status(HttpMethod.GET, docs() + "/" + id + "/versions", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/" + id + "/versions/" + versionId, admin))
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, docs() + "/" + id + "/versions/" + versionId + "/restore", admin))
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/" + id + "/comments", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(rest.exchange(url(docs() + "/" + id + "/comments"), HttpMethod.POST,
                new HttpEntity<>(Map.of("content", "late", "lineNumber", 1), admin), Map.class).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(rest.exchange(url(docs() + "/" + id), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", "x", "baseContentHash", "abc"), admin), Map.class)
                .getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, "/api/v2/projects/" + projectId + "/comments?projectDocId=" + id, admin)).isEqualTo(HttpStatus.NOT_FOUND);

        assertThatThrownBy(() -> docService.getDoc(projectId, id)).hasMessageContaining("not found");
        assertThat(docService.getDocs(projectId, null, false)).extracting(ProjectDoc::getId).doesNotContain(id);
        assertThat(docService.getDocs(projectId, null, true)).extracting(ProjectDoc::getId).doesNotContain(id);
        assertThat(docService.getDocSummaries(projectId, null, true)).extracting(s -> s.getId()).doesNotContain(commentId, id);
        assertThatThrownBy(() -> docService.requireDocExists(projectId, id)).hasMessageContaining("not found");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM doc_versions WHERE doc_id = ?", Integer.class, id))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM comments WHERE project_doc_id = ?", Integer.class, id))
                .isEqualTo(1);
    }

    /** A thread on a trashed doc is unreachable by comment id on v1 and v2 until the doc is restored. */
    @Test
    void commentsOfATrashedDocAreUnreachableByIdOnV1AndV2UntilRestored() {
        String id = createDoc("Plan", "one\n", null);
        Map comment = post(docs() + "/" + id + "/comments", Map.of("content", "hello", "lineNumber", 1));
        String cid = (String) comment.get("id");
        String v2 = "/api/v2/projects/" + projectId + "/comments/" + cid;
        String reply = (String) post(v2 + "/replies", Map.of("content", "first")).get("id");
        delete(docs() + "/" + id, admin);

        String v1 = docs() + "/" + id + "/comments/" + cid;
        assertThat(sendStatus(HttpMethod.POST, v1 + "/replies", Map.of("content", "late"))).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.PATCH, v1 + "/resolve", null)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.DELETE, v1, null)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.PATCH, v2, Map.of("status", "RESOLVED"))).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.POST, v2 + "/replies", Map.of("content", "late"))).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.PATCH, v2 + "/replies/" + reply, Map.of("content", "edit")))
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.DELETE, v2 + "/replies/" + reply, null)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.POST, v2 + "/suggestion-decision", Map.of("decision", "REJECT")))
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(sendStatus(HttpMethod.DELETE, v2, null)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM comments WHERE id = ?", Integer.class, cid)).isEqualTo(1);

        rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);

        assertThat(sendStatus(HttpMethod.PATCH, v2, Map.of("status", "RESOLVED"))).isEqualTo(HttpStatus.OK);
        assertThat(sendStatus(HttpMethod.POST, v1 + "/replies", Map.of("content", "back"))).isEqualTo(HttpStatus.CREATED);
    }

    private HttpStatus sendStatus(HttpMethod method, String path, Map<String, Object> body) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(body, admin), String.class)
                .getStatusCode().value());
    }

    /** Old backend revisions hard-delete during a rolling deploy: that works on a row that is already trashed. */
    @Test
    void anOlderRevisionHardDeletingATrashedDocLeavesNoOrphans() {
        String id = createDoc("Plan", "one\n", null);
        save(id, "two\n");
        delete(docs() + "/" + id, admin);

        jdbc.update("DELETE FROM project_docs WHERE id = ?", id);

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM doc_versions WHERE doc_id = ?", Integer.class, id)).isZero();
        assertThat(((List<Map>) getMap(trash()).get("items"))).isEmpty();
    }

    @Test
    void trashingNeverRemovesTheStoredTextOrVersions() {
        String id = createDoc("Plan", "one\n", null);
        String path = jdbc.queryForObject("SELECT storage_path FROM project_docs WHERE id = ?", String.class, id);

        delete(docs() + "/" + id, admin);

        assertThat(jdbc.queryForObject("SELECT storage_path FROM project_docs WHERE id = ?", String.class, id))
                .isEqualTo(path);
        assertThat(jdbc.queryForObject("SELECT deleted_at IS NOT NULL FROM project_docs WHERE id = ?", Boolean.class,
                id)).isTrue();
    }

    // --- helpers ---

    private String docs() {
        return "/api/v1/projects/" + projectId + "/docs";
    }

    private String trash() {
        return "/api/v1/projects/" + projectId + "/trash";
    }

    private String restore(String id) {
        return trash() + "/project_doc/" + id + "/restore";
    }

    private String restoreName(String id) {
        var resp = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return (String) resp.getBody().get("name");
    }

    private String createDoc(String title, String content, String folderId) {
        Map<String, Object> body = new java.util.HashMap<>(Map.of("title", title, "content", content));
        if (folderId != null) {
            body.put("folderId", folderId);
        }
        return (String) post(docs(), body).get("id");
    }

    private void save(String id, String content) {
        String hash = (String) getMap(docs() + "/" + id).get("contentHash");
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(admin);
        headers.set("X-Conductor-Client", "cli/0.73.0");
        var resp = rest.exchange(url(docs() + "/" + id), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", content, "baseContentHash", hash), headers), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
    }

    private ResponseEntity<List> get(String path, HttpHeaders as) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(as), List.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp;
    }

    private static List<Object> titles(ResponseEntity<List> resp) {
        return ((List<Map>) resp.getBody()).stream().map(d -> d.get("title")).toList();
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
