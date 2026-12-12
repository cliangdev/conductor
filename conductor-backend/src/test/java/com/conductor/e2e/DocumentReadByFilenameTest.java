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

import java.net.URI;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** GET .../documents/by-filename/{filename}: one request, content and hash straight from the database row. */
class DocumentReadByFilenameTest extends AbstractE2ETest {

    HttpHeaders admin;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@doc-read.test");
        projectId = createProject("Read " + tag);
        workItemId = createWorkItem(projectId);
    }

    @Test
    @SuppressWarnings("unchecked")
    void returnsContentAndHashFromTheDatabaseAfterAChange() {
        put("spec.md", "v1");
        put("spec.md", "v2 changed");

        var resp = get(projectId, workItemId, "spec.md", admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        Map<String, Object> body = resp.getBody();
        assertThat(body.get("content")).isEqualTo("v2 changed");
        assertThat(body.get("contentHash")).isEqualTo(DocumentContent.sha256Hex("v2 changed"));
        assertThat(body.get("contentType")).isEqualTo("text/markdown");
        assertThat(body.get("updatedAt")).isNotNull();
    }

    @Test
    @SuppressWarnings("unchecked")
    void worksForFilenamesThatNeedUrlEncoding() {
        String name = "my notes (v2).final..draft.md";
        put(name, "odd name");

        var resp = get(projectId, workItemId, name, admin);

        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("content")).isEqualTo("odd name");
        assertThat(resp.getBody().get("filename")).isEqualTo(name);
    }

    @Test
    void unknownFilenameIsA404() {
        assertThat(get(projectId, workItemId, "nope.md", admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void aWorkItemInAnotherProjectIsA404NotA403() {
        put("spec.md", "secret");
        String otherTag = UUID.randomUUID().toString().substring(0, 8);
        HttpHeaders other = login("other-" + otherTag + "@doc-read.test");
        String otherProject = createProject(other, "Other " + otherTag);

        // the Work Item exists, but not in the caller's project
        assertThat(get(otherProject, workItemId, "spec.md", other).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        // and the caller is not a member of the Work Item's own project
        assertThat(get(projectId, workItemId, "spec.md", other).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> get(String project, String workItem, String filename,
                                                             HttpHeaders headers) {
        // build the URI from an encoded path so '%' and spaces reach the server as %25 and %20
        String encoded = java.net.URLEncoder.encode(filename, java.nio.charset.StandardCharsets.UTF_8)
                .replace("+", "%20");
        URI uri = URI.create(url("/api/v2/projects/" + project + "/work-items/" + workItem
                + "/documents/by-filename/" + encoded));
        return rest.exchange(uri, HttpMethod.GET, new HttpEntity<>(headers), Map.class);
    }

    private final Map<String, String> hashes = new java.util.HashMap<>();

    /** Creates the file, or overwrites it with the hash the previous save returned. */
    @SuppressWarnings("unchecked")
    private void put(String filename, String content) {
        Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (hashes.get(filename) != null) {
            body.put("baseContentHash", hashes.get(filename));
        }
        String encoded = java.net.URLEncoder.encode(filename, java.nio.charset.StandardCharsets.UTF_8)
                .replace("+", "%20");
        var resp = rest.exchange(
                URI.create(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + encoded)),
                HttpMethod.PUT,
                new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(resp.getStatusCode() + " " + resp.getBody()).isTrue();
        hashes.put(filename, (String) resp.getBody().get("contentHash"));
    }

    private String createProject(String name) {
        return createProject(admin, name);
    }

    @SuppressWarnings("unchecked")
    private String createProject(HttpHeaders headers, String name) {
        var resp = rest.exchange(url("/api/v1/projects"), HttpMethod.POST,
                new HttpEntity<>(Map.of("name", name, "description", "t"), headers), Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return (String) resp.getBody().get("id");
    }

    @SuppressWarnings("unchecked")
    private String createWorkItem(String project) {
        var resp = rest.exchange(url("/api/v2/projects/" + project + "/work-items"), HttpMethod.POST,
                new HttpEntity<>(Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING"), admin), Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return (String) resp.getBody().get("id");
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"), Map.class);
        assertThat(login.getStatusCode()).isEqualTo(HttpStatus.OK);
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth((String) login.getBody().get("accessToken"));
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
