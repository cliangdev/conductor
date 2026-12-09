package com.conductor.workflow.migration;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.configuration.FluentConfiguration;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * V210: built-in lifecycle Workflows (ENGINEERING, TASK, MARKETING, MARKETING_CHANGES, CREATORS) gain a
 * `properties` list declaring which built-in Work Item properties their items carry. It matches on
 * `name = slug` and a missing `properties` key only, with no seeded-state guard, so a customised built-in that kept
 * its name also received the seeded list (change it back in the Workflow editor's Properties checkboxes). Other
 * names and rows that already declare `properties` are untouched. A private container is migrated to V209, rows are
 * inserted in the pre-V210 shape, then migrated to latest.
 */
class V210DeclareWorkflowPropertiesMigrationTest {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:18-alpine");

    @BeforeAll
    static void start() {
        POSTGRES.start();
    }

    @AfterAll
    static void stop() {
        POSTGRES.stop();
    }

    @Test
    void declaresPropertiesOnSeededBuiltInsOnly() throws Exception {
        String url = POSTGRES.getJdbcUrl();
        flyway(url).target("209").load().migrate();
        try (Connection c = DriverManager.getConnection(url, POSTGRES.getUsername(), POSTGRES.getPassword())) {
            String project = insertProject(c);
            String task = insertWorkflow(c, project, "TASK", "TASK", "Task", null);
            String creators = insertWorkflow(c, project, "CREATORS", "CREATORS", "Partner", null);
            String customised = insertWorkflow(c, insertProject(c), "Custom", "TASK", "Task", null);
            String custom = insertWorkflow(c, project, "MY_FLOW", "MY_FLOW", "Thing", null);
            String own = insertWorkflow(c, project, "ENGINEERING", "ENGINEERING", "Issue", null, "[\"parent\"]");

            flyway(url).load().migrate();

            assertThat(props(c, "workflow_definitions", task)).isEqualTo("[\"priority\", \"milestone\", \"parent\", \"dependencies\"]");
            assertThat(props(c, "workflow_definition_versions", task)).isEqualTo("[\"priority\", \"milestone\", \"parent\", \"dependencies\"]");
            assertThat(props(c, "workflow_definitions", creators)).isEqualTo("[]");
            assertThat(props(c, "workflow_definition_versions", creators)).isEqualTo("[]");
            assertThat(props(c, "workflow_definitions", customised)).isNull();
            assertThat(props(c, "workflow_definitions", custom)).isNull();
            assertThat(props(c, "workflow_definitions", own)).isEqualTo("[\"parent\"]");
            assertThat(props(c, "workflow_definition_versions", own)).isEqualTo("[\"parent\"]");
        }
        // Replay-safe: running the migrations again changes nothing.
        flyway(url).load().migrate();
    }

    @Test
    void isANoOpWithZeroProjects() throws Exception {
        PostgreSQLContainer<?> empty = new PostgreSQLContainer<>("postgres:18-alpine");
        empty.start();
        try {
            Flyway.configure().dataSource(empty.getJdbcUrl(), empty.getUsername(), empty.getPassword()).load().migrate();
        } finally {
            empty.stop();
        }
    }

    private static FluentConfiguration flyway(String url) {
        return Flyway.configure().dataSource(url, POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static String insertProject(Connection c) throws SQLException {
        String userId = UUID.randomUUID().toString();
        String projectId = UUID.randomUUID().toString();
        try (PreparedStatement p = c.prepareStatement("INSERT INTO users (id, firebase_uid, email) VALUES (?, ?, ?)")) {
            p.setString(1, userId);
            p.setString(2, "uid-" + userId);
            p.setString(3, userId + "@example.com");
            p.executeUpdate();
        }
        try (PreparedStatement p = c.prepareStatement(
                "INSERT INTO projects (id, name, key, created_by) VALUES (?, 'P', ?, ?)")) {
            p.setString(1, projectId);
            p.setString(2, projectId.substring(0, 8));
            p.setString(3, userId);
            p.executeUpdate();
        }
        return projectId;
    }

    /** Returns the header id; the snapshot is found by workflow_definition_id. */
    private static String insertWorkflow(Connection c, String project, String name, String slug, String noun,
                                         String description) throws SQLException {
        return insertWorkflow(c, project, name, slug, noun, description, null);
    }

    private static String insertWorkflow(Connection c, String project, String name, String slug, String noun,
                                         String description, String properties) throws SQLException {
        String id = UUID.randomUUID().toString();
        String json = "{\"schemaVersion\":1,\"id\":\"%s\",\"area\":\"MARKETING\",\"version\":1,\"state\":\"PUBLISHED\",\"noun\":\"%s\"%s}"
                .formatted(slug, noun, (description == null ? "" : ",\"description\":\"" + description + "\"")
                        + (properties == null ? "" : ",\"properties\":" + properties));
        try (PreparedStatement p = c.prepareStatement("""
                INSERT INTO workflow_definitions
                    (id, project_id, name, enabled, definition, version, state, area, schema_version, sidebar_enabled)
                VALUES (?, ?, ?, true, ?::jsonb, 1, 'PUBLISHED', 'MARKETING', 1, true)
                """)) {
            p.setString(1, id);
            p.setString(2, project);
            p.setString(3, name);
            p.setString(4, json);
            p.executeUpdate();
        }
        try (PreparedStatement p = c.prepareStatement("""
                INSERT INTO workflow_definition_versions (id, workflow_definition_id, version, definition, schema_version, published_at)
                VALUES (?, ?, 1, ?::jsonb, 1, NOW())
                """)) {
            p.setString(1, UUID.randomUUID().toString());
            p.setString(2, id);
            p.setString(3, json);
            p.executeUpdate();
        }
        return id;
    }

    private static String props(Connection c, String table, String id) throws SQLException {
        String key = table.equals("workflow_definition_versions") ? "workflow_definition_id" : "id";
        return query(c, "SELECT definition -> 'properties' FROM " + table + " WHERE " + key + " = '" + id + "'");
    }

    private static String query(Connection c, String sql) throws SQLException {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            return rs.next() ? rs.getString(1) : null;
        }
    }
}
