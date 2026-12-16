package com.conductor.e2e;

import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-178 (AC-P0-8.1, AC-P0-8.2): an edited title is trimmed and comes back from the list; a blank one is a 400. */
class WorkItemTitleEditE2ETest extends AbstractE2ETest {

    private HttpHeaders auth;
    private String itemsUrl;
    private String itemId;

    @BeforeEach
    void setUp() {
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "e2e-title-edit@example.com", "password", "conductor"), Map.class);
        assertThat(login.getStatusCode()).isEqualTo(HttpStatus.OK);
        auth = new HttpHeaders();
        auth.setBearerAuth((String) login.getBody().get("accessToken"));
        auth.setContentType(MediaType.APPLICATION_JSON);

        var project = rest.exchange(url("/api/v1/projects"), HttpMethod.POST,
                new HttpEntity<>(Map.of("name", "Title E2E", "description", "test"), auth), Map.class);
        assertThat(project.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        itemsUrl = url("/api/v2/projects/" + project.getBody().get("id") + "/work-items");

        var created = rest.exchange(itemsUrl, HttpMethod.POST,
                new HttpEntity<>(Map.of("title", "Old title", "type", "PRD", "workflow", "ENGINEERING"), auth), Map.class);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        itemId = (String) created.getBody().get("id");
    }

    @SuppressWarnings("unchecked")
    private ResponseEntity<Map> patchTitle(String title) {
        return rest.exchange(itemsUrl + "/" + itemId, HttpMethod.PATCH,
                new HttpEntity<>(Map.of("title", title), auth), Map.class);
    }

    @SuppressWarnings("unchecked")
    private String titleFromGet() {
        return (String) rest.exchange(itemsUrl + "/" + itemId, HttpMethod.GET, new HttpEntity<>(auth), Map.class)
                .getBody().get("title");
    }

    @SuppressWarnings("unchecked")
    private List<String> listTitles() {
        ResponseEntity<List> response = rest.exchange(itemsUrl, HttpMethod.GET, new HttpEntity<>(auth), List.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        return ((List<Map<String, Object>>) response.getBody()).stream()
                .filter(m -> itemId.equals(m.get("id"))).map(m -> (String) m.get("title")).toList();
    }

    @Test
    void anEditedTitleIsTrimmedAndShowsInTheItemAndTheList() {
        var response = patchTitle("  New title  ");
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody().get("title")).isEqualTo("New title");
        assertThat(titleFromGet()).isEqualTo("New title");
        assertThat(listTitles()).containsExactly("New title");
    }

    @Test
    void aBlankTitleIs400AndTheOldTitleIsKept() {
        for (String blank : new String[] {"", "   "}) {
            var response = patchTitle(blank);
            assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
            assertThat(String.valueOf(response.getBody().get("detail"))).contains("A title is required");
        }
        assertThat(titleFromGet()).isEqualTo("Old title");
        assertThat(listTitles()).containsExactly("Old title");
    }
}
