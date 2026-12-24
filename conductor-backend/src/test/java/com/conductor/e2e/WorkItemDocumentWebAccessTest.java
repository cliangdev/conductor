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
 * AC-P0-1.4: the web editor saves with the document PUT. The role rule is the server's, whatever the UI shows:
 * a Reviewer-only member is refused 403, a non-member 404, and a refusal leaves the document untouched.
 */
class WorkItemDocumentWebAccessTest extends AbstractE2ETest {

    private static final String CONTENT = "alpha\nbeta";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    String projectId;
    String workItemId;
    String documentId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@web-access.test");
        String reviewerEmail = "reviewer-" + tag + "@web-access.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@web-access.test");

        projectId = (String) post("/api/v1/projects", Map.of("name", "Web A " + tag, "description", "t"), admin)
                .get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"), admin);
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING"), admin).get("id");
        documentId = (String) put(admin, "spec.md", Map.of("content", CONTENT, "contentType", "text/markdown"))
                .getBody().get("id");
    }

    /** TP-6 */
    @Test
    void aReviewerOnlyMembersPutIs403AndNothingChanges() {
        var before = snapshot();
        var resp = put(reviewer, "spec.md", Map.of("content", "changed", "baseContentHash", DocumentContent.sha256Hex(CONTENT)));
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(snapshot()).isEqualTo(before);
    }

    /** TP-6 */
    @Test
    void aNonMembersPutIs404AndNothingChanges() {
        var before = snapshot();
        var resp = put(outsider, "spec.md", Map.of("content", "changed", "baseContentHash", DocumentContent.sha256Hex(CONTENT)));
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(snapshot()).isEqualTo(before);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> put(HttpHeaders as, String filename, Map<String, Object> body) {
        return rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + filename),
                HttpMethod.PUT, new HttpEntity<>(body, as), Map.class);
    }

    private List<Map<String, Object>> snapshot() {
        return jdbc.queryForList("SELECT * FROM documents WHERE id = ?", documentId);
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
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth((String) login.getBody().get("accessToken"));
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
