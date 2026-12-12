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

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * TP-111 (COND-149): a Project Doc with images reads back with freshly signed URLs, and the stored text keeps the
 * stable marker, never a signed URL. Written against the code before Project Doc text moved to cloud storage and
 * kept green through that change.
 */
class ProjectDocImageReadTest extends AbstractE2ETest {

    @Autowired private JdbcTemplate jdbc;

    private HttpHeaders auth;
    private String projectId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@doc-images.test", "password", "conductor"), Map.class);
        auth = new HttpHeaders();
        auth.setBearerAuth((String) login.getBody().get("accessToken"));
        auth.setContentType(MediaType.APPLICATION_JSON);
        auth.set("X-Conductor-Client", "cli/0.72.0");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Imgs " + tag, "description", "t")).get("id");
    }

    @Test
    @SuppressWarnings("unchecked")
    void aDocWithImagesReadsBackWithFreshlySignedUrlsAndStoresOnlyTheMarker() {
        String own = "projects/" + projectId + "/docs/some-doc/images/a.png";
        String foreign = "projects/another-project/docs/d/images/b.png";
        String content = "# Pics\n\n![a](conductor-image:" + own + ")\n\n![b](conductor-image:" + foreign + ")\n";
        String docId = (String) post(docs(), Map.of("title", "Pics", "content", content)).get("id");

        Map<String, Object> read = rest.exchange(url(docs() + "/" + docId), HttpMethod.GET, new HttpEntity<>(auth),
                Map.class).getBody();
        String served = (String) read.get("content");

        assertThat(served).doesNotContain("conductor-image:" + own).contains("a.png");
        assertThat(served).contains("conductor-image:" + foreign);

        List<Map<String, Object>> versions = rest.exchange(url(docs() + "/" + docId + "/versions"), HttpMethod.GET,
                new HttpEntity<>(auth), List.class).getBody();
        String version = (String) rest.exchange(url(docs() + "/" + docId + "/versions/" + versions.get(0).get("id")),
                HttpMethod.GET, new HttpEntity<>(auth), Map.class).getBody().get("content");
        assertThat(version).doesNotContain("conductor-image:" + own).contains("a.png");

        // Writing the served (signed) text back stores the marker again, not the expiring URL.
        var saved = rest.exchange(url(docs() + "/" + docId), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", served + "more", "baseContentHash", read.get("contentHash")), auth),
                Map.class);
        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        String again = (String) rest.exchange(url(docs() + "/" + docId), HttpMethod.GET, new HttpEntity<>(auth),
                Map.class).getBody().get("content");
        assertThat(again).doesNotContain("conductor-image:" + own).contains("a.png").endsWith("more");
        assertThat(jdbc.queryForObject("SELECT content FROM project_docs WHERE id = ?", String.class, docId))
                .contains("conductor-image:" + own);
    }

    private String docs() {
        return "/api/v1/projects/" + projectId + "/docs";
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, auth), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
