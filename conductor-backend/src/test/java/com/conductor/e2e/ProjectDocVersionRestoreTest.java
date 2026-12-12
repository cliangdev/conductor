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

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-156: the Project Doc version API matches Work Item documents (TP-59, TP-60, TP-88, and TP-109 for the fields
 * old clients rely on). Runs over HTTP against real Postgres.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class ProjectDocVersionRestoreTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    HttpHeaders projectKey;
    HttpHeaders userKey;
    String tag;
    String projectId;
    String docId;
    String hash;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@pdv.test");
        String reviewerEmail = "reviewer-" + tag + "@pdv.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@pdv.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "PDV " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "project-bot-" + tag)).get("key"));
        userKey = json((String) post("/api/v1/api-keys", Map.of("label", "laptop-" + tag)).get("key"));
        docId = (String) post(docs(), Map.of("title", "Plan", "content", "one\n")).get("id");
        hash = DocumentContent.sha256Hex("one\n");
    }

    /** TP-59 / AC-P0-4.4: a Reviewer-only member may read History but not restore. */
    @Test
    void aReviewerOnlyMemberCanReadHistoryButGets403OnRestoreAndNothingChanges() {
        save("two\n");

        assertThat(rest.exchange(url(versionsUrl()), HttpMethod.GET, new HttpEntity<>(reviewer), List.class)
                .getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(rest.exchange(url(versionsUrl() + "/" + idOf(1)), HttpMethod.GET, new HttpEntity<>(reviewer),
                Map.class).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(restore(1, hash, reviewer, "cli/0.73.0").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(versionCount()).isEqualTo(2);
        assertThat(currentContent()).isEqualTo("two\n");
    }

    /** TP-59 / AC-P0-4.5: someone saved after the panel opened. */
    @Test
    void aStaleBaseHashGets409WithTheCurrentHashAndNothingIsRestored() {
        save("two\n");
        String stale = hash;
        save("three\n");

        var resp = restore(1, stale, admin, "cli/0.73.0");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(resp.getBody().get("currentContentHash")).isEqualTo(DocumentContent.sha256Hex("three\n"));
        assertThat(versionCount()).isEqualTo(3);
        assertThat(currentContent()).isEqualTo("three\n");
    }

    /** TP-59: the current hash makes the next version, named in the response, and the doc fields stay. */
    @Test
    void theCurrentBaseHashMakesTheNextVersionAndTheResponseNamesIt() {
        save("two\n");
        save("three\n");

        var resp = restore(1, hash, admin, "cli/0.73.0");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        Map body = resp.getBody();
        assertThat(body.get("alreadyCurrent")).isEqualTo(false);
        assertThat(body.get("content")).isEqualTo("one\n");
        assertThat(body.get("contentHash")).isEqualTo(DocumentContent.sha256Hex("one\n"));
        assertThat(body.get("title")).isEqualTo("Plan");
        Map version = (Map) body.get("version");
        assertThat(version.get("versionNumber")).isEqualTo(4);
        assertThat(version.get("source")).isEqualTo("restore");
        assertThat(version.get("restoredFrom")).isEqualTo(1);
        assertThat(version.get("contentHash")).isEqualTo(DocumentContent.sha256Hex("one\n"));
        assertThat(version.get("sizeBytes")).isEqualTo(4);
        assertThat(versionCount()).isEqualTo(4);
        assertThat(currentContent()).isEqualTo("one\n");
    }

    @Test
    void restoringTextEqualToTheCurrentTextSucceedsAddsNothingAndSaysSo() {
        save("two\n");
        save("one\n");

        var resp = restore(1, hash, admin, "cli/0.73.0");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(true);
        assertThat(resp.getBody().get("version")).isNull();
        assertThat(versionCount()).isEqualTo(3);
    }

    /** TP-109: clients held to the hash get 428; older and unidentified clients, which send no body, still work. */
    @Test
    void aMissingHashIs428ForCli073AndWebButAnOlderClientIsLetThroughWithADeprecationWarning() {
        save("two\n");

        for (String client : new String[] {"cli/0.73.0", "cli/0.80.1", "web"}) {
            var refused = rest.exchange(url(restoreUrl(1)), HttpMethod.POST,
                    new HttpEntity<>(null, withClient(admin, client)), Map.class);
            assertThat(refused.getStatusCode()).as(client).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
            assertThat(refused.getHeaders().getFirst("Deprecation")).isNull();
        }
        assertThat(versionCount()).isEqualTo(2);

        for (String client : new String[] {"cli/0.71.0", null}) {
            var accepted = rest.exchange(url(restoreUrl(1)), HttpMethod.POST,
                    new HttpEntity<>(null, withClient(admin, client)), Map.class);
            assertThat(accepted.getStatusCode()).as(String.valueOf(client)).isEqualTo(HttpStatus.OK);
            assertThat(accepted.getHeaders().getFirst("Deprecation")).isEqualTo("true");
            assertThat(accepted.getHeaders().getFirst("Warning")).startsWith("299 -");
            assertThat(accepted.getBody().get("content")).isEqualTo("one\n");
            hash = DocumentContent.sha256Hex("one\n");
            save("two\n");
        }
    }

    /** A stale hash is 409 whoever sends it, including an old client. */
    @Test
    void aStaleHashIs409ForAnOldClientToo() {
        save("two\n");

        var resp = restore(1, DocumentContent.sha256Hex("old"), admin, "cli/0.71.0");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(versionCount()).isEqualTo(2);
    }

    @Test
    void anUnknownVersionOrOneOfAnotherDocIs404() {
        save("two\n");
        String other = (String) post(docs(), Map.of("title", "Other", "content", "x")).get("id");

        assertThat(restoreTo("no-such-id", hash, admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(rest.exchange(url(docs() + "/" + other + "/versions/" + idOf(1) + "/restore"), HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", hash), withClient(admin, "cli/0.73.0")), Map.class)
                .getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** TP-60 / AC-P0-4.7: a non-member sees nothing about the doc or its versions. */
    @Test
    void aNonMemberGets404ForTheListAVersionACompareAndTheWrites() {
        save("two\n");
        String v1 = idOf(1);
        String v2 = idOf(2);

        assertThat(status(HttpMethod.GET, versionsUrl(), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, versionsUrl() + "?limit=10", outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, versionsUrl() + "/" + v1, outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, versionsUrl() + "/" + v2, outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(restore(1, hash, outsider, "cli/0.73.0").getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(name(v1, "x", outsider).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(versionCount()).isEqualTo(2);
    }

    /** TP-88 / AC-P0-6.2: 100 characters pass, 101 after trimming get 422 and the old name stays. */
    @Test
    void aNameOf101CharactersGets422AndTheOldNameStays() {
        save("two\n");
        String v1 = idOf(1);
        assertThat(name(v1, "Old name", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        assertThat(name(v1, "  " + "x".repeat(101) + "  ", admin).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(name(v1, "two\nlines", admin).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(storedName(1)).isEqualTo("Old name");
        assertThat(name(v1, "x".repeat(100), admin).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    /** TP-88 / AC-P0-6.3: a Reviewer-only member gets 403 and the name stays. */
    @Test
    void aReviewerOnlyMemberGets403OnNameAndTheNameStays() {
        save("two\n");
        String v1 = idOf(1);
        assertThat(name(v1, "Keep", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        assertThat(name(v1, "Changed", reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(storedName(1)).isEqualTo("Keep");
    }

    @Test
    void namingTrimsClearsAndTheNamedFilterPagesInSql() {
        for (String text : new String[] {"two\n", "three\n", "four\n", "five\n", "six\n"}) {
            save(text);
        }
        for (int n : new int[] {1, 2, 4, 6}) {
            assertThat(name(idOf(n), "  Same  ", admin).getStatusCode()).isEqualTo(HttpStatus.OK);
        }
        assertThat(storedName(1)).isEqualTo("Same");

        Map first = getMap(versionsUrl() + "?named=true&limit=3");
        assertThat(numbers(first)).containsExactly(6, 4, 2);
        Map second = getMap(versionsUrl() + "?named=true&limit=3&cursor=" + first.get("nextCursor"));
        assertThat(numbers(second)).containsExactly(1);
        assertThat(second.get("nextCursor")).isNull();

        var cleared = name(idOf(1), "   ", admin);
        assertThat(cleared.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(cleared.getBody().get("name")).isNull();
        assertThat(versionCount()).isEqualTo(6);
        assertThat(currentContent()).isEqualTo("six\n");
    }

    /** TP-109: the list keeps its bare-array shape and fields, and gains the new ones. */
    @Test
    void theUnpagedListStaysABareArrayWithEveryOldFieldPlusTheNewOnes() {
        save("two\n");

        var resp = rest.exchange(url(versionsUrl()), HttpMethod.GET, new HttpEntity<>(admin), List.class);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<Map> versions = resp.getBody();
        assertThat(versions).extracting(v -> v.get("versionNumber")).containsExactly(2, 1);
        Map newest = versions.get(0);
        assertThat(newest).containsKeys("id", "docId", "versionNumber", "authorId", "authorName", "createdAt");
        assertThat(newest.get("docId")).isEqualTo(docId);
        assertThat(newest.get("contentHash")).isEqualTo(DocumentContent.sha256Hex("two\n"));
        assertThat(newest.get("sizeBytes")).isEqualTo(4);
        assertThat(newest.get("source")).isIn("web", "api", "agent");
        assertThat(newest).containsKeys("name", "restoredFrom");
    }

    @Test
    void askingForPagingReturnsPagesOfTheRequestedSizeWithACursor() {
        for (int i = 2; i <= 7; i++) {
            save("rev " + i + "\n");
        }

        Map first = getMap(versionsUrl() + "?limit=3");
        assertThat(numbers(first)).containsExactly(7, 6, 5);
        Map second = getMap(versionsUrl() + "?limit=3&cursor=" + first.get("nextCursor"));
        assertThat(numbers(second)).containsExactly(4, 3, 2);
        Map last = getMap(versionsUrl() + "?limit=3&cursor=" + second.get("nextCursor"));
        assertThat(numbers(last)).containsExactly(1);
        assertThat(last.get("nextCursor")).isNull();
        assertThat(rest.exchange(url(versionsUrl() + "?cursor=junk"), HttpMethod.GET, new HttpEntity<>(admin),
                Map.class).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test
    void readingOneVersionKeepsItsFieldsAndWindowsByLines() {
        save("a\nb\nc\n");
        String v2 = idOf(2);

        Map whole = getMap(versionsUrl() + "/" + v2);
        assertThat(whole).containsKeys("id", "docId", "versionNumber", "content", "authorName", "createdAt");
        assertThat(whole.get("content")).isEqualTo("a\nb\nc\n");
        assertThat(whole.get("contentHash")).isEqualTo(DocumentContent.sha256Hex("a\nb\nc\n"));
        assertThat(whole.get("partial")).isNull();

        Map window = getMap(versionsUrl() + "/" + v2 + "?offset=2&limit=1");
        assertThat((String) window.get("content")).isEqualTo("     2\tb");
    }

    @Test
    void aVersionBiggerThanTheReadCapIsCutWithANextOffset() {
        String big = ("x".repeat(99) + "\n").repeat(2_000);
        save(big);

        Map window = getMap(versionsUrl() + "/" + idOf(2) + "?offset=1");

        assertThat(window.get("partial")).isEqualTo(true);
        assertThat((int) window.get("nextOffset")).isGreaterThan(1);
        assertThat(((String) window.get("content")).length()).isLessThanOrEqualTo(150_000);
    }

    @Test
    void aRestoreOrASaveWithAProjectKeyIsLabelledByTheKeyWithSourceAgent() {
        save("two\n");

        var resp = restore(1, hash, projectKey, "cli/0.73.0");

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        Map version = (Map) resp.getBody().get("version");
        assertThat(version.get("source")).isEqualTo("agent");
        assertThat(version.get("restoredFrom")).isEqualTo(1);
        assertThat(version.get("authorName")).isEqualTo("project-bot-" + tag);
        assertThat(version.get("authorId")).isNull();
    }

    @Test
    void aRestoreWithAUserKeyKeepsTheOwnerAsAuthorAndShowsKeyNameWithOwner() {
        save("two\n");
        String ownerId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class,
                "admin-" + tag + "@pdv.test");

        var resp = restore(1, hash, userKey, "cli/0.73.0");

        Map version = (Map) resp.getBody().get("version");
        assertThat(version.get("source")).isEqualTo("agent");
        assertThat(version.get("authorId")).isEqualTo(ownerId);
        assertThat((String) version.get("authorName")).startsWith("laptop-" + tag + " (").endsWith(")");
        assertThat(jdbc.queryForMap("SELECT author_id, author_label FROM doc_versions WHERE version_number = 3 "
                + "AND doc_id = ?", docId)).containsEntry("author_id", ownerId)
                .containsEntry("author_label", "laptop-" + tag);
    }

    @Test
    void aBrowserRestoreIsSourceRestore() {
        save("two\n");

        var resp = restore(1, hash, admin, "web");

        assertThat(((Map) resp.getBody().get("version")).get("source")).isEqualTo("restore");
    }

    // --- helpers ---

    private String docs() {
        return "/api/v1/projects/" + projectId + "/docs";
    }

    private String versionsUrl() {
        return docs() + "/" + docId + "/versions";
    }

    private String restoreUrl(int number) {
        return versionsUrl() + "/" + idOf(number) + "/restore";
    }

    private String idOf(int number) {
        return jdbc.queryForObject("SELECT id FROM doc_versions WHERE doc_id = ? AND version_number = ?",
                String.class, docId, number);
    }

    private int versionCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM doc_versions WHERE doc_id = ?", Integer.class, docId);
    }

    private String storedName(int number) {
        return jdbc.queryForObject("SELECT name FROM doc_versions WHERE doc_id = ? AND version_number = ?",
                String.class, docId, number);
    }

    private String currentContent() {
        return (String) rest.exchange(url(docs() + "/" + docId), HttpMethod.GET, new HttpEntity<>(admin), Map.class)
                .getBody().get("content");
    }

    private Map getMap(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private static List<Object> numbers(Map page) {
        return ((List<Map>) page.get("versions")).stream().map(v -> v.get("versionNumber")).toList();
    }

    private HttpStatus status(HttpMethod method, String path, HttpHeaders as) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(as), Map.class)
                .getStatusCode().value());
    }

    private ResponseEntity<Map> restore(int number, String base, HttpHeaders as, String client) {
        return rest.exchange(url(restoreUrl(number)), HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", base), withClient(as, client)), Map.class);
    }

    private ResponseEntity<Map> restoreTo(String versionId, String base, HttpHeaders as) {
        return rest.exchange(url(versionsUrl() + "/" + versionId + "/restore"), HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", base), withClient(as, "cli/0.73.0")), Map.class);
    }

    private ResponseEntity<Map> name(String versionId, String name, HttpHeaders as) {
        return rest.exchange(url(versionsUrl() + "/" + versionId + "/name"), HttpMethod.PUT,
                new HttpEntity<>(Map.of("name", name), as), Map.class);
    }

    /** Saves new text with the current hash as base, and remembers the new hash. */
    private void save(String content) {
        var resp = rest.exchange(url(docs() + "/" + docId), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", content, "baseContentHash", hash),
                        withClient(admin, "cli/0.73.0")), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        hash = (String) resp.getBody().get("contentHash");
    }

    private static HttpHeaders withClient(HttpHeaders base, String client) {
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(base);
        headers.remove("X-Conductor-Client");
        if (client != null) {
            headers.set("X-Conductor-Client", client);
        }
        return headers;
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
