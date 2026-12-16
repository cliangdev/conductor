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

import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-182 (TP-16): HTML saved from the web editor reads back byte for byte, whatever it holds. */
class WorkItemDocumentHtmlRoundTripTest extends AbstractE2ETest {

    // CRLF line endings, non-ASCII text, entities, an inline script with markup-like text, no final newline.
    static final String HTML = "<!doctype html>\r\n<html lang=\"fr\">\r\n<head><title>Café ☕ 日本語</title></head>\r\n"
            + "<body>\r\n<p>&lt;b&gt; &amp; &copy; &#169; naïve 😀</p>\r\n"
            + "<script>if (1 < 2 && \"</p>\" !== '') { console.log(\"café\\r\\n\"); }</script>\r\n"
            + "  \tindented with tabs\r\n</body>\r\n</html>";

    HttpHeaders admin;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("html-" + tag + "@htmlround.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "HtmlRound " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    @Test
    @SuppressWarnings("rawtypes")
    void htmlSavedOverTheWebPathReadsBackByteForByte() {
        var created = save(null);
        String firstHash = (String) created.getBody().get("contentHash");
        assertThat(firstHash).isEqualTo(DocumentContent.sha256Hex(HTML));

        // A second save of the same text, as the web editor sends it after an open-and-save with no edits.
        var again = save(firstHash);
        assertThat(again.getBody().get("contentHash")).isEqualTo(firstHash);

        var read = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId
                + "/documents/by-filename/prd.html"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(read.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat((String) read.getBody().get("content")).isEqualTo(HTML);
        assertThat(read.getBody().get("contentHash")).isEqualTo(firstHash);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> save(String baseHash) {
        HttpHeaders headers = new HttpHeaders();
        headers.putAll(admin);
        headers.set("X-Conductor-Client", "web");
        Map<String, Object> body = new java.util.HashMap<>(Map.of("content", HTML, "contentType", "text/html"));
        if (baseHash != null) body.put("baseContentHash", baseHash);
        var resp = rest.exchange(docUrl(), HttpMethod.PUT, new HttpEntity<>(body, headers), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp;
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/prd.html");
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
