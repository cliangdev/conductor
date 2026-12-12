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

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-127 (AC-P0-4.5): the whole edit request, key lookup, key insert, purge and comment re-anchor included, runs
 * at most 9 statements (8, plus the one search-index upsert COND-159 writes with the save) on a document with 5 open comments. Read from the {@code Server-Timing} header, which is
 * exactly what production logs report as {@code dbQueries}.
 */
class DocumentEditQueryBudgetTest extends AbstractE2ETest {

    private static final Pattern QUERIES = Pattern.compile("db;dur=[\\d.]+;desc=\"(\\d+) queries\"");
    private static final int BUDGET = 9;
    private static final String BODY = "# Plan\nIntro paragraph.\nKeep this line\nShipping date is March\nDuplicate\nDuplicate\n";

    HttpHeaders admin;
    String projectId;
    String workItemId;
    String hash;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@budget.test", "password", "conductor"), Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) send("/api/v1/projects", HttpMethod.POST, Map.of("name", "Budget " + tag, "description", "t"))
                .get("id");
        workItemId = (String) send("/api/v2/projects/" + projectId + "/work-items", HttpMethod.POST,
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        Map<String, Object> saved = send(docPath(), HttpMethod.PUT,
                Map.of("content", BODY, "contentType", "text/markdown"));
        hash = (String) saved.get("contentHash");
        String documentId = (String) saved.get("id");
        for (int i = 0; i < 5; i++) {
            Map<String, Object> comment = new HashMap<>();
            comment.put("target", Map.of("workItemId", workItemId, "documentId", documentId));
            comment.put("content", "c" + i);
            comment.put("anchor", Map.of("exact", "Shipping date is March"));
            send("/api/v2/projects/" + projectId + "/comments", HttpMethod.POST, comment);
        }
    }

    /** TP-35 */
    @Test
    @SuppressWarnings("rawtypes")
    void anEditOnADocumentWithFiveOpenCommentsReportsAtMostNineQueries() {
        // warm up: caches, first-use initialisation
        String current = hash;
        String text = BODY;
        for (int round = 0; round < 2; round++) {
            var warm = patch(current, UUID.randomUUID().toString(), round == 0 ? "Intro paragraph." : "Intro " + (round - 1), "Intro " + round);
            assertThat(warm.getStatusCode()).isEqualTo(HttpStatus.OK);
            text = text.replace(round == 0 ? "Intro paragraph." : "Intro " + (round - 1), "Intro " + round);
            current = DocumentContent.sha256Hex(text);
        }

        var measured = patch(current, UUID.randomUUID().toString(), "Intro 1", "Intro measured");

        assertThat(measured.getStatusCode()).as(String.valueOf(measured.getBody())).isEqualTo(HttpStatus.OK);
        String timing = measured.getHeaders().getFirst("Server-Timing");
        assertThat(timing).isNotNull();
        Matcher m = QUERIES.matcher(timing);
        assertThat(m.find()).as(timing).isTrue();
        System.out.println("EDIT-QUERIES: " + m.group(1));
        assertThat(Integer.parseInt(m.group(1))).as("queries for one edit with 5 open comments: " + timing)
                .isLessThanOrEqualTo(BUDGET);
    }

    @SuppressWarnings("rawtypes")
    private org.springframework.http.ResponseEntity<Map> patch(String base, String key, String oldText, String newText) {
        Map<String, Object> body = new HashMap<>();
        body.put("baseContentHash", base);
        body.put("edits", List.of(Map.of("oldText", oldText, "newText", newText)));
        body.put("idempotencyKey", key.length() >= 16 ? key : key + "-0000000000000000");
        return rest.exchange(url(docPath()), HttpMethod.PATCH, new HttpEntity<>(body, admin), Map.class);
    }

    private String docPath() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md";
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> send(String path, HttpMethod method, Map<String, Object> body) {
        var resp = rest.exchange(url(path), method, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }
}
