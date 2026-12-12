package com.conductor.trash;

import com.conductor.search.SearchIndexWriter;
import com.conductor.service.StorageService;
import com.conductor.support.AbstractE2ETest;
import com.conductor.support.InMemoryStorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-164 / AC-P1-1.1: an Admin's "Delete permanently" purges one trashed item now, exactly as the daily purge does
 * (content folder, row, versions, index entry); a Creator or Reviewer gets 403, a non-member 404, a live item 404, and
 * a machine credential 403 (a person must do this).
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class TrashPermanentDeleteTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;
    @Autowired TrashPurger purger;

    InMemoryStorageService bucket = new InMemoryStorageService();
    Object realStorage;
    HttpHeaders admin;
    HttpHeaders creator;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    HttpHeaders projectKey;
    String tag;
    String projectId;
    String userId;
    String workItemId;

    @BeforeEach
    void setUp() {
        realStorage = ReflectionTestUtils.getField(purger, "storageService");
        ReflectionTestUtils.setField(purger, "storageService", bucket);
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@perm.test");
        creator = login("creator-" + tag + "@perm.test");
        reviewer = login("reviewer-" + tag + "@perm.test");
        outsider = login("outsider-" + tag + "@perm.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Perm " + tag, "description", "t")).get("id");
        join(creator, "creator-" + tag + "@perm.test", "CREATOR");
        join(reviewer, "reviewer-" + tag + "@perm.test", "REVIEWER");
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "bot-" + tag)).get("key"));
        userId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, "admin-" + tag + "@perm.test");
        workItemId = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO work_items (id, project_id, item_type, title, created_by, sequence_number, workflow, "
                + "workflow_version, current_status) VALUES (?, ?, 'PRD', 'Spec', ?, 1, 'ENGINEERING', 1, 'DRAFT')",
                workItemId, projectId, userId);
    }

    @AfterEach
    void restoreStorage() {
        ReflectionTestUtils.setField(purger, "storageService", realStorage);
    }

    /** TP-84: an Admin purges a trashed item of each kind at once, and 204 comes back. */
    @Test
    void anAdminPurgesATrashedItemOfEveryKindNow() {
        String doc = projectDoc("doc-" + tag, OffsetDateTime.now().minusHours(1));
        String wi = workItemDocument("wid-" + tag, OffsetDateTime.now().minusHours(1));
        String page = wikiPage("page-" + tag, OffsetDateTime.now().minusHours(1), "perm-" + tag + ".md");
        String sibling = projectDoc("doc-" + tag + "-sibling", OffsetDateTime.now().minusHours(1));

        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), admin)).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(status(HttpMethod.DELETE, path("work_item_document", wi), admin)).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(status(HttpMethod.DELETE, path("wiki_page", page), admin)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", doc)).isZero();
        assertThat(count("SELECT count(*) FROM doc_versions WHERE doc_id = ?", doc)).isZero();
        assertThat(count("SELECT count(*) FROM documents WHERE id = ?", wi)).isZero();
        assertThat(count("SELECT count(*) FROM document_versions WHERE document_id = ?", wi)).isZero();
        assertThat(count("SELECT count(*) FROM knowledge_pages WHERE id = ?", page)).isZero();
        assertThat(count("SELECT count(*) FROM knowledge_page_revisions WHERE page_id = ?", page)).isZero();
        assertThat(count("SELECT count(*) FROM document_search_index WHERE document_id IN (?, ?, ?)", doc, wi, page))
                .isZero();
        assertThat(bucket.objects.keySet()).filteredOn(k -> !k.contains("/images/"))
                .noneMatch(k -> k.contains("/" + doc + "/") || k.contains("/" + wi + "/") || k.contains("/" + page + "/"));
        // Only the chosen item goes: the other trashed doc keeps its row and files.
        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", sibling)).isEqualTo(1);
        assertThat(bucket.objects).containsKey(projectId + "/docs/" + sibling + "/hash");
    }

    /** TP-144: an Admin's permanent delete keeps the doc's images, which another doc may point at. */
    @Test
    void permanentlyDeletingAProjectDocKeepsItsImages() {
        String doc = projectDoc("doc-" + tag, OffsetDateTime.now().minusHours(1));

        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), admin)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", doc)).isZero();
        assertThat(count("SELECT count(*) FROM doc_versions WHERE doc_id = ?", doc)).isZero();
        assertThat(bucket.objects).doesNotContainKey(projectId + "/docs/" + doc + "/hash");
        assertThat(bucket.objects).containsKey("projects/" + projectId + "/docs/" + doc + "/images/pic.png");
    }

    /** TP-84: a Creator or Reviewer is a member who may not do it (403); a non-member sees nothing (404). */
    @Test
    void aNonAdminGets403AndANonMemberGets404AndNothingIsPurged() {
        String doc = projectDoc("doc-" + tag, OffsetDateTime.now().minusHours(1));

        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), creator)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), reviewer)).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), outsider)).isEqualTo(HttpStatus.NOT_FOUND);

        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", doc)).isEqualTo(1);
        assertThat(bucket.objects).containsKey(projectId + "/docs/" + doc + "/hash");
    }

    /** Only a person: a project API key (a machine credential) is refused even though it is the Workspace's own. */
    @Test
    void aMachineCredentialGets403AndNothingIsPurged() {
        String doc = projectDoc("doc-" + tag, OffsetDateTime.now().minusHours(1));

        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), projectKey)).isEqualTo(HttpStatus.FORBIDDEN);

        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", doc)).isEqualTo(1);
    }

    /** A live item, an old wiki tombstone, an unknown id or kind, and another Workspace's item are all 404 and stay. */
    @Test
    void onlyATrashedItemOfThisWorkspaceCanBePurged() {
        String live = projectDoc("live-" + tag, null);
        String tombstone = wikiPage("tomb-" + tag, null, "tomb-" + tag + ".md");
        String doc = projectDoc("doc-" + tag, OffsetDateTime.now().minusHours(1));
        String otherProject = (String) post("/api/v1/projects", Map.of("name", "Other " + tag, "description", "t")).get("id");

        assertThat(status(HttpMethod.DELETE, path("project_doc", live), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.DELETE, path("wiki_page", tombstone), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.DELETE, path("project_doc", "no-such-id"), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.DELETE, path("mystery", doc), admin)).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(status(HttpMethod.DELETE, "/api/v1/projects/" + otherProject + "/trash/project_doc/" + doc, admin))
                .isEqualTo(HttpStatus.NOT_FOUND);

        assertThat(count("SELECT count(*) FROM project_docs WHERE id IN (?, ?)", live, doc)).isEqualTo(2);
        assertThat(count("SELECT count(*) FROM knowledge_pages WHERE id = ?", tombstone)).isEqualTo(1);
        assertThat(bucket.objects).containsKey(projectId + "/docs/" + live + "/hash");
    }

    /** A storage failure is 503, the row stays, and the same call works once storage is back. */
    @Test
    void aStorageFailureIs503KeepsTheRowAndARetryWorks() {
        String doc = projectDoc("doc-" + tag, OffsetDateTime.now().minusHours(1));
        InMemoryStorageService failing = new InMemoryStorageService() {
            @Override public void deleteByPrefix(String prefix) {
                throw new IllegalStateException("storage down");
            }
        };
        ReflectionTestUtils.setField(purger, "storageService", failing);

        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), admin)).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", doc)).isEqualTo(1);

        ReflectionTestUtils.setField(purger, "storageService", bucket);
        assertThat(status(HttpMethod.DELETE, path("project_doc", doc), admin)).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(count("SELECT count(*) FROM project_docs WHERE id = ?", doc)).isZero();
    }

    private String path(String kind, String id) {
        return "/api/v1/projects/" + projectId + "/trash/" + kind + "/" + id;
    }

    private String projectDoc(String id, OffsetDateTime deletedAt) {
        jdbc.update("INSERT INTO project_docs (id, project_id, title, content, created_by, updated_by, deleted_at) "
                + "VALUES (?, ?, ?, 'text', ?, ?, ?)", id, projectId, "T " + id, userId, userId, deletedAt);
        jdbc.update("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES (?, 1, 'v1', ?)",
                id, userId);
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text) "
                + "VALUES (?, ?, ?, 't', 'x')", SearchIndexWriter.KIND_PROJECT_DOC, id, projectId);
        bucket.objects.put(projectId + "/docs/" + id + "/hash", new byte[]{1});
        bucket.objects.put("projects/" + projectId + "/docs/" + id + "/images/pic.png", new byte[]{2});
        return id;
    }

    private String workItemDocument(String id, OffsetDateTime deletedAt) {
        jdbc.update("INSERT INTO documents (id, work_item_id, filename, content_type, content, created_at, updated_at, "
                + "deleted_at) VALUES (?, ?, ?, 'text/markdown', 'text', now(), now(), ?)",
                id, workItemId, id + ".md", deletedAt);
        jdbc.update("INSERT INTO document_versions (id, document_id, version_number, author_id, source) "
                + "VALUES (?, ?, 1, ?, 'web')", "dv-" + id, id, userId);
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text) "
                + "VALUES (?, ?, ?, 't', 'x')", SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, id, projectId);
        bucket.objects.put(projectId + "/issues/" + workItemId + "/" + id + "/hash", new byte[]{1});
        return id;
    }

    private String wikiPage(String id, OffsetDateTime deletedAt, String path) {
        jdbc.update("INSERT INTO knowledge_pages (id, project_id, path, page_type, title, frontmatter, body, "
                + "content_hash, deleted, deleted_at) VALUES (?, ?, ?, 'note', 'T', '{}'::jsonb, 'b', 'h', ?, ?)",
                id, projectId, path, true, deletedAt);
        jdbc.update("INSERT INTO knowledge_page_revisions (id, page_id, version, change_kind) VALUES (?, ?, 1, 'CREATE')",
                "rev-" + id, id);
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text) "
                + "VALUES (?, ?, ?, 't', 'x')", SearchIndexWriter.KIND_WIKI_PAGE, id, projectId);
        bucket.objects.put(projectId + "/knowledge/" + id + "/hash", new byte[]{1});
        return id;
    }

    private int count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Integer.class, args);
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

    private void join(HttpHeaders who, String email, String role) {
        var invite = post("/api/v1/projects/" + projectId + "/invites", Map.of("email", email, "role", role));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), who), Map.class);
    }

    private static HttpHeaders json(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
