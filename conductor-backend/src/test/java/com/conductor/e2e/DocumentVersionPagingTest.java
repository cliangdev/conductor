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

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-144: paging over 1,000 versions (TP-9) and the first page's speed (TP-301). */
class DocumentVersionPagingTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String docUrl;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@vpage.test", "password", "conductor"), Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        String projectId = (String) post("/api/v1/projects", Map.of("name", "VPage " + tag, "description", "t"))
                .get("id");
        String workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        docUrl = url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/spec.md");
        rest.exchange(docUrl, HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", "one", "contentType", "text/markdown"), admin), Map.class);
        String docId = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ?", String.class,
                workItemId);
        jdbc.update("""
                INSERT INTO document_versions (id, document_id, version_number, content_hash, size_bytes, source,
                                               author_label, created_at)
                SELECT gen_random_uuid()::text, ?, n, md5(n::text) || md5(n::text), 10, 'agent', 'Seeder', now()
                FROM generate_series(2, 1000) n
                """, docId);
    }

    @Test
    @SuppressWarnings("unchecked")
    void cursorPagingOver1000VersionsReturnsEveryVersionOnce_50PerPage() {
        List<Integer> seen = new ArrayList<>();
        String cursor = null;
        int pages = 0;
        do {
            var resp = rest.exchange(docUrl + "/versions?limit=50" + (cursor == null ? "" : "&cursor=" + cursor),
                    HttpMethod.GET, new HttpEntity<>(admin), Map.class);
            assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
            List<Map<String, Object>> page = (List<Map<String, Object>>) resp.getBody().get("versions");
            assertThat(page).hasSize(50);
            page.forEach(v -> seen.add((Integer) v.get("number")));
            cursor = (String) resp.getBody().get("nextCursor");
            pages++;
        } while (cursor != null);

        assertThat(pages).isEqualTo(20);
        assertThat(seen).hasSize(1000).doesNotHaveDuplicates();
        List<Integer> expected = new ArrayList<>();
        for (int n = 1000; n >= 1; n--) {
            expected.add(n);
        }
        assertThat(seen).isEqualTo(expected);
    }

    @Test
    void firstPageOf50Over1000Versions_p95ServerTimingTotalIsUnderOneSecond() {
        List<Long> totals = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            var resp = rest.exchange(docUrl + "/versions?limit=50", HttpMethod.GET, new HttpEntity<>(admin),
                    Map.class);
            assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
            String timing = resp.getHeaders().getFirst("Server-Timing");
            assertThat(timing).contains("app;dur=");
            totals.add(Long.parseLong(timing.substring(timing.indexOf("app;dur=") + 8).split("[,;]")[0].trim()));
        }
        Collections.sort(totals);
        long p95 = totals.get((int) Math.ceil(0.95 * totals.size()) - 1);
        System.out.println("TP-301 Server-Timing app total ms, sorted: " + totals + " p95=" + p95);
        assertThat(p95).isLessThan(1_000);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
