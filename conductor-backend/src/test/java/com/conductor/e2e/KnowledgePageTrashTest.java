package com.conductor.e2e;

import com.conductor.knowledge.page.KnowledgeSearchService;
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
 * COND-162: deleting or dismissing a wiki page moves it to the Workspace trash (TP-78, TP-79, TP-93, TP-130). Over
 * HTTP against real Postgres: a trashed page is invisible on every read path, a write to its path makes a new page,
 * restore puts it back (with a suffixed path when the path is taken) and only an Editor may delete or restore.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class KnowledgePageTrashTest extends AbstractE2ETest {

    private static final String PATH = "notes/plan.md";

    @Autowired JdbcTemplate jdbc;
    @Autowired KnowledgeSearchService searchService;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    HttpHeaders projectKey;
    String tag;
    String projectId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@kptrash.test");
        String reviewerEmail = "reviewer-" + tag + "@kptrash.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@kptrash.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "KPTrash " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "librarian-" + tag)).get("key"));
    }

    private static String page(String title, String body) {
        return "---\ntype: note\ntitle: " + title + "\n---\n\n" + body + "\n";
    }

    /** TP-78 / AC-P0-8.1: a delete hides the page on every read path and the trash says who, when and where. */
    @Test
    void deletingAPageTrashesItAndEveryReadPathHidesItWhileTheTrashListsWhoAndWhen() {
        write(PATH, page("Plan", "quokka plan"), null, admin);
        write("notes/other.md", page("Other", "unrelated"), null, admin);
        write("notes/linker.md", page("Linker", "see [plan](plan.md)"), null, admin);
        String id = pageId(PATH);

        assertThat(batch(Map.of("path", PATH, "baseVersion", 1, "delete", true), admin).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        assertThat(pagesAt(PATH)).isEmpty();
        assertThat(pagesAt("notes/other.md")).hasSize(1);
        assertThat(pagesAt("index.md").get(0).get("content").toString()).doesNotContain("plan.md")
                .contains("other.md");
        assertThat(searchPaths("quokka")).isEmpty();
        assertThat(status(HttpMethod.GET, revisionsUrl(PATH), admin)).isEqualTo(HttpStatus.OK);
        assertThat((List) rest.exchange(url(revisionsUrl(PATH)), HttpMethod.GET, new HttpEntity<>(admin), List.class)
                .getBody()).isEmpty();
        assertThat(status(HttpMethod.GET, revisionUrl(PATH, 1), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(jdbc.queryForObject("SELECT resolved_page_id FROM knowledge_links WHERE to_path = ? AND project_id = ?",
                String.class, PATH, projectId)).isNull();

        List<Map> items = (List<Map>) getMap(trash()).get("items");
        assertThat(items).hasSize(1);
        Map item = items.get(0);
        assertThat(item.get("kind")).isEqualTo("wiki_page");
        assertThat(item.get("id")).isEqualTo(id);
        assertThat(item.get("name")).isEqualTo("Plan");
        assertThat(item.get("location")).isEqualTo(PATH);
        assertThat(item.get("daysLeft")).isEqualTo(30);
        assertThat(item.get("deletedAt")).isNotNull();
        assertThat(((Map) item.get("deletedBy")).get("id")).isEqualTo(
                jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, "admin-" + tag + "@kptrash.test"));
    }

    /** TP-130 / AC-P0-8.1: absent from the memory consolidation search and from link resolution. */
    @Test
    void aTrashedPageIsAbsentFromMemorySearchAndLinkResolutionAndComesBackAfterRestore() {
        write(PATH, page("Plan", "wombat habitat"), null, admin);
        write("notes/linker.md", page("Linker", "see [plan](plan.md)"), null, admin);
        assertThat(searchService.search(projectId, "wombat", null, null, 10)).hasSize(1);
        String id = pageId(PATH);
        delete(PATH, 1, admin);

        assertThat(searchService.search(projectId, "wombat", null, null, 10)).isEmpty();
        assertThat(searchPaths("wombat")).isEmpty();
        write("notes/second-linker.md", page("Second", "also [plan](plan.md)"), null, admin);
        assertThat(jdbc.queryForList("SELECT resolved_page_id FROM knowledge_links WHERE to_path = ? AND project_id = ?",
                String.class, PATH, projectId)).hasSize(2).containsOnlyNulls();

        restore(id, admin);

        assertThat(searchService.search(projectId, "wombat", null, null, 10)).hasSize(1);
        assertThat(searchPaths("wombat")).containsExactly(PATH);
        assertThat(jdbc.queryForList("SELECT resolved_page_id FROM knowledge_links WHERE to_path = ? AND project_id = ?",
                String.class, PATH, projectId)).hasSize(2).containsOnly(id);
    }

    /** TP-78: a librarian write to a trashed path makes a NEW page; the trashed one stays in the trash. */
    @Test
    void aWriteToATrashedPathCreatesANewPageAndTheTrashedOneStaysInTheTrash() {
        write(PATH, page("Plan", "old"), null, admin);
        String old = pageId(PATH);
        delete(PATH, 1, admin);

        var written = batch(Map.of("path", PATH, "content", page("Plan", "new")), projectKey);

        assertThat(written.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(((Map) ((List) written.getBody().get("results")).get(0)).get("version")).isEqualTo(1);
        assertThat(pageId(PATH)).isNotEqualTo(old);
        assertThat(((List<Map>) getMap(trash()).get("items"))).extracting(i -> i.get("id")).containsExactly(old);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM knowledge_pages WHERE project_id = ? AND path = ?",
                Integer.class, projectId, PATH)).isEqualTo(2);
    }

    /** TP-78 / AC-P0-8.2: back with every revision at its original path, and no revision is added. */
    @Test
    void restoreReturnsThePageAtItsPathWithEveryRevisionAndAddsNone() {
        write(PATH, page("Plan", "one"), null, admin);
        write(PATH, page("Plan", "two"), 1, admin);
        String id = pageId(PATH);
        delete(PATH, 2, admin);
        int revisions = revisionCount(id);

        var restored = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);

        assertThat(restored.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(restored.getBody().get("kind")).isEqualTo("wiki_page");
        assertThat(restored.getBody().get("name")).isEqualTo("Plan");
        assertThat(restored.getBody().get("location")).isEqualTo(PATH);
        assertThat(pageId(PATH)).isEqualTo(id);
        assertThat((String) pagesAt(PATH).get(0).get("content")).contains("two");
        assertThat(revisionCount(id)).isEqualTo(revisions);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM knowledge_page_revisions WHERE page_id = ? "
                + "AND change_kind <> 'DELETE'", Integer.class, id)).isEqualTo(2);
        assertThat((List<Map>) getMap(trash()).get("items")).isEmpty();
        assertThat(searchPaths("two")).containsExactly(PATH);
    }

    /** TP-78 / AC-P0-8.2 / AC-P0-1.6: a taken path comes back suffixed; the next save continues the numbering. */
    @Test
    void aTakenPathComesBackWithARestoredSuffixAndTheNextSaveContinuesTheNumbering() {
        write(PATH, page("Plan", "one"), null, admin);
        String first = pageId(PATH);
        delete(PATH, 1, admin);
        write(PATH, page("Plan", "two"), null, admin);
        String second = pageId(PATH);
        delete(PATH, 1, admin);
        write(PATH, page("Plan", "three"), null, admin);

        assertThat(restoreLocation(first)).isEqualTo("notes/plan-restored.md");
        assertThat(restoreLocation(second)).isEqualTo("notes/plan-restored-2.md");

        int versionAtRestore = jdbc.queryForObject("SELECT version FROM knowledge_pages WHERE id = ?", Integer.class, first);
        write("notes/plan-restored.md", page("Plan", "four"), versionAtRestore, admin);
        assertThat(jdbc.queryForObject("SELECT version FROM knowledge_pages WHERE id = ?", Integer.class, first))
                .isEqualTo(versionAtRestore + 1);
        assertThat(jdbc.queryForList("SELECT version FROM knowledge_page_revisions WHERE page_id = ? ORDER BY version",
                Integer.class, first)).doesNotHaveDuplicates();
    }

    /** TP-78: dismiss trashes the page and still writes the do-not-file rule; a later write makes a new page. */
    @Test
    void dismissTrashesThePageStillWritesTheCurationRuleAndAWriteToItsPathMakesANewPage() {
        write(PATH, page("Plan", "noise"), null, admin);
        String id = pageId(PATH);

        var dismissed = rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/pages/dismiss"),
                HttpMethod.POST, new HttpEntity<>(Map.of("path", PATH, "baseVersion", 1, "reason", "Not worth keeping."),
                        admin), Map.class);

        assertThat(dismissed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(pagesAt(PATH)).isEmpty();
        assertThat((String) pagesAt("_curation.md").get(0).get("content")).contains("`" + PATH + "`")
                .contains("Not worth keeping.");
        assertThat(((List<Map>) getMap(trash()).get("items"))).extracting(i -> i.get("id")).containsExactly(id);

        write(PATH, page("Plan", "fresh"), null, projectKey);
        assertThat(pageId(PATH)).isNotEqualTo(id);
    }

    /** TP-93 / AC-P0-9.4: a trashed page is not searchable (also by the wiki search of the docs search). */
    @Test
    void aTrashedPageIsNotFoundByAnySearch() {
        write(PATH, page("Plan", "zebrafish"), null, admin);
        assertThat(docSearch("zebrafish")).hasSize(1);

        delete(PATH, 1, admin);

        assertThat(docSearch("zebrafish")).isEmpty();
        assertThat(searchPaths("zebrafish")).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE kind = 'wiki_page' "
                + "AND document_id = ?", Integer.class, trashedId(PATH))).isZero();
    }

    /** TP-79 / AC-P0-8.4: a Reviewer-only member gets 403 deleting, dismissing or restoring; nothing changes. */
    @Test
    void aReviewerOnlyMemberGets403OnDeleteDismissAndRestoreAndNothingChanges() {
        write(PATH, page("Plan", "one"), null, admin);
        write("notes/gone.md", page("Gone", "x"), null, admin);
        String gone = pageId("notes/gone.md");
        delete("notes/gone.md", 1, admin);

        assertThat(batch(Map.of("path", PATH, "baseVersion", 1, "delete", true), reviewer).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/pages/dismiss"), HttpMethod.POST,
                new HttpEntity<>(Map.of("path", PATH, "baseVersion", 1, "reason", "no"), reviewer), Map.class)
                .getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(status(HttpMethod.POST, restore(gone), reviewer)).isEqualTo(HttpStatus.FORBIDDEN);

        assertThat(pagesAt(PATH)).hasSize(1);
        assertThat((List<Map>) getMap(trash()).get("items")).hasSize(1);
        assertThat(status(HttpMethod.GET, trash(), reviewer)).isEqualTo(HttpStatus.OK);
        assertThat(status(HttpMethod.GET, trash(), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, restore(gone), outsider)).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** Pages tombstoned before the trash existed stay as they are: not in the trash, revivable by a write. */
    @Test
    void anOldTombstoneIsNotInTheTrashAndStillComesBackWhenWritten() {
        write(PATH, page("Plan", "one"), null, admin);
        String id = pageId(PATH);
        jdbc.update("UPDATE knowledge_pages SET deleted = true, version = 2 WHERE id = ?", id);

        assertThat((List<Map>) getMap(trash()).get("items")).isEmpty();
        assertThat(pagesAt(PATH)).isEmpty();
        assertThat(status(HttpMethod.POST, restore(id), admin)).isEqualTo(HttpStatus.NOT_FOUND);

        write(PATH, page("Plan", "again"), null, projectKey);

        assertThat(pageId(PATH)).isEqualTo(id);
        assertThat(jdbc.queryForObject("SELECT version FROM knowledge_pages WHERE id = ?", Integer.class, id)).isEqualTo(3);
    }

    @Test
    void restoringSomethingNotInTheTrashIs404AndAnotherWorkspacesPageCannotBeRestoredThroughThisOne() {
        write(PATH, page("Plan", "one"), null, admin);
        String live = pageId(PATH);
        delete(PATH, 1, admin);
        String other = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t")).get("id");

        assertThat(status(HttpMethod.POST, restore(live) + "x", admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.POST, "/api/v1/projects/" + other + "/trash/wiki_page/" + live + "/restore", admin))
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    // --- helpers ---

    private String trash() {
        return "/api/v1/projects/" + projectId + "/trash";
    }

    private String restore(String id) {
        return trash() + "/wiki_page/" + id + "/restore";
    }

    private void restore(String id, HttpHeaders as) {
        var resp = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(as), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
    }

    private String restoreLocation(String id) {
        var resp = rest.exchange(url(restore(id)), HttpMethod.POST, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return (String) resp.getBody().get("location");
    }

    private String revisionsUrl(String path) {
        return "/api/v1/projects/" + projectId + "/knowledge/revisions?path=" + path;
    }

    private String revisionUrl(String path, int version) {
        return "/api/v1/projects/" + projectId + "/knowledge/revisions/" + version + "?path=" + path;
    }

    private String pageId(String path) {
        return jdbc.queryForObject("SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ? AND deleted = false",
                String.class, projectId, path);
    }

    private String trashedId(String path) {
        return jdbc.queryForObject("SELECT id FROM knowledge_pages WHERE project_id = ? AND path = ? "
                + "AND deleted_at IS NOT NULL", String.class, projectId, path);
    }

    private int revisionCount(String pageId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM knowledge_page_revisions WHERE page_id = ?", Integer.class, pageId);
    }

    private List<Map> pagesAt(String path) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/pages?paths=" + path),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private List<String> searchPaths(String q) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/search?q=" + q),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        return ((List<Map>) resp.getBody()).stream().map(h -> (String) h.get("path")).toList();
    }

    private List<Map> docSearch(String q) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/search?q=" + q + "&kind=all"),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private Map getMap(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private HttpStatus status(HttpMethod method, String path, HttpHeaders as) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(as), Object.class)
                .getStatusCode().value());
    }

    private void write(String path, String content, Integer base, HttpHeaders as) {
        Map<String, Object> write = new HashMap<>(Map.of("path", path, "content", content));
        if (base != null) {
            write.put("baseVersion", base);
        }
        var resp = batch(write, as);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
    }

    private void delete(String path, int base, HttpHeaders as) {
        var resp = batch(Map.of("path", path, "baseVersion", base, "delete", true), as);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
    }

    private ResponseEntity<Map> batch(Map<String, Object> write, HttpHeaders as) {
        return rest.exchange(url("/api/v1/projects/" + projectId + "/knowledge/pages/batch-write"),
                HttpMethod.POST, new HttpEntity<>(Map.of("writes", List.of(write)), as), Map.class);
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
