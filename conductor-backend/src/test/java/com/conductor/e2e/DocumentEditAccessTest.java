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
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Who may edit (AC-P0-2.11): the PUT's checks, made before any existence, hash or match logic, so a refusal never
 * reveals whether a filename exists or whether the text matches. Every refusal leaves the row byte-for-byte as it was.
 */
class DocumentEditAccessTest extends AbstractE2ETest {

    private static final String CONTENT = "alpha\nbeta\ngamma";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    HttpHeaders agent;
    String projectId;
    String workItemId;
    String documentId;
    String otherProjectItemId;
    String hash = DocumentContent.sha256Hex(CONTENT);

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@edit-access.test");
        String reviewerEmail = "reviewer-" + tag + "@edit-access.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@edit-access.test");

        projectId = (String) post("/api/v1/projects", Map.of("name", "Edit A " + tag, "description", "t"), admin)
                .get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"), admin);
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        var key = post("/api/v1/projects/" + projectId + "/api-keys", Map.of("name", "agent-" + tag), admin);
        agent = bearer((String) key.get("key"));

        workItemId = item(projectId);
        documentId = (String) rest.exchange(docUrl(projectId, workItemId, "spec.md"), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", CONTENT, "contentType", "text/markdown"), admin), Map.class)
                .getBody().get("id");

        String otherProject = (String) post("/api/v1/projects", Map.of("name", "Edit B " + tag, "description", "t"),
                outsider).get("id");
        otherProjectItemId = item(otherProject);
        rest.exchange(docUrl(otherProject, otherProjectItemId, "spec.md"), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", CONTENT, "contentType", "text/markdown"), outsider), Map.class);
    }

    /** TP-17 */
    @Test
    void aReviewerOnlyMemberGets403AndNothingChanges() {
        var before = snapshot();
        assertThat(patch(projectId, workItemId, "spec.md", reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(patch(projectId, workItemId, "no-such-file.md", reviewer).getStatusCode())
                .as("same status whether or not the file exists").isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(snapshot()).isEqualTo(before);
    }

    /** TP-17: the PUT answers a non-member of the project 404, and so does the edit. */
    @Test
    void aNonMemberGetsTheSameAnswerAsThePutAndNothingChanges() {
        var before = snapshot();
        var put = rest.exchange(docUrl(projectId, workItemId, "spec.md"), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", "x", "baseContentHash", hash), outsider), Map.class);
        var edit = patch(projectId, workItemId, "spec.md", outsider);
        assertThat(edit.getStatusCode()).isEqualTo(put.getStatusCode()).isIn(HttpStatus.NOT_FOUND, HttpStatus.FORBIDDEN);
        assertThat(snapshot()).isEqualTo(before);
    }

    /** TP-17 */
    @Test
    void aWorkItemOfAnotherProjectIs404AndNothingChanges() {
        var before = snapshot();
        var otherBefore = jdbc.queryForList("SELECT * FROM documents WHERE work_item_id = ?", otherProjectItemId);
        assertThat(patch(projectId, otherProjectItemId, "spec.md", admin).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(snapshot()).isEqualTo(before);
        assertThat(jdbc.queryForList("SELECT * FROM documents WHERE work_item_id = ?", otherProjectItemId))
                .isEqualTo(otherBefore);
    }

    /** TP-17 */
    @Test
    void anUnauthenticatedCallerIs401AndNothingChanges() {
        var before = snapshot();
        HttpHeaders none = new HttpHeaders();
        none.setContentType(MediaType.APPLICATION_JSON);
        assertThat(patch(projectId, workItemId, "spec.md", none).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(snapshot()).isEqualTo(before);
    }

    /** No oracle: a refused caller gets 403 whatever the hash, the text or the request limits. */
    @Test
    void aRefusedCallerGets403WhateverTheHashTheTextOrTheLimits() {
        var before = snapshot();
        List<Map<String, Object>> tooMany = new java.util.ArrayList<>();
        for (int i = 0; i < 51; i++) {
            tooMany.add(Map.of("oldText", "a", "newText", "b"));
        }
        List<Map<String, Object>> oversize = List.of(Map.of("oldText", "alpha", "newText", "x".repeat(1_100_000)));
        List<Map<String, Object>> empty = List.of(Map.of("oldText", "", "newText", "b"));
        for (var edits : List.of(
                List.of(Map.of("oldText", "does not occur", "newText", "x")), tooMany, oversize, empty)) {
            for (String sentHash : List.of("0".repeat(64), hash)) {
                var r = rest.exchange(docUrl(projectId, workItemId, "spec.md"), HttpMethod.PATCH,
                        new HttpEntity<>(Map.of("baseContentHash", sentHash, "edits", edits), reviewer), Map.class);
                assertThat(r.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
            }
        }
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void anApiKeyEditsLikeItWritesAndAnEditorEditsToo() {
        assertThat(patch(projectId, workItemId, "spec.md", agent).getStatusCode()).isEqualTo(HttpStatus.OK);
        String after = jdbc.queryForObject("SELECT content FROM documents WHERE id = ?", String.class, documentId);
        assertThat(after).isEqualTo("ALPHA\nbeta\ngamma");
        String h2 = DocumentContent.sha256Hex(after);
        var second = rest.exchange(docUrl(projectId, workItemId, "spec.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", h2, "edits", List.of(Map.of("oldText", "beta", "newText", "BETA"))), admin),
                Map.class);
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    // ---------------------------------------------------------------------------------------------------

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> patch(String project, String item, String filename,
                                                                HttpHeaders as) {
        return rest.exchange(docUrl(project, item, filename), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", hash, "edits", List.of(Map.of("oldText", "alpha", "newText", "ALPHA"))), as),
                Map.class);
    }

    private String docUrl(String project, String item, String filename) {
        return url("/api/v2/projects/" + project + "/work-items/" + item + "/documents/" + filename);
    }

    private List<Map<String, Object>> snapshot() {
        return jdbc.queryForList("SELECT * FROM documents WHERE id = ?", documentId);
    }

    private String item(String project) {
        HttpHeaders as = project.equals(projectId) ? admin : outsider;
        return (String) post("/api/v2/projects/" + project + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING"), as).get("id");
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body, HttpHeaders as) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, as), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        assertThat(login.getStatusCode()).isEqualTo(HttpStatus.OK);
        return bearer((String) login.getBody().get("accessToken"));
    }

    private static HttpHeaders bearer(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
