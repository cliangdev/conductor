package com.conductor.agent.tool;

import com.conductor.support.AbstractE2ETest;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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
 * The in-app {@code write_document} / {@code read_document} tools run for real against the real
 * {@code DocumentService} and Postgres (AC-P0-3.9): an overwrite needs the hash the agent read, and every refusal
 * leaves the stored row exactly as it was.
 */
class AgentWriteDocumentToolE2ETest extends AbstractE2ETest {

    @Autowired CommentToolProvider provider;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper mapper;

    String projectId;
    String workItemId;
    ToolInvocationContext ctx;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@agent-write-tool.test", "password", "conductor"), Map.class);
        HttpHeaders admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) post(admin, "/api/v1/projects", Map.of("name", "Tool " + tag, "description", "t")).get("id");
        workItemId = (String) post(admin, "/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        ctx = new ToolInvocationContext(projectId, null, "run-" + tag);
    }

    @Test
    void writeNeedsTheHashItReadToOverwriteAndEveryRefusalChangesNothing() throws Exception {
        // (a) a new document needs no hash
        ToolResult created = write("plan.md", "v1", null);
        assertThat(created.ok()).as(created.payload()).isTrue();
        assertThat(mapper.readTree(created.payload()).get("created").asBoolean()).isTrue();

        // (b) overwriting it without a hash: read-first message, row untouched
        Map<String, Object> afterCreate = row("plan.md");
        ToolResult noHash = write("plan.md", "v2", null);
        assertThat(noHash.ok()).isFalse();
        assertThat(noHash.payload()).isEqualTo(CommentToolProvider.READ_FIRST_MESSAGE);
        assertThat(row("plan.md")).isEqualTo(afterCreate);

        // (c) read it, then write with the hash it returned
        ToolResult read = tool("read_document").invoke(Map.of("issueId", workItemId, "filename", "plan.md"), ctx);
        assertThat(read.ok()).as(read.payload()).isTrue();
        String hash = mapper.readTree(read.payload()).get("contentHash").asText();
        ToolResult saved = write("plan.md", "v2", hash);
        assertThat(saved.ok()).as(saved.payload()).isTrue();
        Map<String, Object> afterSave = row("plan.md");
        assertThat(afterSave).isNotEqualTo(afterCreate);
        assertThat(content("plan.md")).isEqualTo("v2");

        // (d) the old hash is now stale: conflict message, row untouched
        ToolResult stale = write("plan.md", "v3", hash);
        assertThat(stale.ok()).isFalse();
        assertThat(stale.payload()).isEqualTo(CommentToolProvider.CONFLICT_MESSAGE);
        assertThat(row("plan.md")).isEqualTo(afterSave);

        // (e) a hash for a document that does not exist: the gone message, nothing created
        ToolResult gone = write("never.md", "x", hash);
        assertThat(gone.ok()).isFalse();
        assertThat(gone.payload()).isEqualTo(CommentToolProvider.DOCUMENT_GONE_MESSAGE);
        assertThat(jdbc.queryForList("SELECT 1 FROM documents WHERE work_item_id = ? AND filename = ?",
                workItemId, "never.md")).isEmpty();
    }

    private ToolResult write(String filename, String content, String baseHash) {
        Map<String, Object> args = new HashMap<>(Map.of("issueId", workItemId, "filename", filename, "content", content));
        if (baseHash != null) args.put("baseContentHash", baseHash);
        return tool("write_document").invoke(args, ctx);
    }

    private AgentTool tool(String name) {
        return provider.resolve(projectId, "comment:" + name).orElseThrow();
    }

    private Map<String, Object> row(String filename) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM documents WHERE work_item_id = ? AND filename = ?", workItemId, filename);
        assertThat(rows).hasSize(1);
        return rows.get(0);
    }

    private String content(String filename) throws Exception {
        JsonNode read = mapper.readTree(tool("read_document")
                .invoke(Map.of("issueId", workItemId, "filename", filename), ctx).payload());
        return read.get("content").asText();
    }

    private Map<String, Object> post(HttpHeaders headers, String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, headers), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }
}
