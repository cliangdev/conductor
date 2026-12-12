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

/** COND-159 / AC-P0-9.3: Work Item documents are in search, found by kind, inside their Workspace only. */
@SuppressWarnings({"rawtypes", "unchecked"})
class SearchIndexWorkItemDocumentTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders memberA;
    HttpHeaders memberB;
    String projectA;
    String projectB;
    String workItemA;
    String hash;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        memberA = login("a-" + tag + "@docsearch.test");
        memberB = login("b-" + tag + "@docsearch.test");
        projectA = (String) post("/api/v1/projects", Map.of("name", "A " + tag, "description", "t"), memberA).get("id");
        projectB = (String) post("/api/v1/projects", Map.of("name", "B " + tag, "description", "t"), memberB).get("id");
        workItemA = (String) post("/api/v2/projects/" + projectA + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING"), memberA).get("id");
    }

    /** TP-66 */
    @Test
    void aPrdWithIdempotencyIsFoundUnderItsWorkItemAndAWorkspaceBMemberGetsNothing() {
        put("prd.md", "# Payments\nEvery retry carries an idempotency key.\n");

        List<Map> hits = search(projectA, "idempotency", "work_item_document", memberA);

        assertThat(hits).hasSize(1);
        Map hit = hits.get(0);
        assertThat(hit.get("kind")).isEqualTo("work_item_document");
        assertThat(hit.get("filename")).isEqualTo("prd.md");
        assertThat(hit.get("workItemId")).isEqualTo(workItemA);
        String displayId = (String) hit.get("displayId");
        assertThat(displayId).matches("[A-Z0-9]+-\\d+");
        assertThat(hit.get("location")).isEqualTo(displayId + " / prd.md");
        assertThat((String) hit.get("link")).startsWith("/app/projects/" + projectA + "/")
                .endsWith("/" + displayId + "?doc=prd.md");
        assertThat((String) hit.get("snippet")).containsIgnoringCase("idempotency");

        assertThat(search(projectB, "idempotency", "work_item_document", memberB)).isEmpty();
        assertThat(search(projectB, "idempotency", "all", memberB)).isEmpty();
        var crossing = rest.exchange(url("/api/v1/projects/" + projectA + "/docs/search?q=idempotency&kind=all"),
                HttpMethod.GET, new HttpEntity<>(memberB), String.class);
        assertThat(crossing.getStatusCode().is4xxClientError()).isTrue();
    }

    @Test
    void everySavePathKeepsTheIndexCurrentAndDeletingTheDocumentRemovesItsRow() {
        put("spec.md", "alpha zebrafish\n");
        assertThat(search(projectA, "zebrafish", "work_item_document", memberA)).hasSize(1);

        String afterCreate = hash;
        put("spec.md", "alpha narwhal\n");
        assertThat(search(projectA, "zebrafish", "work_item_document", memberA)).isEmpty();
        assertThat(search(projectA, "narwhal", "work_item_document", memberA)).hasSize(1);

        var edited = rest.exchange(docUrl("spec.md"), HttpMethod.PATCH, new HttpEntity<>(Map.of(
                "baseContentHash", hash, "edits", List.of(Map.of("oldText", "narwhal", "newText", "axolotl"))), memberA),
                Map.class);
        assertThat(edited.getStatusCode().is2xxSuccessful()).as(String.valueOf(edited.getBody())).isTrue();
        hash = (String) edited.getBody().get("contentHash");
        assertThat(search(projectA, "axolotl", "work_item_document", memberA)).hasSize(1);
        assertThat(search(projectA, "narwhal", "work_item_document", memberA)).isEmpty();

        var restored = rest.exchange(docUrl("spec.md") + "/versions/1/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", hash), memberA), Map.class);
        assertThat(restored.getStatusCode().is2xxSuccessful()).as(String.valueOf(restored.getBody())).isTrue();
        assertThat(search(projectA, "zebrafish", "work_item_document", memberA)).hasSize(1);
        assertThat(search(projectA, "axolotl", "work_item_document", memberA)).isEmpty();
        assertThat(afterCreate).isNotNull();

        var deleted = rest.exchange(docUrl("spec.md"), HttpMethod.DELETE, new HttpEntity<>(memberA), Void.class);
        assertThat(deleted.getStatusCode().is2xxSuccessful()).isTrue();
        assertThat(search(projectA, "zebrafish", "work_item_document", memberA)).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE kind = 'work_item_document' "
                + "AND project_id = ?", Integer.class, projectA)).isZero();
    }

    @Test
    void kindAllReturnsEveryKindWithItsLocationAndNoKindKeepsTheOldProjectDocsOnlyAnswer() {
        put("prd.md", "Quokka retries in the work item document.\n");
        Map folder = post("/api/v1/projects/" + projectA + "/docs/folders", Map.of("name", "Plans"), memberA);
        post("/api/v1/projects/" + projectA + "/docs",
                Map.of("title", "Roadmap", "content", "Quokka roadmap", "folderId", folder.get("id")), memberA);
        post("/api/v1/projects/" + projectA + "/knowledge/pages/batch-write", Map.of("writes", List.of(Map.of(
                "path", "notes/quokka.md", "content", "---\ntype: note\ntitle: Quokka note\n---\n\nQuokka wiki text"))),
                memberA);

        List<Map> all = search(projectA, "quokka", "all", memberA);

        assertThat(all).extracting(h -> h.get("kind")).containsExactlyInAnyOrder("work_item_document", "project_doc",
                "wiki_page");
        assertThat(all).filteredOn(h -> "project_doc".equals(h.get("kind")))
                .singleElement().satisfies(h -> assertThat(h.get("location")).isEqualTo("Plans/Roadmap"));
        assertThat(all).filteredOn(h -> "wiki_page".equals(h.get("kind")))
                .singleElement().satisfies(h -> {
                    assertThat(h.get("location")).isEqualTo("notes/quokka.md");
                    assertThat((String) h.get("link")).contains("/knowledge/page?path=notes%2Fquokka.md");
                });
        assertThat(all).extracting(h -> (String) h.get("snippet")).allSatisfy(snippet -> assertThat(snippet)
                .containsIgnoringCase("quokka").doesNotContain("<b>").doesNotContain("</b>"));
        assertThat(search(projectA, "quokka", "project_doc", memberA)).hasSize(1);

        var legacy = rest.exchange(url("/api/v1/projects/" + projectA + "/docs/search?q=quokka"), HttpMethod.GET,
                new HttpEntity<>(memberA), List.class);
        assertThat(legacy.getBody()).hasSize(1);
        assertThat(((Map) legacy.getBody().get(0)).get("title")).isEqualTo("Roadmap");
        assertThat(((Map) legacy.getBody().get(0)).get("kind")).isNull();

        var bad = rest.exchange(url("/api/v1/projects/" + projectA + "/docs/search?q=quokka&kind=nope"),
                HttpMethod.GET, new HttpEntity<>(memberA), String.class);
        assertThat(bad.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    }

    private List<Map> search(String projectId, String q, String kind, HttpHeaders as) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/search?q=" + q + "&kind=" + kind),
                HttpMethod.GET, new HttpEntity<>(as), List.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private void put(String filename, String content) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (hash != null && filename.equals("spec.md")) {
            body.put("baseContentHash", hash);
        }
        var resp = rest.exchange(docUrl(filename), HttpMethod.PUT, new HttpEntity<>(body, memberA), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        hash = (String) resp.getBody().get("contentHash");
    }

    private String docUrl(String tail) {
        return url("/api/v2/projects/" + projectA + "/work-items/" + workItemA + "/documents/" + tail);
    }

    private Map<String, Object> post(String path, Map<String, Object> body, HttpHeaders as) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, as), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(path + " " + resp.getBody()).isTrue();
        return resp.getBody();
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth((String) login.getBody().get("accessToken"));
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
