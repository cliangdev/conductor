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

/** COND-153: naming versions of a Work Item document (TP-28 to TP-30). */
class DocumentVersionNameTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders outsider;
    String projectId;
    String workItemId;
    String hash;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@vname.test");
        String reviewerEmail = "reviewer-" + tag + "@vname.test";
        reviewer = login(reviewerEmail);
        outsider = login("outsider-" + tag + "@vname.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "VName " + tag, "description", "t"))
                .get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    /** TP-28 */
    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void namingVersion7ListsOnlyItWithNamedTrueAndAnEmptyNameClearsIt() {
        for (int i = 1; i <= 8; i++) {
            save("spec.md", "rev " + i + "\n");
        }
        String contentBefore = jdbc.queryForObject("SELECT content_hash FROM documents WHERE id = ?", String.class,
                docId());

        var named = name("spec.md", 7, "  Approved for build  ", admin);

        assertThat(named.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(named.getBody().get("number")).isEqualTo(7);
        assertThat(named.getBody().get("name")).isEqualTo("Approved for build");
        var list = rest.exchange(docUrl("spec.md") + "/versions?named=true", HttpMethod.GET,
                new HttpEntity<>(admin), Map.class);
        List<Map> versions = (List<Map>) list.getBody().get("versions");
        assertThat(versions).extracting(v -> v.get("number")).containsExactly(7);
        assertThat(versions.get(0).get("name")).isEqualTo("Approved for build");
        assertThat(versionCount()).isEqualTo(8);
        assertThat(jdbc.queryForObject("SELECT content_hash FROM documents WHERE id = ?", String.class, docId()))
                .isEqualTo(contentBefore);

        var cleared = name("spec.md", 7, "   ", admin);
        assertThat(cleared.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(cleared.getBody().get("name")).isNull();
        var after = rest.exchange(docUrl("spec.md") + "/versions?named=true", HttpMethod.GET,
                new HttpEntity<>(admin), Map.class);
        assertThat((List) after.getBody().get("versions")).isEmpty();
    }

    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void namedFilterPagesInSqlAndNamesMayRepeat() {
        for (int i = 1; i <= 6; i++) {
            save("spec.md", "rev " + i + "\n");
        }
        for (int n : new int[] {1, 2, 4, 6}) {
            assertThat(name("spec.md", n, "Same", admin).getStatusCode()).isEqualTo(HttpStatus.OK);
        }

        var first = rest.exchange(docUrl("spec.md") + "/versions?named=true&limit=3", HttpMethod.GET,
                new HttpEntity<>(admin), Map.class);
        assertThat((List<Map>) first.getBody().get("versions")).extracting(v -> v.get("number"))
                .containsExactly(6, 4, 2);
        var second = rest.exchange(docUrl("spec.md") + "/versions?named=true&limit=3&cursor="
                + first.getBody().get("nextCursor"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat((List<Map>) second.getBody().get("versions")).extracting(v -> v.get("number"))
                .containsExactly(1);
        assertThat(second.getBody().get("nextCursor")).isNull();
    }

    /** TP-29 */
    @Test
    void aNameOf101CharactersAfterTrimmingGets422AndTheOldNameStays() {
        save("spec.md", "one\n");
        assertThat(name("spec.md", 1, "Old name", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        var tooLong = name("spec.md", 1, "  " + "x".repeat(101) + "  ", admin);
        assertThat(tooLong.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(storedName(1)).isEqualTo("Old name");

        assertThat(name("spec.md", 1, "x".repeat(100), admin).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    @Test
    void aNameWithControlCharactersOrNewlinesGets422AndTheOldNameStays() {
        save("spec.md", "one\n");
        assertThat(name("spec.md", 1, "Old name", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        assertThat(name("spec.md", 1, "two\nlines", admin).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(name("spec.md", 1, "bell\u0007", admin).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(storedName(1)).isEqualTo("Old name");
    }

    @Test
    void markupInANameIsStoredAsLiteralText() {
        save("spec.md", "one\n");
        var resp = name("spec.md", 1, "<b>hi</b><script>x()</script>", admin);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("name")).isEqualTo("<b>hi</b><script>x()</script>");
    }

    /** TP-30 */
    @Test
    void aReviewerOnlyMemberGets403AndANonMemberGets404AndTheNameStays() {
        save("spec.md", "one\n");
        assertThat(name("spec.md", 1, "Keep", admin).getStatusCode()).isEqualTo(HttpStatus.OK);

        assertThat(name("spec.md", 1, "Hijack", reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(name("spec.md", 1, "Hijack", outsider).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(storedName(1)).isEqualTo("Keep");
    }

    @Test
    void anUnknownVersionOrDocumentIs404() {
        save("spec.md", "one\n");
        assertThat(name("spec.md", 7, "x", admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(name("nope.md", 1, "x", admin).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    private String storedName(int number) {
        return jdbc.queryForObject(
                "SELECT name FROM document_versions WHERE document_id = ? AND version_number = ?", String.class,
                docId(), number);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> name(String filename, int number, String name,
                                                               HttpHeaders as) {
        return rest.exchange(docUrl(filename) + "/versions/" + number + "/name", HttpMethod.PUT,
                new HttpEntity<>(Map.of("name", name), as), Map.class);
    }

    private int versionCount() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM document_versions WHERE document_id = ?", Integer.class,
                docId());
    }

    private String docId() {
        return jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = 'spec.md'",
                String.class, workItemId);
    }

    /** Saves with the previous save's hash as base, and remembers the new hash. */
    @SuppressWarnings("rawtypes")
    private void save(String filename, String content) {
        java.util.Map<String, Object> body = new java.util.HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (hash != null) {
            body.put("baseContentHash", hash);
        }
        var resp = rest.exchange(docUrl(filename), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        hash = (String) resp.getBody().get("contentHash");
    }

    private String docUrl(String tail) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + tail);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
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
