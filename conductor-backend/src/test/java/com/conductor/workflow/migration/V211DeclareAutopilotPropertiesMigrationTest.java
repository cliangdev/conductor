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
 * V211: workspaces holding the MARKETING_AUTOPILOT Workflow as installed (definition id MARKETING_AUTOPILOT under any row name, noun "Post", no
 * `properties` key) get the example's `["schedule"]`. The row name is not matched (installs keep the name they were created with), but a changed noun or an existing declaration is
 * left alone. A private container is migrated to V210, rows are inserted, then migrated to latest.
 */
class V211DeclareAutopilotPropertiesMigrationTest {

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
    void declaresPropertiesOnInstalledAutopilotOnly() throws Exception {
        String url = POSTGRES.getJdbcUrl();
        flyway(url).target("210").load().migrate();
        try (Connection c = DriverManager.getConnection(url, POSTGRES.getUsername(), POSTGRES.getPassword())) {
            String project = insertProject(c);
            String autopilot = insertWorkflow(c, project, "MARKETING_AUTOPILOT", "MARKETING_AUTOPILOT", "Post", null);
            String renouned = insertWorkflow(c, insertProject(c), "MARKETING_AUTOPILOT", "MARKETING_AUTOPILOT", "Item", null);
            String renamed = insertWorkflow(c, insertProject(c), "Weekly autopilot", "MARKETING_AUTOPILOT", "Post", null);
            String own = insertWorkflow(c, insertProject(c), "MARKETING_AUTOPILOT", "MARKETING_AUTOPILOT", "Post", null, "[\"priority\"]");

            flyway(url).load().migrate();

            assertThat(props(c, "workflow_definitions", autopilot)).isEqualTo("[\"schedule\"]");
            assertThat(props(c, "workflow_definition_versions", autopilot)).isEqualTo("[\"schedule\"]");
            assertThat(props(c, "workflow_definitions", renouned)).isNull();
            assertThat(props(c, "workflow_definition_versions", renouned)).isNull();
            assertThat(props(c, "workflow_definitions", renamed)).isEqualTo("[\"schedule\"]");
            assertThat(props(c, "workflow_definition_versions", renamed)).isEqualTo("[\"schedule\"]");
            assertThat(props(c, "workflow_definitions", own)).isEqualTo("[\"priority\"]");
            assertThat(props(c, "workflow_definition_versions", own)).isEqualTo("[\"priority\"]");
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
