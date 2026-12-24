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
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-167 / TP-176 (AC-P0-10.1): the Work Item list's {@code limit} and {@code q}, over HTTP against real Postgres.
 * {@code limit} counts the items that remain after every filter, so {@code ready}, {@code blocked} and {@code stale}
 * (judged in Java, per Workflow) must not run on a page that was cut first.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemListLimitE2ETest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders auth;
    String tag;
    String projectId;

    @BeforeEach
    void setUp() {
        tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "limit-" + tag + "@list.test", "password", "conductor"), Map.class);
        auth = new HttpHeaders();
        auth.setBearerAuth((String) login.getBody().get("accessToken"));
        auth.setContentType(MediaType.APPLICATION_JSON);
        projectId = newProject("L " + tag);
    }

    @Test
    void limitCountsReadyItemsNotTheLatestItemsThatHappenToBeReady() {
        String blocker = create("blocker");
        List<String> ready = List.of(blocker, create("ready 1"), create("ready 2"));
        List<String> newerBlocked = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            newerBlocked.add(createBlockedBy("blocked " + i, blocker));
        }
        age(ready, 5);
        age(newerBlocked, 1);

        var page = list("?ready=true&limit=2");

        assertThat(page).hasSize(2);
        assertThat(page).extracting(m -> m.get("id")).isSubsetOf(ready);
        assertThat(list("?ready=true")).hasSize(3);
    }

    @Test
    void limitCountsBlockedItemsNotTheLatestItemsThatHappenToBeBlocked() {
        String blocker = create("blocker");
        List<String> blocked = List.of(createBlockedBy("blocked 1", blocker), createBlockedBy("blocked 2", blocker),
                createBlockedBy("blocked 3", blocker));
        List<String> newerReady = List.of(create("ready 1"), create("ready 2"), create("ready 3"));
        age(blocked, 5);
        age(List.of(blocker), 3);
        age(newerReady, 1);

        var page = list("?blocked=true&limit=2");

        assertThat(page).hasSize(2);
        assertThat(page).extracting(m -> m.get("id")).isSubsetOf(blocked);
        assertThat(list("?blocked=true")).hasSize(3);
    }

    @Test
    void limitCountsStaleItemsNotTheLatestItemsThatHappenToBeStale() {
        List<String> stale = List.of(create("stale 1"), create("stale 2"), create("stale 3"));
        for (String id : stale) {
            call(HttpMethod.PATCH, "/" + id, Map.of("status", "IN_PROGRESS"));
        }
        List<String> fresh = List.of(create("fresh 1"), create("fresh 2"), create("fresh 3"));
        age(stale, 10);
        age(fresh, 1);

        var page = list("?stale=true&limit=2");

        assertThat(page).hasSize(2);
        assertThat(page).extracting(m -> m.get("id")).isSubsetOf(stale);
        assertThat(list("?stale=true")).hasSize(3);
    }

    @Test
    void aLimitOutsideOneToOneHundredIsRefusedAndTheEdgesAreAccepted() {
        create("one");
        assertThat(status("?limit=0")).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(status("?limit=-1")).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(status("?limit=101")).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(status("?limit=1")).isEqualTo(HttpStatus.OK);
        assertThat(status("?limit=100")).isEqualTo(HttpStatus.OK);
    }

    @Test
    void qMatchesTheTitleAndTheDisplayIdAndNothingFromAnotherProject() {
        String wanted = create("Quarterly Zebra plan");
        create("something else");
        String otherProject = newProject("Other " + tag);
        post("/api/v2/projects/" + otherProject + "/work-items",
                Map.of("title", "Zebra elsewhere", "type", "TASK", "workflow", "TASK"));
        String displayId = (String) call(HttpMethod.GET, "/" + wanted, null).get("displayId");

        assertThat(list("?q=zEbRa")).extracting(m -> m.get("id")).containsExactly(wanted);
        assertThat(list("?q=" + displayId.toLowerCase())).extracting(m -> m.get("id")).containsExactly(wanted);
        assertThat(list("?q=elsewhere")).isEmpty();
    }

    @Test
    void qTreatsPercentUnderscoreAndBackslashLiterally() {
        String percent = create("100% done");
        String underscore = create("snake_case name");
        String backslash = create("path C:\\temp");
        create("100 plain");
        create("snakeXcase name");
        create("path C:/temp");

        assertThat(list("?q=100%")).extracting(m -> m.get("id")).containsExactly(percent);
        assertThat(list("?q=snake_case")).extracting(m -> m.get("id")).containsExactly(underscore);
        assertThat(list("?q=C:\\temp")).extracting(m -> m.get("id")).containsExactly(backslash);
        assertThat(list("?q=%")).extracting(m -> m.get("id")).containsExactly(percent);
        assertThat(list("?q=_")).extracting(m -> m.get("id")).containsExactly(underscore);
    }

    // --- helpers ---

    private String newProject(String name) {
        return (String) rest.exchange(url("/api/v1/projects"), HttpMethod.POST,
                new HttpEntity<>(Map.of("name", name, "description", "t"), auth), Map.class).getBody().get("id");
    }

    private String create(String title) {
        return (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", title, "type", "TASK", "workflow", "TASK")).get("id");
    }

    private String createBlockedBy(String title, String blocker) {
        return (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", title, "type", "TASK", "workflow", "TASK", "blockedBy", List.of(blocker))).get("id");
    }

    /** Sets when the items were last touched, so "latest" is exactly what the test says it is. */
    private void age(List<String> ids, int daysAgo) {
        for (String id : ids) {
            jdbc.update("UPDATE work_items SET updated_at = now() - make_interval(days => ?) WHERE id = ?", daysAgo, id);
        }
    }

    private Map post(String path, Object body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, auth), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private Map call(HttpMethod method, String suffix, Object body) {
        var resp = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items" + suffix), method,
                new HttpEntity<>(body, auth), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private List<Map> list(String query) {
        ResponseEntity<List> resp = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items" + query),
                HttpMethod.GET, new HttpEntity<>(auth), List.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private HttpStatus status(String query) {
        return HttpStatus.valueOf(rest.exchange(url("/api/v2/projects/" + projectId + "/work-items" + query),
                HttpMethod.GET, new HttpEntity<>(auth), String.class).getStatusCode().value());
    }
}
