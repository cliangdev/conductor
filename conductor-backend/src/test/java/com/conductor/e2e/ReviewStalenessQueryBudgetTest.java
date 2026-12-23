package com.conductor.e2e;

import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-194 (AC-P0-7.6, TP-67): listing reviews with their "changed since you reviewed" flags runs a fixed number of
 * queries however many documents or reviewers the Work Item has. Read from the {@code Server-Timing} header, which is
 * what production logs report as {@code dbQueries}. The fixtures include a changed, an added and a removed document
 * so every branch of the comparison runs; the large one has 5 changed, 2 added and 2 removed so a query per
 * changed, added or removed document would show.
 */
@SuppressWarnings({"unchecked", "rawtypes"})
class ReviewStalenessQueryBudgetTest extends AbstractE2ETest {

    private static final Pattern QUERIES = Pattern.compile("db;dur=[\\d.]+;desc=\"(\\d+) queries\"");

    @Autowired JdbcTemplate jdbc;

    /** TP-67 */
    @Test
    void listingReviewsWithFlagsIssuesTheSameNumberOfQueriesForASmallAndALargeWorkItem() {
        Fixture small = build(2, 1, 1, 1, 1);
        Fixture large = build(10, 3, 5, 2, 2);

        int smallQueries = measure(small);
        int largeQueries = measure(large);

        assertThat(largeQueries).as("queries must not grow with documents or reviewers").isEqualTo(smallQueries);
    }

    @Test
    void theLargeFixtureReallyReportsChangedAddedAndRemovedDocumentsForEveryReviewer() {
        Fixture large = build(10, 3, 5, 2, 2);
        var resp = rest.exchange(url(large.wi() + "/reviews"), HttpMethod.GET, new HttpEntity<>(large.admin), List.class);
        List<Map> reviews = resp.getBody();
        assertThat(reviews).hasSize(3);
        for (Map review : reviews) {
            assertThat(review.get("stale")).isEqualTo(true);
            List<Map> changed = (List<Map>) review.get("changedDocuments");
            assertThat(changed).extracting(c -> c.get("change")).containsExactlyInAnyOrder(
                    "changed", "changed", "changed", "changed", "changed", "added", "added", "removed", "removed");
        }
    }

    private int measure(Fixture f) {
        for (int i = 0; i < 2; i++) { // warm up
            get(f);
        }
        String timing = get(f).getHeaders().getFirst("Server-Timing");
        assertThat(timing).isNotNull();
        Matcher m = QUERIES.matcher(timing);
        assertThat(m.find()).as(timing).isTrue();
        return Integer.parseInt(m.group(1));
    }

    private org.springframework.http.ResponseEntity<List> get(Fixture f) {
        return rest.exchange(url(f.wi() + "/reviews"), HttpMethod.GET, new HttpEntity<>(f.admin), List.class);
    }

    private record Fixture(HttpHeaders admin, String projectId, String workItemId) {
        String wi() {
            return "/api/v2/projects/" + projectId + "/work-items/" + workItemId;
        }
    }

    /** {@code documents} saved, {@code reviewers} approve, then some changed, added and removed. */
    private Fixture build(int documents, int reviewers, int changed, int added, int removed) {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        HttpHeaders admin = login("admin-" + tag + "@qb.test");
        String projectId = (String) send(admin, "/api/v1/projects", HttpMethod.POST,
                Map.of("name", "QB " + tag, "description", "t")).get("id");
        String workItemId = (String) send(admin, "/api/v2/projects/" + projectId + "/work-items", HttpMethod.POST,
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        Fixture f = new Fixture(admin, projectId, workItemId);

        Map<String, String> hashes = new HashMap<>();
        for (int d = 0; d < documents; d++) {
            save(f, "doc" + d + ".md", "content " + d + "\n", hashes);
        }
        List<HttpHeaders> reviewerHeaders = new ArrayList<>();
        for (int r = 0; r < reviewers; r++) {
            String email = "rev" + r + "-" + tag + "@qb.test";
            HttpHeaders h = login(email);
            String userId = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", String.class, email);
            jdbc.update("INSERT INTO project_members (id, project_id, user_id, role, joined_at)"
                    + " VALUES (?, ?, ?, CAST('REVIEWER' AS member_role), now())",
                    UUID.randomUUID().toString(), projectId, userId);
            send(admin, f.wi() + "/reviewers", HttpMethod.POST, Map.of("userId", userId));
            reviewerHeaders.add(h);
        }
        for (HttpHeaders h : reviewerHeaders) {
            send(h, f.wi() + "/reviews", HttpMethod.POST, Map.of("verdict", "APPROVED"));
        }

        for (int d = 0; d < changed; d++) {
            save(f, "doc" + d + ".md", "content " + d + " edited\n", hashes);
        }
        for (int a = 0; a < added; a++) {
            save(f, "added" + a + ".md", "new\n", hashes);
        }
        for (int d = documents - removed; d < documents; d++) {
            jdbc.update("UPDATE documents SET deleted_at = now() WHERE work_item_id = ? AND filename = ?",
                    workItemId, "doc" + d + ".md");
        }
        return f;
    }

    private void save(Fixture f, String filename, String content, Map<String, String> hashes) {
        Map<String, Object> body = new HashMap<>(Map.of("content", content, "contentType", "text/markdown"));
        if (hashes.containsKey(filename)) {
            body.put("baseContentHash", hashes.get(filename));
        }
        Map<String, Object> saved = send(f.admin(), f.wi() + "/documents/" + filename, HttpMethod.PUT, body);
        hashes.put(filename, (String) saved.get("contentHash"));
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        HttpHeaders h = new HttpHeaders();
        h.setBearerAuth((String) login.getBody().get("accessToken"));
        h.setContentType(MediaType.APPLICATION_JSON);
        return h;
    }

    private Map<String, Object> send(HttpHeaders as, String path, HttpMethod method, Map<String, Object> body) {
        var resp = rest.exchange(url(path), method, new HttpEntity<>(body, as), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }
}
