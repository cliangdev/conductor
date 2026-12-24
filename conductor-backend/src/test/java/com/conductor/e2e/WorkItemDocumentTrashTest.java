package com.conductor.e2e;

import com.conductor.service.StorageService;
import com.conductor.service.view.WorkItemSnapshot;
import com.conductor.service.WorkItemSnapshotService;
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

/**
 * COND-162: deleting a Work Item document moves it to the Workspace trash (TP-76, TP-77, TP-92, TP-99, TP-79). Over
 * HTTP against real Postgres: a trashed document is invisible on every surface, restore brings it back with every
 * version and adds none, only an Editor may delete or restore, and deleting the Work Item purges trashed documents.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemDocumentTrashTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;
    @Autowired StorageService storage;
    @Autowired WorkItemSnapshotService snapshots;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders projectKey;
    String tag;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@witrash.test");
        String reviewerEmail = "reviewer-" + tag + "@witrash.test";
        reviewer = login(reviewerEmail);
        projectId = (String) post("/api/v1/projects", Map.of("name", "WITrash " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "bot-" + tag)).get("key"));
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    /** TP-76 / AC-P0-8.1: the delete hides the document everywhere and the trash says who, when and where. */
    @Test
    void deletingADocumentTrashesItAndEveryReadSaysNotFoundWhileTheTrashListsWhoAndWhen() {
        String id = put("plan.md", "quokka plan\n", null);
        put("other.md", "unrelated\n", null);
        Map comment = post("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/comments",
                Map.of("documentId", id, "content", "hello", "lineNumber", 1));

        assertThat(delete(docs() + "/" + id, admin)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(filenames(docs())).containsExactly("other.md");
        assertThat(status(HttpMethod.GET, docs() + "/" + id, admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/by-filename/plan.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/plan.md/versions", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/by-filename/other.md", admin)).isEqualTo(HttpStatus.OK);
        assertThat(search("quokka")).isEmpty();
        assertThat(rest.exchange(url(docs() + "/plan.md/versions/1/restore"), HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", "x"), admin), String.class).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        Map trash = getMap(trash());
        assertThat(trash.get("retentionDays")).isEqualTo(30);
        List<Map> items = (List<Map>) trash.get("items");
        assertThat(items).hasSize(1);
        Map item = items.get(0);
        assertThat(item.get("kind")).isEqualTo("work_item_document");
        assertThat(item.get("id")).isEqualTo(id);
        assertThat(item.get("name")).isEqualTo("plan.md");
        assertThat((String) item.get("location")).matches("[A-Z0-9]+-\\d+ / plan\\.md");
        assertThat(item.get("daysLeft")).isEqualTo(30);
        assertThat(item.get("deletedAt")).isNotNull();
        Map by = (Map) item.get("deletedBy");
        assertThat(by.get("id")).isEqualTo(jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class,
                "admin-" + tag + "@witrash.test"));
        assertThat(comment.get("id")).isNotNull();
    }

    /** TP-76: an agent (a project key, the path MCP takes) trashes a document the same way and is named. */
    @Test
    void anAgentDeleteTrashesTheDocumentAndTheTrashNamesTheKey() {
        String id = put("plan.md", "words\n", null);

        assertThat(delete(docs() + "/" + id, projectKey)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(status(HttpMethod.GET, docs() + "/by-filename/plan.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        Map item = ((List<Map>) getMap(trash()).get("items")).get(0);
        assertThat(((Map) item.get("deletedBy")).get("id")).isNull();
        assertThat(((Map) item.get("deletedBy")).get("name")).isEqualTo("bot-" + tag);
    }

    /** TP-76 / AC-P0-8.2: back with every version; the trash keeps the stored objects (nothing is deleted on trash). */
    @Test
    void trashKeepsRowVersionsAndObjectsAndRestoreReturnsEveryVersionAtItsOriginalName() {
        String id = put("plan.md", "one\n", null);
        put("plan.md", "two\n", hashOf("plan.md"));
        List<String> objects = jdbc.queryForList("SELECT storage_path FROM document_versions WHERE document_id = ?",
                String.class, id);
        assertThat(objects).hasSize(2);

        delete(docs() + "/plan.md", admin);

        objects.forEach(path -> assertThat(storage.objectSize(path)).as(path).isPresent());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_versions WHERE document_id = ?", Integer.class, id))
                .isEqualTo(2);

        var restored = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);

        assertThat(restored.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(restored.getBody().get("kind")).isEqualTo("work_item_document");
        assertThat(restored.getBody().get("name")).isEqualTo("plan.md");
        assertThat(getMap(docs() + "/by-filename/plan.md").get("id")).isEqualTo(id);
        assertThat((String) getMap(docs() + "/by-filename/plan.md").get("content")).isEqualTo("two\n");
        assertThat(versionNumbers("plan.md")).containsExactly(2, 1);
        assertThat((List<Map>) getMap(trash()).get("items")).isEmpty();
        assertThat(search("two")).hasSize(1);
    }

    /** TP-76 / AC-P0-8.2: a taken filename comes back as "plan (restored).md", then "(restored 2)". */
    @Test
    void aTakenFilenameComesBackWithARestoredSuffixThenANumberedOne() {
        String first = put("plan.md", "one\n", null);
        delete(docs() + "/" + first, admin);
        String second = put("plan.md", "two\n", null);
        delete(docs() + "/" + second, admin);
        put("plan.md", "three\n", null);

        assertThat(restoreName(first)).isEqualTo("plan (restored).md");
        assertThat(restoreName(second)).isEqualTo("plan (restored 2).md");
        assertThat(filenames(docs())).containsExactlyInAnyOrder("plan.md", "plan (restored).md", "plan (restored 2).md");
    }

    /** The name is freed: writing to a trashed filename makes a NEW document, never the trashed one. */
    @Test
    void writingToATrashedFilenameCreatesANewDocument() {
        String old = put("plan.md", "old\n", null);
        delete(docs() + "/" + old, admin);

        String fresh = put("plan.md", "new\n", null);

        assertThat(fresh).isNotEqualTo(old);
        assertThat(versionNumbers("plan.md")).containsExactly(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'plan.md'",
                Integer.class, workItemId)).isEqualTo(2);
    }

    /** TP-92 / AC-P0-1.6: version 9, deleted and restored twice, saves as 10; restoring adds no version. */
    @Test
    void aDocumentAtVersionNineRestoredTwiceSavesAsVersionTenAndNoNumberRepeats() {
        String id = put("plan.md", "v1\n", null);
        for (int n = 2; n <= 9; n++) {
            put("plan.md", "v" + n + "\n", hashOf("plan.md"));
        }
        assertThat(versionNumbers("plan.md")).first().isEqualTo(9);

        delete(docs() + "/" + id, admin);
        restoreName(id);
        assertThat(versionNumbers("plan.md")).first().isEqualTo(9);
        delete(docs() + "/" + id, admin);
        restoreName(id);
        assertThat(versionNumbers("plan.md")).first().isEqualTo(9);

        put("plan.md", "v10\n", hashOf("plan.md"));

        assertThat(versionNumbers("plan.md")).containsExactly(10, 9, 8, 7, 6, 5, 4, 3, 2, 1);
    }

    /** TP-99 / AC-P0-8.1: absent from snapshots (get_work_item reads, knowledge) and from the work item's comment lists. */
    @Test
    void aTrashedDocumentIsAbsentFromSnapshotsDocumentListsAndCommentThreads() {
        String id = put("plan.md", "plan text\n", null);
        put("keep.md", "keep text\n", null);
        Map comment = post("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/comments",
                Map.of("documentId", id, "content", "thread on plan", "lineNumber", 1));
        String commentId = (String) comment.get("id");
        delete(docs() + "/" + id, admin);

        WorkItemSnapshot snapshot = snapshots.complete(snapshots.load(workItemId).orElseThrow());
        assertThat(snapshot.documents()).extracting(WorkItemSnapshot.Doc::filename).containsExactly("keep.md");
        assertThat(snapshot.comments()).isEmpty();

        String comments = "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/comments";
        assertThat((List) getList(comments)).isEmpty();
        assertThat(status(HttpMethod.GET, "/api/v2/projects/" + projectId + "/comments?workItemId=" + workItemId
                + "&documentId=" + id, admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(rest.exchange(url("/api/v2/projects/" + projectId + "/comments/" + commentId), HttpMethod.PATCH,
                new HttpEntity<>(Map.of("status", "RESOLVED"), admin), String.class).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(rest.exchange(url(comments), HttpMethod.POST, new HttpEntity<>(
                Map.of("documentId", id, "content", "late", "lineNumber", 1), admin), String.class).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM comments WHERE id = ?", Integer.class, commentId)).isEqualTo(1);

        restoreName(id);

        assertThat(getList(comments)).hasSize(1);
    }

    /** AC-P0-9.4 / TP-99: a trashed document is not searchable, a restored one is again. */
    @Test
    void aTrashedDocumentIsNotSearchedForAndIsFoundAgainAfterRestore() {
        String id = put("wombat.md", "wombat habitat\n", null);
        assertThat(search("wombat")).hasSize(1);

        delete(docs() + "/" + id, admin);
        assertThat(search("wombat")).isEmpty();

        restoreName(id);
        assertThat(search("wombat")).hasSize(1);
    }

    /** TP-79 / AC-P0-8.4: a Reviewer-only member may not delete or restore; a non-member gets 404 on restore. */
    @Test
    void aReviewerOnlyMemberGets403OnDeleteAndRestoreAndNothingChanges() {
        String live = put("plan.md", "one\n", null);
        String trashed = put("gone.md", "x\n", null);
        delete(docs() + "/" + trashed, admin);

        assertThat(delete(docs() + "/" + live, reviewer)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(status(HttpMethod.GET, docs() + "/by-filename/plan.md", admin)).isEqualTo(HttpStatus.OK);
        assertThat(status(HttpMethod.POST, restore(trashed), reviewer)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat((List<Map>) getMap(trash()).get("items")).hasSize(1);
        assertThat(status(HttpMethod.GET, trash(), reviewer)).isEqualTo(HttpStatus.OK);
    }

    /** COND-191 AC-P0-6.1: a member with the Editor (CREATOR) role, not an Admin, deletes and the Trash names that person. */
    @Test
    void anEditorsDeleteTrashesTheDocumentAndTheTrashNamesTheEditor() {
        String editorEmail = "editor-" + tag + "@witrash.test";
        HttpHeaders editor = login(editorEmail);
        var invite = post("/api/v1/projects/" + projectId + "/invites", Map.of("email", editorEmail, "role", "CREATOR"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), editor), Map.class);
        String id = put("notes.md", "words\n", null);

        assertThat(delete(docs() + "/" + id, editor)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(filenames(docs())).isEmpty();
        Map by = (Map) ((List<Map>) getMap(trash()).get("items")).get(0).get("deletedBy");
        assertThat(by.get("id")).isEqualTo(jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, editorEmail));
        assertThat(by.get("name")).isEqualTo(jdbc.queryForObject("SELECT name FROM users WHERE email = ?", String.class, editorEmail));
        assertThat(by.get("name")).isNotNull();
    }

    /** COND-191 TP-42 / AC-P0-6.3: a Reviewer-only member's direct DELETE is 403, and the document, versions and trash are untouched. */
    @Test
    void aReviewerOnlyMembersDirectDeleteIs403AndTheDocumentStaysWithItsVersions() {
        String id = put("notes.md", "one\n", null);
        put("notes.md", "two\n", hashOf("notes.md"));

        var denied = rest.exchange(url(docs() + "/" + id), HttpMethod.DELETE, new HttpEntity<>(reviewer), String.class);

        assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(filenames(docs())).containsExactly("notes.md");
        assertThat(versionNumbers("notes.md")).containsExactly(2, 1);
        assertThat((List<Map>) getMap(trash()).get("items")).isEmpty();
    }

    /** COND-191 TP-62 / AC-P0-6.2: restoring a deleted document brings back every version and its comment threads. */
    @Test
    void aRestoredDocumentComesBackWithItsVersionsAndItsComments() {
        String id = put("notes.md", "one\n", null);
        put("notes.md", "two\n", hashOf("notes.md"));
        String comments = "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/comments";
        String commentId = (String) post(comments,
                Map.of("documentId", id, "content", "keep this thread", "lineNumber", 1)).get("id");
        assertThat(delete(docs() + "/" + id, admin)).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(getList(comments)).isEmpty();

        assertThat(restoreName(id)).isEqualTo("notes.md");

        assertThat(filenames(docs())).containsExactly("notes.md");
        assertThat(versionNumbers("notes.md")).containsExactly(2, 1);
        List<Map> threads = getList(comments);
        assertThat(threads).hasSize(1);
        assertThat(threads.get(0).get("id")).isEqualTo(commentId);
        assertThat(threads.get(0).get("documentId")).isEqualTo(id);
        assertThat(threads.get(0).get("content")).isEqualTo("keep this thread");
    }

    /** TP-77 / AC-P0-8.5: deleting the Work Item purges its trashed and live documents, versions, index rows and files. */
    @Test
    void deletingTheWorkItemPurgesTrashedAndLiveDocumentsWithVersionsIndexRowsAndFiles() {
        String trashed = put("old.md", "zebrafish one\n", null);
        put("old.md", "zebrafish two\n", hashOf("old.md"));
        String live = put("live.md", "narwhal\n", null);
        List<String> objects = jdbc.queryForList(
                "SELECT storage_path FROM document_versions WHERE document_id IN (?, ?)", String.class, trashed, live);
        assertThat(objects).hasSize(3);
        delete(docs() + "/" + trashed, admin);
        assertThat(search("narwhal")).hasSize(1);

        assertThat(delete("/api/v2/projects/" + projectId + "/work-items/" + workItemId, admin))
                .isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE id IN (?, ?)", Integer.class, trashed, live))
                .isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_versions WHERE document_id IN (?, ?)",
                Integer.class, trashed, live)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE kind = 'work_item_document' "
                + "AND document_id IN (?, ?)", Integer.class, trashed, live)).isZero();
        objects.forEach(path -> assertThat(storage.objectSize(path)).as(path).isEmpty());
        assertThat((List<Map>) getMap(trash()).get("items")).isEmpty();
    }

    @Test
    void restoringSomethingNotInTheTrashIs404() {
        String live = put("plan.md", "x\n", null);

        assertThat(status(HttpMethod.POST, restore(live), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, restore("no-such-id"), admin)).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void anotherWorkspacesTrashedDocumentCannotBeRestoredThroughThisOne() {
        String id = put("plan.md", "one\n", null);
        delete(docs() + "/" + id, admin);
        String other = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t")).get("id");

        assertThat(status(HttpMethod.POST, "/api/v1/projects/" + other + "/trash/work_item_document/" + id
                + "/restore", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat((List<Map>) getMap("/api/v1/projects/" + other + "/trash").get("items")).isEmpty();
    }

    // --- helpers ---

    private String docs() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents";
    }

    private String trash() {
        return "/api/v1/projects/" + projectId + "/trash";
    }

    private String restore(String id) {
        return trash() + "/work_item_document/" + id + "/restore";
    }

    private String restoreName(String id) {
        var resp = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return (String) resp.getBody().get("name");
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
