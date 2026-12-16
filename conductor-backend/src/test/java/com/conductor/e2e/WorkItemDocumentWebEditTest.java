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

/** COND-177: the web editor's save of a Work Item document records a web version by the signed-in user (TP-2). */
class WorkItemDocumentWebEditTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String email;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        email = "editor-" + tag + "@webedit.test";
        admin = login(email);
        projectId = (String) post("/api/v1/projects", Map.of("name", "WebEdit " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void aWebSaveRecordsAWebVersionByTheSessionUser() {
        var created = save("test-plan.md", "line one\n", null);
        String firstHash = (String) created.getBody().get("contentHash");

        var saved = save("test-plan.md", "line one\nline two\n", firstHash);
        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex("line one\nline two\n"));

        var versions = rest.exchange(docUrl("test-plan.md") + "/versions", HttpMethod.GET, new HttpEntity<>(admin),
                Map.class);
        List<Map> list = (List<Map>) versions.getBody().get("versions");
        assertThat(list).hasSize(2);
        Map newest = list.get(0);
        assertThat(newest.get("number")).isEqualTo(2);
        assertThat(newest.get("source")).isEqualTo("web");
        String userId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, email);
        assertThat(((Map) newest.get("author")).get("userId")).isEqualTo(userId);
    }

    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void aWebSaveOfIdenticalTextSucceedsAndAddsNoVersion() {
        var created = save("test-plan.md", "same\n", null);
        String hash = (String) created.getBody().get("contentHash");

        var again = save("test-plan.md", "same\n", hash);
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(again.getBody().get("contentHash")).isEqualTo(hash);

        var versions = rest.exchange(docUrl("test-plan.md") + "/versions", HttpMethod.GET, new HttpEntity<>(admin),
                Map.class);
        assertThat((List<Map>) versions.getBody().get("versions")).hasSize(1);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> save(String filename, String content, String baseHash) {
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(admin);
        headers.set("X-Conductor-Client", "web");
        Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (baseHash != null) body.put("baseContentHash", baseHash);
        var resp = rest.exchange(docUrl(filename), HttpMethod.PUT, new HttpEntity<>(body, headers), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp;
    }

    private String docUrl(String filename) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + filename);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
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
