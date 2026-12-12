package com.conductor.e2e;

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

/** The version list endpoint: access (TP-5) and cursor paging. */
class WorkItemDocumentVersionsApiTest extends AbstractE2ETest {

    HttpHeaders admin;
    HttpHeaders outsider;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@vapi.test");
        outsider = login("outsider-" + tag + "@vapi.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "VApi " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        for (int i = 1; i <= 3; i++) {
            rest.exchange(docUrl(), HttpMethod.PUT,
                    new HttpEntity<>(Map.of("content", "v" + i, "contentType", "text/markdown"), admin), Map.class);
        }
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aNonMemberGets404() {
        var resp = rest.exchange(docUrl() + "/versions", HttpMethod.GET, new HttpEntity<>(outsider), Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aMissingDocumentIs404() {
        var resp = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId
                + "/documents/nope.md/versions"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    @SuppressWarnings("unchecked")
    void versionsPageNewestFirstWithACursor() {
        var first = rest.exchange(docUrl() + "/versions?limit=2", HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(((List<Map<String, Object>>) first.getBody().get("versions")).stream().map(v -> v.get("number")))
                .containsExactly(3, 2);
        String cursor = (String) first.getBody().get("nextCursor");
        assertThat(cursor).isNotBlank();

        var second = rest.exchange(docUrl() + "/versions?limit=2&cursor=" + cursor, HttpMethod.GET,
                new HttpEntity<>(admin), Map.class);
        assertThat(((List<Map<String, Object>>) second.getBody().get("versions")).stream().map(v -> v.get("number")))
                .containsExactly(1);
        assertThat(second.getBody().get("nextCursor")).isNull();

        var bad = rest.exchange(docUrl() + "/versions?cursor=zzz", HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(bad.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md");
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
