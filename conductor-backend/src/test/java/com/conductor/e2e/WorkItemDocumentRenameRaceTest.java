package com.conductor.e2e;

import com.conductor.entity.WorkItem;
import com.conductor.repository.WorkItemRepository;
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
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-167: a write that waited for another one must not put back what it read before the wait. Each test holds the
 * row's lock until Postgres reports the rename waiting on it, commits a change, and checks that the change survives.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class WorkItemDocumentRenameRaceTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager txManager;
    @Autowired WorkItemRepository workItems;

    HttpHeaders admin;
    String projectId;
    String workItemId;
    String docId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@renamerace.test");
        projectId = (String) call(HttpMethod.POST, "/api/v1/projects",
                Map.of("name", "Race " + tag, "description", "t")).getBody().get("id");
        workItemId = (String) call(HttpMethod.POST, "/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).getBody().get("id");
        docId = (String) call(HttpMethod.PUT, docs() + "/notes.md",
                Map.of("content", "first\n", "contentType", "text/markdown")).getBody().get("id");
    }

    @Test
    void aRenameThatWaitedForASaveKeepsTheSavedText() throws Exception {
        ResponseEntity<Map> renamed = renameWhileLocked(
                "UPDATE documents SET content_hash = 'saved-hash', storage_path = 'saved/path' WHERE id = ?");

        assertThat(renamed.getStatusCode()).isEqualTo(HttpStatus.OK);
        Map<String, Object> row = row();
        assertThat(row.get("filename")).isEqualTo("renamed.md");
        assertThat(row.get("content_hash")).isEqualTo("saved-hash");
        assertThat(row.get("storage_path")).isEqualTo("saved/path");
    }

    @Test
    void aRenameThatWaitedForADeleteIs404AndTheDocumentStaysInTheTrash() throws Exception {
        ResponseEntity<Map> renamed = renameWhileLocked("UPDATE documents SET deleted_at = now() WHERE id = ?");

        assertThat(renamed.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(row().get("deleted_at")).isNotNull();
        assertThat(row().get("filename")).isEqualTo("notes.md");
    }

    @Test
    void aRenameThatWaitedForAnotherRenameRemembersTheNameInBetween() throws Exception {
        renameWhileLocked("UPDATE documents SET filename = 'middle.md' WHERE id = ?");

        assertThat(jdbc.queryForList("SELECT filename FROM document_past_filenames WHERE document_id = ?",
                String.class, docId)).containsExactly("middle.md");
    }

    /** An agent's status or priority change that overlaps a person's edit must not put the old title or text back. */
    @Test
    void savingOneFieldOfAWorkItemLeavesAnotherWritersFieldsAlone() {
        new TransactionTemplate(txManager).executeWithoutResult(outer -> {
            WorkItem read = workItems.findById(workItemId).orElseThrow();
            TransactionTemplate other = new TransactionTemplate(txManager);
            other.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            other.executeWithoutResult(s -> jdbc.update(
                    "UPDATE work_items SET title = 'New title', description = 'typed by a person' WHERE id = ?", workItemId));
            read.setPriority(1);
            workItems.save(read);
        });
        assertThat(jdbc.queryForObject("SELECT updated_at > created_at FROM work_items WHERE id = ?", Boolean.class,
                workItemId)).as("the change still moves updated_at").isTrue();

        Map<String, Object> row = jdbc.queryForMap(
                "SELECT title, description, priority FROM work_items WHERE id = ?", workItemId);
        assertThat(row.get("title")).isEqualTo("New title");
        assertThat(row.get("description")).isEqualTo("typed by a person");
        assertThat(((Number) row.get("priority")).intValue()).isEqualTo(1);
    }

    /** Runs {@code change} in a transaction that already holds the row, once the rename is waiting for it. */
    private ResponseEntity<Map> renameWhileLocked(String change) throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<ResponseEntity<Map>> rename = new TransactionTemplate(txManager).execute(holder -> {
                jdbc.queryForMap("SELECT id FROM documents WHERE id = ? FOR UPDATE", docId);
                int holderPid = jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class);
                Future<ResponseEntity<Map>> started = pool.submit(
                        () -> call(HttpMethod.POST, docs() + "/" + docId + "/rename", Map.of("filename", "renamed.md")));
                awaitBlockedBy(holderPid);
                jdbc.update(change, docId);
                return started;
            });
            return rename.get(20, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
    }

    private void awaitBlockedBy(int holderPid) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject(
                    "SELECT count(*) FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))", Integer.class, holderPid);
            if (waiting != null && waiting > 0) {
                return;
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }
        throw new AssertionError("the rename never waited for the row lock");
    }

    private Map<String, Object> row() {
        return jdbc.queryForMap(
                "SELECT filename, content_hash, storage_path, deleted_at FROM documents WHERE id = ?", docId);
    }

    private String docs() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents";
    }

    private ResponseEntity<Map> call(HttpMethod method, String path, Object body) {
        return rest.exchange(url(path), method, new HttpEntity<>(body, admin), Map.class);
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
