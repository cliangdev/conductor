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

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-158: wiki revisions can be listed, read, restored and named over the API (TP-63, TP-64, TP-89). Over HTTP
 * against real Postgres.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class KnowledgePageRestoreTest extends AbstractE2ETest {

    private static final String PATH = "notes/plan.md";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    HttpHeaders projectKey;
    HttpHeaders userKey;
    String tag;
    String projectId;
    String ownerId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        String adminEmail = "admin-" + tag + "@kpr.test";
        admin = login(adminEmail);
        String reviewerEmail = "reviewer-" + tag + "@kpr.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@kpr.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "KPR " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "project-bot-" + tag)).get("key"));
        userKey = json((String) post("/api/v1/api-keys", Map.of("label", "laptop-" + tag)).get("key"));
        ownerId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, adminEmail);
    }

    private static String page(String title, String body) {
        return "---\ntype: note\ntitle: " + title + "\n---\n\n" + body + "\n";
    }

    /** TP-63 / AC-P0-4.4: a Reviewer-only member can read History but gets 403 on restore. */
    @Test
    void aReviewerOnlyMemberCanReadHistoryButGets403OnRestoreAndNothingChanges() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);

        assertThat(status(HttpMethod.GET, revisions(), reviewer)).isEqualTo(HttpStatus.OK);
        assertThat(status(HttpMethod.GET, revision(1), reviewer)).isEqualTo(HttpStatus.OK);
        assertThat(restore(1, 2, reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(revisionCount(PATH)).isEqualTo(2);
        assertThat(currentBody(PATH)).contains("two");
    }

    /** TP-63 / AC-P0-4.5: someone saved after the panel opened. */
    @Test
    void aStalePageVersionGets409WithTheCurrentTextAndNothingIsRestored() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);
        write(PATH, page("Plan", "three"), 2);

        var resp = restore(1, 2, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        List<Map> conflicts = (List<Map>) resp.getBody().get("conflicts");
        assertThat(conflicts.get(0).get("path")).isEqualTo(PATH);
        assertThat(conflicts.get(0).get("currentVersion")).isEqualTo(3);
        assertThat((String) conflicts.get(0).get("currentContent")).contains("three");
        assertThat(revisionCount(PATH)).isEqualTo(3);
        assertThat(currentBody(PATH)).contains("three");
    }

    @Test
    void theCurrentVersionMakesTheNextRevisionAndRebuildsLinksAndTheSearchIndex() {
        write("notes/target.md", page("Target", "t"), null);
        write(PATH, page("Plan", "see [t](target.md) zebracorn"), null);
        write(PATH, page("Plan", "no links, quokka"), 1);
        assertThat(linkCount()).isZero();

        var resp = restore(1, 2, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        Map body = resp.getBody();
        assertThat(body.get("alreadyCurrent")).isEqualTo(false);
        assertThat(body.get("version")).isEqualTo(3);
        assertThat(body.get("path")).isEqualTo(PATH);
        Map revision = (Map) body.get("revision");
        assertThat(revision.get("version")).isEqualTo(3);
        assertThat(revision.get("source")).isEqualTo("restore");
        assertThat(revision.get("restoredFrom")).isEqualTo(1);
        assertThat(revision.get("authorId")).isEqualTo(ownerId);
        assertThat(currentBody(PATH)).contains("zebracorn");
        assertThat(revisionCount(PATH)).isEqualTo(3);
        assertThat(linkCount()).isEqualTo(1);
        assertThat(searchPaths("zebracorn")).contains(PATH);
        assertThat(searchPaths("quokka")).doesNotContain(PATH);
    }

    @Test
    void restoringTextEqualToTheCurrentTextSucceedsAddsNothingAndSaysSo() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);
        write(PATH, page("Plan", "one"), 2);

        var resp = restore(1, 3, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(true);
        assertThat(resp.getBody().get("version")).isEqualTo(3);
        assertThat(resp.getBody().get("revision")).isNull();
        assertThat(revisionCount(PATH)).isEqualTo(3);
    }

    /** TP-63 / AC-P0-7.4: an agent with a stale version gets 409 with the current value; with the current one, the new number. */
    @Test
    void anAgentRestoreWithAStaleVersionGets409AndWithTheCurrentOneGetsTheNewVersionNumber() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);

        var stale = restore(1, 1, projectKey);
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(((Map) ((List) stale.getBody().get("conflicts")).get(0)).get("currentVersion")).isEqualTo(2);
        assertThat(revisionCount(PATH)).isEqualTo(2);

        var ok = restore(1, 2, projectKey);
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody().get("version")).isEqualTo(3);
    }

    /** TP-63 / AC-P0-7.5: author and source are recorded from the credential; a restore keeps an agent's source. */
    @Test
    void anAgentRestoreIsRecordedWithTheKeyNameAsAuthorAndSourceAgent() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);

        var viaProjectKey = restore(1, 2, projectKey);
        Map projectRevision = (Map) viaProjectKey.getBody().get("revision");
        assertThat(projectRevision.get("source")).isEqualTo("agent");
        assertThat(projectRevision.get("restoredFrom")).isEqualTo(1);
        assertThat(projectRevision.get("author")).isEqualTo("project-bot-" + tag);
        assertThat(projectRevision.get("authorId")).isNull();

        var viaUserKey = restore(2, 3, userKey);
        Map userRevision = (Map) viaUserKey.getBody().get("revision");
        assertThat(userRevision.get("source")).isEqualTo("agent");
        assertThat(userRevision.get("authorId")).isEqualTo(ownerId);
        assertThat((String) userRevision.get("author")).startsWith("laptop-" + tag + " (").endsWith(")");
        assertThat(jdbc.queryForMap("SELECT author_id, author_label, source, restored_from FROM knowledge_page_revisions "
                + "WHERE version = 4 AND page_id = (SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)",
                projectId, PATH)).containsEntry("author_id", ownerId).containsEntry("author_label", "laptop-" + tag)
                .containsEntry("source", "agent").containsEntry("restored_from", 2);
    }

    /** TP-64 / AC-P0-4.7: a non-member sees nothing about the page or its revisions. */
    @Test
    void aNonMemberGets404ForTheListARevisionARestoreAndAName() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);

        assertThat(status(HttpMethod.GET, revisions(), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, revisions() + "&limit=10", outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, revision(1), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(restore(1, 2, outsider).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(name(1, "x", outsider).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(revisionCount(PATH)).isEqualTo(2);
    }

    @Test
    void aRevisionOfAnotherProjectsPageCannotBeReachedThroughThisProject() {
        write(PATH, page("Plan", "one"), null);
        String other = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t")).get("id");
        rest.exchange(url("/api/v1/projects/" + other + "/knowledge/pages/batch-write"), HttpMethod.POST,
                new HttpEntity<>(Map.of("writes", List.of(Map.of("path", "secret.md", "content", page("S", "hidden")))),
                        admin), Map.class);

        assertThat(status(HttpMethod.GET, revisionOf(projectId, "secret.md", 1), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, revisionOf(projectId, PATH, 9), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.GET, revisionOf(other, PATH, 1), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(restore(1, 1, admin, "secret.md").getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** TP-89 / AC-P0-6.2: 100 characters pass, 101 after trimming get 422 and the old name stays. */
    @Test
    void aNameOf101CharactersGets422AndTheOldNameStays() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);
        assertThat(name(1, "Old name", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        assertThat(name(1, "  " + "x".repeat(101) + "  ", admin).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(name(1, "two\nlines", admin).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(storedName(1)).isEqualTo("Old name");
        assertThat(name(1, "x".repeat(100), admin).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    /** TP-89 / AC-P0-6.3: a Reviewer-only member gets 403 and the name stays. */
    @Test
    void aReviewerOnlyMemberGets403OnNameAndTheNameStays() {
        write(PATH, page("Plan", "one"), null);
        assertThat(name(1, "Keep", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        assertThat(name(1, "Changed", reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(storedName(1)).isEqualTo("Keep");
    }

    @Test
    void namingTrimsClearsAndTheNamedFilterPages() {
        for (int i = 1; i <= 5; i++) {
            write(PATH, page("Plan", "v" + i), i == 1 ? null : i - 1);
        }
        for (int n : new int[] {1, 2, 4}) {
            assertThat(name(n, "  Same  ", admin).getStatusCode()).isEqualTo(HttpStatus.OK);
        }
        assertThat(storedName(1)).isEqualTo("Same");

        Map first = getMap(revisions() + "&named=true&limit=2");
        assertThat(numbers(first)).containsExactly(4, 2);
        Map second = getMap(revisions() + "&named=true&limit=2&cursor=" + first.get("nextCursor"));
        assertThat(numbers(second)).containsExactly(1);
        assertThat(second.get("nextCursor")).isNull();

        var cleared = name(1, "   ", admin);
        assertThat(cleared.getBody().get("name")).isNull();
        assertThat(revisionCount(PATH)).isEqualTo(5);
        assertThat(currentBody(PATH)).contains("v5");
    }

    @Test
    void theUnpagedListStaysABareArrayWithTheOldFieldsPlusTheNewOnesAndLegacyRowsStayReadable() {
        write(PATH, page("Plan", "one"), null);
        write(PATH, page("Plan", "two"), 1);
        jdbc.update("UPDATE knowledge_page_revisions SET source = NULL, author_id = NULL, author_label = 'librarian', "
                + "content_hash = NULL WHERE version = 1 AND page_id = (SELECT id FROM knowledge_pages "
                + "WHERE project_id = ? AND path = ?)", projectId, PATH);

        var resp = rest.exchange(url(revisions()), HttpMethod.GET, new HttpEntity<>(admin), List.class);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<Map> list = resp.getBody();
        assertThat(list).extracting(v -> v.get("version")).containsExactly(2, 1);
        assertThat(list.get(0)).containsKeys("version", "changeKind", "actor", "createdAt", "sourceRefs", "source",
                "author", "authorId", "contentHash", "sizeBytes", "name", "restoredFrom");
        assertThat(list.get(0).get("authorId")).isEqualTo(ownerId);
        assertThat(list.get(1).get("source")).isEqualTo("migration");
        assertThat(list.get(1).get("author")).isEqualTo("librarian");
    }

    @Test
    void readingARevisionReturnsItsTextFromStorageAndWindowsByLines() {
        write(PATH, page("Plan", "a\nb\nc"), null);
        write(PATH, page("Plan", "z"), 1);
        jdbc.update("UPDATE knowledge_page_revisions SET frontmatter = NULL, body = NULL WHERE version = 1 AND page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", projectId, PATH);

        Map whole = getMap(revision(1));
        assertThat((String) whole.get("content")).contains("title: Plan").contains("a\nb\nc");
        assertThat(whole.get("version")).isEqualTo(1);
        assertThat(whole.get("path")).isEqualTo(PATH);
        assertThat(whole.get("contentHash")).isNotNull();
        assertThat(whole.get("partial")).isNull();

        Map window = getMap(revision(1) + "&offset=1&limit=1");
        assertThat((String) window.get("content")).isEqualTo("     1\t---");
    }

    @Test
    void aFrontmatterOnlyRevisionStaysListedAndReadsAsItsFrontmatter() {
        write(PATH, page("Plan", "text"), null);
        write(PATH, page("Plan", "more"), 1);
        jdbc.update("UPDATE knowledge_page_revisions SET frontmatter = CAST(? AS jsonb), body = NULL, content_hash = NULL, "
                + "storage_path = NULL, size_bytes = NULL WHERE version = 1 AND page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)",
                "{\"title\": \"Plan\"}", projectId, PATH);

        assertThat(numbers(getMap(revisions() + "&limit=10"))).containsExactly(2, 1);
        String content = (String) getMap(revision(1)).get("content");
        assertThat(content).contains("title: Plan").doesNotContain("text").doesNotContain("more");
    }

    @Test
    void aRevisionWithNoHashNoBodyAndEmptyFrontmatterIsHidden() {
        write(PATH, page("Plan", "text"), null);
        write(PATH, page("Plan", "more"), 1);
        jdbc.update("UPDATE knowledge_page_revisions SET frontmatter = CAST('{}' AS jsonb), body = '', content_hash = NULL, "
                + "storage_path = NULL, size_bytes = NULL WHERE version = 1 AND page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", projectId, PATH);

        assertThat(numbers(getMap(revisions() + "&limit=10"))).containsExactly(2);
    }

    @Test
    void aRevisionWithJsonNullFrontmatterAndNothingElseIsHidden() {
        write(PATH, page("Plan", "text"), null);
        write(PATH, page("Plan", "more"), 1);
        jdbc.update("UPDATE knowledge_page_revisions SET frontmatter = CAST('null' AS jsonb), body = NULL, content_hash = NULL, "
                + "storage_path = NULL, size_bytes = NULL WHERE version = 1 AND page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", projectId, PATH);

        assertThat(numbers(getMap(revisions() + "&limit=10"))).containsExactly(2);
    }

    @Test
    void aRevisionWithFrontmatterAndAHashButNoObjectOrBodyStillFailsAsMissing() {
        write(PATH, page("Plan", "text"), null);
        write(PATH, page("Plan", "more"), 1);
        jdbc.update("UPDATE knowledge_page_revisions SET body = NULL, storage_path = NULL WHERE version = 1 AND page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", projectId, PATH);

        assertThat(status(HttpMethod.GET, revision(1), admin)).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    }

    @Test
    void aRevisionBiggerThanTheReadCapIsCutWithANextOffset() {
        write(PATH, page("Plan", ("x".repeat(99) + "\n").repeat(2_000)), null);

        Map window = getMap(revision(1) + "&offset=1");

        assertThat(window.get("partial")).isEqualTo(true);
        assertThat((int) window.get("nextOffset")).isGreaterThan(1);
        assertThat(((String) window.get("content")).length()).isLessThanOrEqualTo(150_000);
    }

    @Test
    void aRevisionWhoseObjectDoesNotMatchItsHashIs503() {
        write(PATH, page("Plan", "one"), null);
        jdbc.update("UPDATE knowledge_page_revisions SET frontmatter = NULL, body = NULL, content_hash = ? WHERE version = 1 "
                + "AND page_id = (SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)",
                "0".repeat(64), projectId, PATH);

        assertThat(status(HttpMethod.GET, revision(1), admin)).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    }

    @Test
    void aRevisionThatDeletedThePageHasNoTextAndCannotBeRestored() {
        write(PATH, page("Plan", "one"), null);
        delete(PATH, 1);
        jdbc.update("UPDATE knowledge_pages SET deleted_at = NULL WHERE project_id = ? AND path = ?", projectId, PATH);

        assertThat(status(HttpMethod.GET, revision(2), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(restore(2, 2, admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** A page tombstoned before the trash existed (deleted, not trashed) keeps this way back (COND-162 leaves it as is). */
    @Test
    void aDeletedPageIsBroughtBackByRestoringAnEarlierRevisionWithTheDeletingVersionAsBase() {
        write(PATH, page("Plan", "one"), null);
        delete(PATH, 1);
        jdbc.update("UPDATE knowledge_pages SET deleted_at = NULL, deleted_by = NULL, deleted_by_label = NULL "
                + "WHERE project_id = ? AND path = ?", projectId, PATH);

        var resp = restore(1, 2, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("version")).isEqualTo(3);
        assertThat(resp.getBody().get("alreadyCurrent")).isEqualTo(false);
        assertThat(currentBody(PATH)).contains("one");
    }

    // --- helpers ---

    private String revisions() {
        return "/api/v1/projects/" + projectId + "/knowledge/revisions?path=" + PATH;
    }

    private String revision(int version) {
        return revisionOf(projectId, PATH, version);
    }

    private static String revisionOf(String project, String path, int version) {
        return "/api/v1/projects/" + project + "/knowledge/revisions/" + version + "?path=" + path;
    }

    private int revisionCount(String path) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM knowledge_page_revisions WHERE page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", Integer.class, projectId, path);
    }

    private int linkCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM knowledge_links WHERE project_id = ? AND from_page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", Integer.class,
                projectId, projectId, PATH);
    }

    private String storedName(int version) {
        return jdbc.queryForObject("SELECT name FROM knowledge_page_revisions WHERE version = ? AND page_id = "
                + "(SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ?)", String.class,
                version, projectId, PATH);
    }

    private String currentBody(String path) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/pages?paths=" + path),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        return (String) ((Map) resp.getBody().get(0)).get("content");
    }

    private List<String> searchPaths(String q) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/search?q=" + q),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        return ((List<Map>) resp.getBody()).stream().map(h -> (String) h.get("path")).toList();
    }

    private Map getMap(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private static List<Object> numbers(Map page) {
        return ((List<Map>) page.get("revisions")).stream().map(v -> v.get("version")).toList();
    }

    private HttpStatus status(HttpMethod method, String path, HttpHeaders as) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(as), Object.class)
                .getStatusCode().value());
    }

    private ResponseEntity<Map> restore(int version, int base, HttpHeaders as) {
        return restore(version, base, as, PATH);
    }

    private ResponseEntity<Map> restore(int version, int base, HttpHeaders as, String path) {
        return rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/revisions/" + version
                + "/restore?path=" + path), HttpMethod.POST, new HttpEntity<>(Map.of("baseVersion", base), as), Map.class);
    }

    private ResponseEntity<Map> name(int version, String name, HttpHeaders as) {
        return rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/revisions/" + version
                + "/name?path=" + PATH), HttpMethod.PUT, new HttpEntity<>(Map.of("name", name), as), Map.class);
    }

    private void write(String path, String content, Integer base) {
        Map<String, Object> write = new java.util.HashMap<>(Map.of("path", path, "content", content));
        if (base != null) {
            write.put("baseVersion", base);
        }
        batch(write);
    }

    private void delete(String path, int base) {
        batch(Map.of("path", path, "baseVersion", base, "delete", true));
    }

    private void batch(Map<String, Object> write) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/pages/batch-write"),
                HttpMethod.POST, new HttpEntity<>(Map.of("writes", List.of(write)), admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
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
