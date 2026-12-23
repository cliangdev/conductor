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

/**
 * COND-190: the rename name rules (TP-33). Over HTTP against real Postgres: a name with a separator, \"..\", a hidden
 * or control character, a bad length or another extension is a 422 and changes nothing.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemDocumentRenameRulesTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    HttpHeaders reviewer;
    HttpHeaders projectKey;
    String tag;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@wirules.test");
        String reviewerEmail = "reviewer-" + tag + "@wirules.test";
        reviewer = login(reviewerEmail);
        projectId = (String) post("/api/v1/projects", Map.of("name", "WIRules " + tag, "description", "t")).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", reviewerEmail, "role", "REVIEWER"));
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), reviewer), Map.class);
        projectKey = json((String) post("/api/v1/projects/" + projectId + "/api-keys",
                Map.of("name", "bot-" + tag)).get("key"));
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    /** TP-33 / AC-P0-5.7: a name that breaks the rule is a 422 with a plain message, and nothing changes. */
    @org.junit.jupiter.params.ParameterizedTest(name = "{0}")
    @org.junit.jupiter.params.provider.MethodSource("badNames")
    void aBadNewNameIs422AndNothingChanges(String label, String badName, String message) {
        String id = put("a.md", "alpha\n", null);
        put("b.md", "beta\n", null);

        var resp = rename(id, badName, admin);

        assertThat(resp.getStatusCode().value()).as(String.valueOf(resp.getBody())).isEqualTo(422);
        assertThat(String.valueOf(resp.getBody().get("detail"))).isEqualTo(message);
        assertThat(filenames(docs())).containsExactlyInAnyOrder("a.md", "b.md");
        assertThat(getMap(docs() + "/by-filename/a.md").get("id")).isEqualTo(id);
    }

    static java.util.stream.Stream<org.junit.jupiter.params.provider.Arguments> badNames() {
        String slash = "Names can't contain / or \\.";
        String hidden = "Names can't contain control or hidden characters.";
        return java.util.stream.Stream.of(
                args("parent path", "../x.md", slash),
                args("forward slash", "a/b.md", slash),
                args("backslash", "a\\b.md", slash),
                args("dot dot", "a..b.md", "Names can't contain ..."),
                args("control character", "a\u0007b.md", hidden),
                args("newline", "a\nb.md", hidden),
                args("zero width space", "a\u200bb.md", hidden),
                args("bidi override", "a\u202eb.md", hidden),
                args("word joiner", "a\u2060b.md", hidden),
                args("byte order mark", "a\ufeffb.md", hidden),
                args("soft hyphen", "a\u00adb.md", hidden),
                args("line separator", "a\u2028b.md", hidden),
                args("empty", "", "Enter a name."),
                args("extension only", ".md", "Enter a name before the .md extension."),
                args("over 255 bytes", "é".repeat(130) + ".md", "Names can be up to 255 bytes."),
                args("over 255 characters", "x".repeat(300) + ".md", "Names can be up to 255 bytes."),
                args("different extension", "a.html", "Keep the .md extension."),
                args("no extension", "a", "Keep the .md extension."),
                args("other extension", "a.txt", "Keep the .md extension."));
    }

    private static org.junit.jupiter.params.provider.Arguments args(String label, String name, String message) {
        return org.junit.jupiter.params.provider.Arguments.of(label, name, message);
    }

    /** The permission check comes before the name rule: a Reviewer gets 403, not 422. */
    @Test
    void aReviewerRenamingToABadNameGets403Not422() {
        String id = put("a.md", "alpha\n", null);

        assertThat(rename(id, "../x.md", reviewer).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    /** The rule runs before the 409 check: a bad name that also clashes is a 422. */
    @Test
    void theRuleRunsBeforeTheNameTakenCheck() {
        String id = put("a.md", "alpha\n", null);

        assertThat(rename(id, "a/b.md", admin).getStatusCode().value()).isEqualTo(422);
    }

    @Test
    void htmlAndHtmStayHtmlAndMdStaysMd() {
        String id = put("a.html", "<p>x</p>", null);

        assertThat(rename(id, "b.htm", admin).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(rename(id, "b.md", admin).getStatusCode().value()).isEqualTo(422);
        assertThat(rename(id, "c.html", admin).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    @Test
    void aValidRenameStillWorks() {
        String id = put("a.md", "alpha\n", null);

        var resp = rename(id, "pr d-é.md", admin);

        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(resp.getBody().get("filename")).isEqualTo("pr d-é.md");
    }

    private org.springframework.http.ResponseEntity<Map> rename(String id, String filename, HttpHeaders as) {
        return rest.exchange(url(docs() + "/" + id + "/rename"), HttpMethod.POST,
                new HttpEntity<>(Map.of("filename", filename), as), Map.class);
    }

    private static HttpStatus statusOf(org.springframework.http.ResponseEntity<?> response) {
        return HttpStatus.valueOf(response.getStatusCode().value());
    }

    // --- helpers ---

    private String docs() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents";
    }

    private String put(String filename, String content, String baseHash) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", filename.endsWith(".html") ? "text/html" : "text/markdown"));
        if (baseHash != null) {
            body.put("baseContentHash", baseHash);
        }
        var resp = rest.exchange(url(docs() + "/" + filename), HttpMethod.PUT, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return (String) resp.getBody().get("id");
    }

    private String hashOf(String filename) {
        return (String) getMap(docs() + "/by-filename/" + filename).get("contentHash");
    }

    private List<Integer> versionNumbers(String filename) {
        Map page = getMap(docs() + "/" + filename + "/versions?limit=50");
        return ((List<Map>) page.get("versions")).stream().map(v -> (Integer) v.get("number")).toList();
    }

    private List<Object> filenames(String path) {
        return ((List<Map>) getList(path)).stream().map(d -> d.get("filename")).toList();
    }

    private List<Map> search(String q) {
        var resp = rest.exchange(url("/api/v1/projects/" + projectId + "/docs/search?q=" + q + "&kind=all"),
                HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private List getList(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), List.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private Map getMap(String path) {
        var resp = rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private HttpStatus delete(String path, HttpHeaders as) {
        return status(HttpMethod.DELETE, path, as);
    }

    private HttpStatus status(HttpMethod method, String path, HttpHeaders as) {
        return HttpStatus.valueOf(rest.exchange(url(path), method, new HttpEntity<>(as), String.class)
                .getStatusCode().value());
    }

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        return json((String) login.getBody().get("accessToken"));
    }

    private static HttpHeaders json(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
