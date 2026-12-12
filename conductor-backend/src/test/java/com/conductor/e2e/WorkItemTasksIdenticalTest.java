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

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * TP-52: saving a task list identical to the stored one stores nothing and leaves the Work Item's updated_at
 * alone. "Identical" is the parsed JSON tree (the column is jsonb, so key order and whitespace are not stored);
 * the response is the same 200 {"message":"saved"} a real save returns.
 */
class WorkItemTasksIdenticalTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String projectId;
    String workItemId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                java.util.Map.of("email", "admin-" + tag + "@tasks-same.test", "password", "conductor"), java.util.Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) rest.exchange(url("/api/v1/projects"), HttpMethod.POST,
                new HttpEntity<>(java.util.Map.of("name", "Tasks " + tag, "description", "t"), admin), java.util.Map.class)
                .getBody().get("id");
        workItemId = (String) rest.exchange(url("/api/v2/projects/" + projectId + "/work-items"), HttpMethod.POST,
                new HttpEntity<>(java.util.Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING"), admin),
                java.util.Map.class).getBody().get("id");
    }

    private String tasksUrl() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/tasks";
    }

    @SuppressWarnings("unchecked")
    private java.util.Map<String, Object> put(String rawJson) {
        var resp = rest.exchange(url(tasksUrl()), HttpMethod.PUT, new HttpEntity<>(rawJson, admin), java.util.Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.OK);
        return resp.getBody();
    }

    private Object updatedAt() {
        return jdbc.queryForObject("SELECT updated_at FROM work_items WHERE id = ?", Object.class, workItemId);
    }

    private String stored() {
        return jdbc.queryForObject("SELECT work_item_tasks::text FROM work_items WHERE id = ?", String.class, workItemId);
    }

    @Test
    void anIdenticalListStoresNothingAndLeavesUpdatedAtUnchanged() {
        String list = "{\"schema\":3,\"tasks\":[{\"id\":\"T1\",\"title\":\"a\",\"status\":\"PENDING\"}]}";
        assertThat(put(list)).containsEntry("message", "saved");
        Object before = updatedAt();

        var again = put(list);

        assertThat(again).as("same status and shape as a real save").containsEntry("message", "saved");
        assertThat(updatedAt()).isEqualTo(before);
    }

    @Test
    void aListThatDiffersOnlyInKeyOrderOrWhitespaceIsIdentical() {
        put("{\"schema\":3,\"tasks\":[{\"id\":\"T1\",\"title\":\"a\",\"status\":\"PENDING\"}]}");
        Object before = updatedAt();

        put("{ \"tasks\" : [ { \"status\":\"PENDING\", \"title\":\"a\", \"id\":\"T1\" } ],\n \"schema\": 3 }");

        assertThat(updatedAt()).isEqualTo(before);
    }

    @Test
    void aChangedListIsStoredAndMovesUpdatedAt() {
        put("{\"schema\":3,\"tasks\":[{\"id\":\"T1\",\"status\":\"PENDING\"}]}");
        Object before = updatedAt();

        put("{\"schema\":3,\"tasks\":[{\"id\":\"T1\",\"status\":\"COMPLETED\"}]}");

        assertThat(updatedAt()).isNotEqualTo(before);
        assertThat(stored()).contains("COMPLETED");
    }
}
