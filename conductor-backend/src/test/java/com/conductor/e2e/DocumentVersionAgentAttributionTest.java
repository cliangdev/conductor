package com.conductor.e2e;

import com.conductor.service.DocumentContent;
import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-154 (TP-36): a restore made with an API key is authored by the key's name, with source agent. */
class DocumentVersionAgentAttributionTest extends AbstractE2ETest {

    HttpHeaders admin;
    HttpHeaders projectKey;
    HttpHeaders userKey;
    String tag;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@attrib.test", "password", "conductor"), Map.class);
        admin = json((String) login.getBody().get("accessToken"));
        projectId = (String) post("/api/v1/projects", Map.of("name", "Attrib " + tag, "description", "t")).get("id");
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "project-bot-" + tag)).get("key"));
        userKey = json((String) post("/api/v1/api-keys", Map.of("label", "laptop-" + tag)).get("key"));
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    @Test
    @SuppressWarnings("unchecked")
    void aRestoreWithAProjectKeyIsAuthoredByTheKeysNameWithSourceAgent() {
        String hash = twoVersions();

        Map<String, Object> restored = restore(1, hash, projectKey);

        Map<String, Object> version = (Map<String, Object>) restored.get("version");
        assertThat(version.get("number")).isEqualTo(3);
        assertThat(version.get("source")).isEqualTo("agent");
        assertThat(version.get("restoredFrom")).isEqualTo(1);
        Map<String, Object> listed = versions().get(0);
        assertThat(listed.get("source")).isEqualTo("agent");
        assertThat(((Map<String, Object>) listed.get("author")).get("label")).isEqualTo("project-bot-" + tag);
        assertThat(((Map<String, Object>) listed.get("author")).get("userId")).isNull();
    }

    @Test
    @SuppressWarnings("unchecked")
    void aRestoreWithAUserKeyIsAuthoredByTheKeysNameWithSourceAgent() {
        String hash = twoVersions();

        Map<String, Object> restored = restore(1, hash, userKey);

        Map<String, Object> version = (Map<String, Object>) restored.get("version");
        assertThat(version.get("source")).isEqualTo("agent");
        assertThat(((Map<String, Object>) versions().get(0).get("author")).get("label")).isEqualTo("laptop-" + tag);
    }

    @Test
    @SuppressWarnings("unchecked")
    void theResponseNamesTheVersionTheRestoreWrote() {
        String hash = twoVersions();

        Map<String, Object> restored = restore(1, hash, projectKey);

        Map<String, Object> version = (Map<String, Object>) restored.get("version");
        Map<String, Object> row = versions().stream().filter(v -> v.get("number").equals(version.get("number")))
                .findFirst().orElseThrow();
        assertThat(version.get("number")).isEqualTo(3);
        assertThat(version.get("restoredFrom")).isEqualTo(row.get("restoredFrom")).isEqualTo(1);
        assertThat(version.get("contentHash")).isEqualTo(row.get("contentHash"))
                .isEqualTo(DocumentContent.sha256Hex("one\n"));
    }

    private String twoVersions() {
        put("one\n", null);
        return put("two\n", DocumentContent.sha256Hex("one\n"));
    }

    @SuppressWarnings("unchecked")
    private String put(String content, String base) {
        Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (base != null) {
            body.put("baseContentHash", base);
        }
        var resp = rest.exchange(docUrl(), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return (String) resp.getBody().get("contentHash");
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> restore(int number, String base, HttpHeaders as) {
        var resp = rest.exchange(docUrl() + "/versions/" + number + "/restore", HttpMethod.POST,
                new HttpEntity<>(Map.of("baseContentHash", base), as), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> versions() {
        var resp = rest.exchange(docUrl() + "/versions", HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        return (List<Map<String, Object>>) resp.getBody().get("versions");
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md");
    }

    private static HttpHeaders json(String bearer) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(bearer);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }
}
