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
 * COND-193: a document remembers the names it had before a rename (TP-29, TP-30, TP-34, TP-110, TP-114). Over HTTP against
 * real Postgres: a read follows a past name inside one Work Item, a write with a base hash is refused with the current name,
 * and nothing is written or created by following a past name.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemDocumentPastNameTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    /** Identifies itself (X-Conductor-Client), as the web app and CLI 0.71 do. */
    HttpHeaders admin;
    /** Sends no X-Conductor-Client, as CLI 0.69 and older do. */
    HttpHeaders legacy;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    String tag;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        String token = loginToken("admin-" + tag + "@pastname.test");
        legacy = json(token);
        admin = json(token);
        admin.set("X-Conductor-Client", "web/1");
        String reviewerEmail = "reviewer-" + tag + "@pastname.test";
        reviewer = json(loginToken(reviewerEmail));
        outsider = json(loginToken("outsider-" + tag + "@pastname.test"));
        projectId = (String) post("/api/v1/projects", Map.of("name", "PN " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites", Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        workItemId = newWorkItem();
    }

    /** TP-29 / AC-P0-5.2: the old name opens the renamed document, and the answer names its current filename. */
    @Test
    void readingByAPastNameOpensTheRenamedDocumentAndShowsItsCurrentFilename() {
        String id = put("notes.md", "quokka\n", null).id;
        rename(id, "meeting-notes.md");

        Map body = getMap(docs() + "/by-filename/notes.md");

        assertThat(body.get("id")).isEqualTo(id);
        assertThat(body.get("filename")).isEqualTo("meeting-notes.md");
        assertThat(body.get("content")).isEqualTo("quokka\n");
    }

    /** TP-110: a document that was never renamed reads as before, and a name nobody had is still a 404. */
    @Test
    void aDocumentCreatedBeforeAnyRenameReadsUnchangedAndAnUnknownNameIs404() {
        String id = put("plain.md", "unchanged\n", null).id;

        Map body = getMap(docs() + "/by-filename/plain.md");

        assertThat(body.get("id")).isEqualTo(id);
        assertThat(body.get("filename")).isEqualTo("plain.md");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_past_filenames WHERE work_item_id = ?",
                Integer.class, workItemId)).isZero();
        assertThat(status(HttpMethod.GET, docs() + "/by-filename/never-existed.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** A live document's current name wins over another document's past name; a past name never blocks a new document. */
    @Test
    void aLiveNameWinsOverAnotherDocumentsPastNameAndAPastNameDoesNotBlockANewDocument() {
        String old = put("notes.md", "old\n", null).id;
        rename(old, "meeting-notes.md");

        Written taken = put("notes.md", "new\n", null);

        assertThat(taken.created).isTrue();
        assertThat(taken.id).isNotEqualTo(old);
        assertThat(getMap(docs() + "/by-filename/notes.md").get("id")).isEqualTo(taken.id);
        assertThat(getMap(docs() + "/by-filename/meeting-notes.md").get("id")).isEqualTo(old);
    }

    /** TP-30 / AC-P0-5.2: a past name of Work Item A never resolves on Work Item B, for a read or a write. */
    @Test
    void aPastNameOfOneWorkItemNeverResolvesOnAnother() {
        String id = put("notes.md", "a-text\n", null).id;
        String hash = hashOf("notes.md");
        rename(id, "meeting-notes.md");
        String other = newWorkItem();
        String otherDocs = docsOf(other);

        assertThat(status(HttpMethod.GET, otherDocs + "/by-filename/notes.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        var write = exchange(HttpMethod.PUT, otherDocs + "/notes.md", admin,
                Map.of("content", "x\n", "contentType", "text/markdown", "baseContentHash", hash));
        assertThat(write.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(write.getBody().get("currentFilename")).isNull();
        assertThat(write.getBody().get("currentContentHash")).isNull();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ?", Integer.class, other)).isZero();
    }

    /** Two documents that once had one name: the one renamed away from it most recently wins. */
    @Test
    void whenTwoDocumentsOnceHadTheSameNameTheMostRecentlyRenamedWins() {
        String first = put("draft.md", "first\n", null).id;
        rename(first, "first.md");
        String second = put("draft.md", "second\n", null).id;
        rename(second, "second.md");

        assertThat(getMap(docs() + "/by-filename/draft.md").get("id")).isEqualTo(second);
    }

    /** A past name of a trashed document is a 404; once it is restored the past names work again. */
    @Test
    void aTrashedDocumentsPastNameIs404UntilItIsRestored() {
        String id = put("notes.md", "text\n", null).id;
        rename(id, "log.md");
        assertThat(status(HttpMethod.DELETE, docs() + "/" + id, admin)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(status(HttpMethod.GET, docs() + "/by-filename/notes.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/by-filename/log.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);

        assertThat(status(HttpMethod.POST, "/api/v1/projects/" + projectId + "/trash/work_item_document/" + id
                + "/restore", admin)).isEqualTo(HttpStatus.OK);
        assertThat(getMap(docs() + "/by-filename/notes.md").get("id")).isEqualTo(id);
    }

    /** a -> b -> a: a resolves directly, b as a past name; one row per name, with its time moved forward. */
    @Test
    void renamedBackTheCurrentNameResolvesDirectlyAndTheOtherAsAPastNameWithOneRowEach() {
        String id = put("a.md", "text\n", null).id;
        rename(id, "b.md");
        rename(id, "a.md");
        rename(id, "b.md");
        rename(id, "a.md");

        assertThat(getMap(docs() + "/by-filename/a.md").get("id")).isEqualTo(id);
        assertThat(getMap(docs() + "/by-filename/b.md").get("filename")).isEqualTo("a.md");
        assertThat(jdbc.queryForList("SELECT filename FROM document_past_filenames WHERE document_id = ?", String.class, id))
                .containsExactlyInAnyOrder("a.md", "b.md");
        Map listed = ((List<Map>) getList(docs())).get(0);
        assertThat((List) listed.get("pastFilenames")).containsExactly("b.md");
    }

    /** TP-34 / AC-P0-5.8: a write with a base hash to a past name is a 409 naming the current filename; nothing is created. */
    @Test
    void aWriteWithABaseHashToAPastNameIs409NamingTheCurrentFilenameAndCreatesNothing() {
        String id = put("notes.md", "one\n", null).id;
        String hash = hashOf("notes.md");
        rename(id, "log.md");

        var refused = exchange(HttpMethod.PUT, docs() + "/notes.md", admin,
                Map.of("content", "two\n", "contentType", "text/markdown", "baseContentHash", hash));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isEqualTo("log.md");
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(hash);
        assertThat(String.valueOf(refused.getBody().get("detail"))).contains("log.md");
        assertThat(filenames(docs())).containsExactly("log.md");
        assertThat(status(HttpMethod.GET, docs() + "/by-filename/notes.md", admin)).isEqualTo(HttpStatus.OK); // still a past name
        assertThat(getMap(docs() + "/by-filename/log.md").get("content")).isEqualTo("one\n");

        // The retry the web editor makes: the current name with the same base hash lands on the renamed document.
        var retried = exchange(HttpMethod.PUT, docs() + "/log.md", admin,
                Map.of("content", "two\n", "contentType", "text/markdown", "baseContentHash", hash));
        assertThat(retried.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(retried.getBody().get("id")).isEqualTo(id);
        assertThat(getMap(docs() + "/by-filename/log.md").get("content")).isEqualTo("two\n");
    }

    /** TP-114: a legacy hash-less PUT (no X-Conductor-Client) to a past name creates a new document, as before. */
    @Test
    void aLegacyHashlessPutToAPastNameCreatesANewDocumentAsBefore() {
        String id = put("notes.md", "one\n", null).id;
        rename(id, "log.md");

        var created = exchange(HttpMethod.PUT, docs() + "/notes.md", legacy,
                Map.of("content", "fresh\n", "contentType", "text/markdown"));

        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(created.getBody().get("id")).isNotEqualTo(id);
        assertThat(filenames(docs())).containsExactlyInAnyOrder("log.md", "notes.md");
        // After that the new document's current name wins for reads.
        assertThat(getMap(docs() + "/by-filename/notes.md").get("id")).isEqualTo(created.getBody().get("id"));
    }

    /** Any create without a base hash makes a new document, whichever client sends it. */
    @Test
    void anIdentifiedClientWithoutABaseHashAlsoCreatesANewDocumentAtAPastName() {
        String id = put("notes.md", "one\n", null).id;
        rename(id, "log.md");

        var created = exchange(HttpMethod.PUT, docs() + "/notes.md", admin,
                Map.of("content", "fresh\n", "contentType", "text/markdown"));

        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(created.getBody().get("id")).isNotEqualTo(id);
    }

    /** Ruling 6: the exact-text edit never follows a past name; it is the same 409 and changes nothing. */
    @Test
    void anExactTextEditAtAPastNameIs409NamingTheCurrentFilenameAndChangesNothing() {
        String id = put("notes.md", "hello world\n", null).id;
        String hash = hashOf("notes.md");
        rename(id, "log.md");

        var refused = exchange(HttpMethod.PATCH, docs() + "/notes.md", admin, Map.of("baseContentHash", hash,
                "edits", List.of(Map.of("oldText", "world", "newText", "there"))));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentFilename")).isEqualTo("log.md");
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(hash);
        assertThat(getMap(docs() + "/by-filename/log.md").get("content")).isEqualTo("hello world\n");
        assertThat(hashOf("log.md")).isEqualTo(hash);
    }

    /** Ruling 6: delete, versions and restore with a past name are 404 and change nothing. */
    @Test
    void deleteAndVersionRoutesDoNotFollowAPastName() {
        String id = put("notes.md", "one\n", null).id;
        rename(id, "log.md");

        assertThat(status(HttpMethod.DELETE, docs() + "/notes.md", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, docs() + "/notes.md/versions", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(exchange(HttpMethod.POST, docs() + "/notes.md/versions/1/restore", admin,
                Map.of("baseContentHash", hashOf("log.md"))).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(filenames(docs())).containsExactly("log.md");
    }

    /** Ruling 7: access is checked before a past name is looked up: a Reviewer gets 403, an outsider 404 with no filename. */
    @Test
    void aReviewerGets403AndANonMemberGets404WithoutLearningTheCurrentFilename() {
        String id = put("notes.md", "one\n", null).id;
        String hash = hashOf("notes.md");
        rename(id, "secret-name.md");
        Map<String, Object> body = Map.of("content", "x\n", "contentType", "text/markdown", "baseContentHash", hash);

        var asReviewer = exchange(HttpMethod.PUT, docs() + "/notes.md", withClient(reviewer), body);
        var asOutsider = exchange(HttpMethod.PUT, docs() + "/notes.md", withClient(outsider), body);
        var readAsOutsider = exchange(HttpMethod.GET, docs() + "/by-filename/notes.md", outsider, null);

        assertThat(asReviewer.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(String.valueOf(asReviewer.getBody())).doesNotContain("secret-name.md");
        assertThat(asOutsider.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(String.valueOf(asOutsider.getBody())).doesNotContain("secret-name.md");
        assertThat(readAsOutsider.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(String.valueOf(readAsOutsider.getBody())).doesNotContain("secret-name.md");
    }

    /** AC-P0-5.2 "anyone with access": a member with only the Reviewer role reads by a past name and gets the renamed document. */
    @Test
    void aReviewerOnlyMemberReadsByAPastNameAndGetsTheRenamedDocument() {
        String id = put("notes.md", "shared\n", null).id;
        rename(id, "meeting-notes.md");

        var resp = exchange(HttpMethod.GET, docs() + "/by-filename/notes.md", reviewer, null);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("id")).isEqualTo(id);
        assertThat(resp.getBody().get("filename")).isEqualTo("meeting-notes.md");
        assertThat(resp.getBody().get("content")).isEqualTo("shared\n");
    }

    /** Ruling 8: purging a trashed document, or deleting its Work Item, removes its past names. */
    @Test
    void purgingADocumentOrDeletingItsWorkItemRemovesItsPastNames() {
        String purged = put("a.md", "a\n", null).id;
        rename(purged, "a2.md");
        String kept = put("k.md", "k\n", null).id;
        rename(kept, "k2.md");
        assertThat(status(HttpMethod.DELETE, docs() + "/" + purged, admin)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(status(HttpMethod.DELETE, "/api/v1/projects/" + projectId + "/trash/work_item_document/" + purged, admin))
                .isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(pastRows(purged)).isZero();
        assertThat(pastRows(kept)).isEqualTo(1);
        assertThat(status(HttpMethod.DELETE, "/api/v2/projects/" + projectId + "/work-items/" + workItemId, admin))
                .isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_past_filenames WHERE work_item_id = ?",
                Integer.class, workItemId)).isZero();
    }

    /** Ruling 10: the list carries pastFilenames, without a name a live document holds and with each name on one document. */
    @Test
    void theListCarriesPastFilenamesOnOneDocumentEachAndNeverShadowsALiveName() {
        String first = put("draft.md", "first\n", null).id;
        rename(first, "first.md");
        String second = put("draft.md", "second\n", null).id;
        rename(second, "second.md");
        String third = put("x.md", "x\n", null).id;
        rename(third, "y.md");
        put("x.md", "x live\n", null); // a live document now holds x.md
        String never = put("never-renamed.md", "n\n", null).id;

        Map<String, List> byId = new HashMap<>();
        for (Map d : (List<Map>) getList(docs())) {
            byId.put((String) d.get("id"), (List) d.get("pastFilenames"));
        }

        assertThat(byId.get(second)).containsExactly("draft.md");
        assertThat(byId.get(first)).isEmpty();
        assertThat(byId.get(third)).isEmpty();
        assertThat(byId.get(never)).isEmpty();
    }

    // --- helpers ---

    private record Written(String id, boolean created) { }

    private String newWorkItem() {
        return (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD " + UUID.randomUUID(), "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    private String docs() {
        return docsOf(workItemId);
    }

    private String docsOf(String workItem) {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItem + "/documents";
    }

    private Written put(String filename, String content, String baseHash) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (baseHash != null) {
            body.put("baseContentHash", baseHash);
        }
        var resp = exchange(HttpMethod.PUT, docs() + "/" + filename, admin, body);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return new Written((String) resp.getBody().get("id"), resp.getStatusCode() == HttpStatus.CREATED);
    }

    private void rename(String id, String filename) {
        var resp = exchange(HttpMethod.POST, docs() + "/" + id + "/rename", admin, Map.of("filename", filename));
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
    }

    private String hashOf(String filename) {
        return (String) getMap(docs() + "/by-filename/" + filename).get("contentHash");
    }

    private int pastRows(String documentId) {
        return jdbc.queryForObject("SELECT count(*) FROM document_past_filenames WHERE document_id = ?", Integer.class, documentId);
    }

    private List<Object> filenames(String path) {
        return ((List<Map>) getList(path)).stream().map(d -> d.get("filename")).toList();
    }

    private ResponseEntity<Map> exchange(HttpMethod method, String path, HttpHeaders as, Object body) {
        return rest.exchange(url(path), method, new HttpEntity<>(body, as), Map.class);
    }

    private HttpStatus status(HttpMethod method, String path, HttpHeaders as) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(as), String.class)
                .getStatusCode().value());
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

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }

    private String loginToken(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        return (String) login.getBody().get("accessToken");
    }

    private static HttpHeaders withClient(HttpHeaders headers) {
        HttpHeaders copy = new HttpHeaders();
        copy.putAll(headers);
        copy.set("X-Conductor-Client", "web/1");
        return copy;
    }

    private static HttpHeaders json(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }

    /** COND-167: History opened before someone renamed the document reads that document's versions by its id. */
    @Test
    void versionsFollowTheDocumentAfterARenameEvenWhenItsOldNameIsTakenAgain() {
        String id = put("notes.md", "quokka\n", null).id;
        rename(id, "plan.md");
        String versions = docs() + "/notes.md/versions";

        assertThat(getMap(versions + "/1?documentId=" + id).get("content")).isEqualTo("quokka\n");

        put("notes.md", "someone else's\n", null);
        assertThat(getMap(versions + "/1").get("content")).isEqualTo("someone else's\n");
        assertThat(getMap(versions + "/1?documentId=" + id).get("content")).isEqualTo("quokka\n");
        assertThat((List) getMap(versions + "?documentId=" + id).get("versions")).hasSize(1);

        String elsewhere = "/api/v2/projects/" + projectId + "/work-items/" + newWorkItem() + "/documents/notes.md/versions";
        assertThat(rest.exchange(url(elsewhere + "?documentId=" + id), HttpMethod.GET, new HttpEntity<>(admin), Map.class)
                .getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }
}
