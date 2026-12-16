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

import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-180 (TP-63): the web editor saves with the hash it opened. A document trashed or missing underneath it is a
 * 409 that names no {@code currentContentHash} (the editor reads that as "deleted"), and nothing is created.
 */
class WorkItemDocumentConflictTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders web;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "conflict-" + tag + "@wiconflict.test", "password", "conductor"), Map.class);
        web = new HttpHeaders();
        web.setBearerAuth((String) login.getBody().get("accessToken"));
        web.setContentType(MediaType.APPLICATION_JSON);
        web.set("X-Conductor-Client", "web");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Conflict " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    @Test
    void aWebSaveOverATrashedDocumentIs409WithoutACurrentHashAndCreatesNothing() {
        var created = put("notes.md", Map.of("content", "first", "contentType", "text/markdown"));
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        jdbc.update("UPDATE documents SET deleted_at = now() WHERE work_item_id = ? AND filename = 'notes.md'",
                workItemId);

        var refused = put("notes.md", Map.of("content", "mine", "contentType", "text/markdown",
                "baseContentHash", DocumentContent.sha256Hex("first")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).doesNotContainKey("currentContentHash");
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'notes.md' AND deleted_at IS NULL",
                Integer.class, workItemId)).isZero();
    }

    @Test
    void aWebSaveOverAMissingDocumentIs409WithoutACurrentHashAndCreatesNothing() {
        var refused = put("never-existed.md", Map.of("content", "mine", "contentType", "text/markdown",
                "baseContentHash", DocumentContent.sha256Hex("anything")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).doesNotContainKey("currentContentHash");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'never-existed.md'",
                Integer.class, workItemId)).isZero();
    }

    @Test
    void aStaleBaseOnALiveDocumentIs409NamingTheCurrentHash() {
        put("notes.md", Map.of("content", "first", "contentType", "text/markdown"));
        var refused = put("notes.md", Map.of("content", "mine", "contentType", "text/markdown",
                "baseContentHash", DocumentContent.sha256Hex("not the stored text")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody()).containsEntry("currentContentHash", DocumentContent.sha256Hex("first"));
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> put(String filename, Map<String, Object> body) {
        return rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/"
                + filename), HttpMethod.PUT, new HttpEntity<>(body, web), Map.class);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, web), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
