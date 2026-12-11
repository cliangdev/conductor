package com.conductor.e2e;

import com.conductor.repository.DocumentRepository;
import com.conductor.service.DocumentContent;
import com.conductor.support.AbstractE2ETest;
import com.conductor.support.StorageTransactionProbe;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-127: a retried edit is applied once. Over HTTP against real Postgres, as the MCP tool calls it.
 * TP-28 (retry after success), TP-29 (duplicate while the first runs), TP-30 (key reused with other edits),
 * TP-31 (another user's key), TP-300 (migration and the 100-per-edit purge).
 */
class DocumentEditIdempotencyTest extends AbstractE2ETest {

    private static final String V0 = "# Plan\n\nIntro paragraph.\n\nShipping date is March.\n\nClosing paragraph.";
    private static final String NAME = "spec.md";

    @Autowired JdbcTemplate jdbc;
    @Autowired DocumentRepository documentRepository;
    @Autowired PlatformTransactionManager transactionManager;
    @Autowired ApplicationContext context;

    HttpHeaders admin;
    HttpHeaders editor;
    String projectId;
    String workItemId;
    String documentId;
    String h0 = DocumentContent.sha256Hex(V0);

    @BeforeEach
    @SuppressWarnings("rawtypes")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@edit-idem.test");
        String editorEmail = "editor-" + tag + "@edit-idem.test";
        editor = login(editorEmail);
        projectId = (String) post("/api/v1/projects", Map.of("name", "Idem " + tag, "description", "t"), admin).get("id");
        var invite = post("/api/v1/projects/" + projectId + "/invites",
                Map.of("email", editorEmail, "role", "CREATOR"), admin);
        rest.exchange(url("/api/v1/invites/" + invite.get("token") + "/accept"), HttpMethod.POST,
                new HttpEntity<>(Map.of(), editor), Map.class);
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING"), admin).get("id");
        documentId = (String) rest.exchange(docUrl(), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", V0, "contentType", "text/markdown"), admin), Map.class)
                .getBody().get("id");
    }

    /** TP-28 */
    @Test
    @SuppressWarnings("rawtypes")
    void aRetryWithTheSameKeyReturnsTheFirstResultAndTheReplacementExistsOnce() {
        String key = newKey();
        ResponseEntity<Map> first = patch(admin, h0, key, e("March", "April"));
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        var afterFirst = snapshot();

        try (var probe = StorageTransactionProbe.install(context)) {
            ResponseEntity<Map> retry = patch(admin, h0, key, e("March", "April")); // old base hash: the first call moved it
            assertThat(retry.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(retry.getBody()).isEqualTo(first.getBody());
            assertThat(probe.calls()).as("a replay does no storage I/O").isEmpty();
        }

        String expected = V0.replace("March", "April");
        assertThat(first.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
        assertThat(stored()).isEqualTo(expected);
        assertThat(snapshot()).as("the retry wrote nothing").isEqualTo(afterFirst);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE document_id = ?", Integer.class,
                documentId)).isEqualTo(1);
    }

    /** TP-29 */
    @Test
    @SuppressWarnings("rawtypes")
    void aDuplicateArrivingWhileTheFirstIsRunningWaitsForTheLockAndReturnsTheFirstResult() throws Exception {
        String key = newKey();
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            // Someone holds the document's row lock, so both duplicates get past the key lookup and queue behind it.
            Future<?> holder = pool.submit(() -> new TransactionTemplate(transactionManager).executeWithoutResult(s -> {
                documentRepository.findForUpdateByWorkItemIdAndFilename(workItemId, NAME);
                locked.countDown();
                waitFor(release);
            }));
            assertThat(locked.await(30, TimeUnit.SECONDS)).isTrue();
            Future<ResponseEntity<Map>> a = pool.submit(() -> patch(admin, h0, key, e("March", "April")));
            Future<ResponseEntity<Map>> b = pool.submit(() -> patch(admin, h0, key, e("March", "April")));
            org.awaitility.Awaitility.await().atMost(Duration.ofSeconds(30)).until(() -> jdbc.queryForObject(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%for no key update%'",
                    Integer.class) >= 2);
            release.countDown();
            holder.get(30, TimeUnit.SECONDS);

            ResponseEntity<Map> ra = a.get(60, TimeUnit.SECONDS);
            ResponseEntity<Map> rb = b.get(60, TimeUnit.SECONDS);
            assertThat(ra.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(rb.getStatusCode()).as(String.valueOf(rb.getBody())).isEqualTo(HttpStatus.OK);
            assertThat(ra.getBody()).isEqualTo(rb.getBody());
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(stored()).isEqualTo(V0.replace("March", "April"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE document_id = ?", Integer.class,
                documentId)).isEqualTo(1);
    }

    /**
     * A committed version is never deleted by a save. Sequence: B (a duplicate) reads the row and stops before its
     * upload; A commits object X; C commits object Y; B then takes the lock, finds A's key and replays. B's rolled
     * back save must not remove X, even though the row now points at Y.
     */
    @Test
    @SuppressWarnings("rawtypes")
    void aReplayedDuplicateNeverDeletesTheVersionTheFirstCallCommitted() throws Exception {
        String key = newKey();
        String afterA = V0.replace("March", "April");
        java.nio.file.Path x = java.nio.file.Paths.get(System.getProperty("java.io.tmpdir"), "conductor-test-storage",
                projectId + "/issues/" + workItemId + "/" + documentId + "/" + DocumentContent.sha256Hex(afterA));
        var documentService = org.springframework.test.util.AopTestUtils.<com.conductor.service.DocumentService>getUltimateTargetObject(
                context.getBean(com.conductor.service.DocumentService.class));
        com.conductor.service.StorageService real = (com.conductor.service.StorageService)
                org.springframework.test.util.ReflectionTestUtils.getField(documentService, "gcpStorageService");
        CountDownLatch blocked = new CountDownLatch(1);
        CountDownLatch go = new CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean first = new java.util.concurrent.atomic.AtomicBoolean(true);
        com.conductor.service.StorageService gated = (com.conductor.service.StorageService) java.lang.reflect.Proxy
                .newProxyInstance(com.conductor.service.StorageService.class.getClassLoader(),
                        new Class<?>[] {com.conductor.service.StorageService.class}, (proxy, method, args) -> {
                            if (method.getName().equals("uploadIfAbsent") && first.getAndSet(false)) {
                                blocked.countDown();
                                waitFor(go);
                            }
                            try {
                                return method.invoke(real, args);
                            } catch (java.lang.reflect.InvocationTargetException e) {
                                throw e.getCause();
                            }
                        });
        ExecutorService pool = Executors.newSingleThreadExecutor();
        org.springframework.test.util.ReflectionTestUtils.setField(documentService, "gcpStorageService", gated);
        try {
            Future<ResponseEntity<Map>> b = pool.submit(() -> patch(admin, h0, key, e("March", "April")));
            assertThat(blocked.await(30, TimeUnit.SECONDS)).isTrue();

            ResponseEntity<Map> a = patch(admin, h0, key, e("March", "April")); // commits X
            assertThat(a.getStatusCode()).isEqualTo(HttpStatus.OK);
            ResponseEntity<Map> c = patch(admin, (String) a.getBody().get("contentHash"), newKey(),
                    e("Intro", "Opening")); // commits Y
            assertThat(c.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(x).exists();

            go.countDown();
            ResponseEntity<Map> replay = b.get(60, TimeUnit.SECONDS);
            assertThat(replay.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(replay.getBody()).isEqualTo(a.getBody());
        } finally {
            go.countDown();
            pool.shutdownNow();
            org.springframework.test.util.ReflectionTestUtils.setField(documentService, "gcpStorageService", real);
        }
        assertThat(x).as("the version A committed is still in storage").exists();
    }

    /** TP-30 */
    @Test
    @SuppressWarnings("rawtypes")
    void aKeyReusedWithDifferentEditsIs422AndNothingIsSaved() {
        String key = newKey();
        assertThat(patch(admin, h0, key, e("March", "April")).getStatusCode()).isEqualTo(HttpStatus.OK);
        var before = snapshot();

        ResponseEntity<Map> otherEdit = patch(admin, h0, key, e("Intro", "Opening"));
        String h1 = DocumentContent.sha256Hex(V0.replace("March", "April"));
        ResponseEntity<Map> otherEditCurrentBase = patch(admin, h1, key, e("Intro", "Opening"));
        ResponseEntity<Map> otherBaseSameEdit = patch(admin, h1, key, e("March", "April"));

        assertThat(otherEdit.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(otherEditCurrentBase.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(otherBaseSameEdit.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(otherEdit.getBody().toString()).doesNotContain("Opening").doesNotContain("Intro");
        assertThat(snapshot()).isEqualTo(before);
        assertThat(stored()).isEqualTo(V0.replace("March", "April"));
    }

    /** TP-31 */
    @Test
    @SuppressWarnings("rawtypes")
    void anotherUsersKeyOnTheSameDocumentIsNotReplayedToThem() {
        String key = newKey();
        ResponseEntity<Map> mine = patch(admin, h0, key, e("March", "April"));
        assertThat(mine.getStatusCode()).isEqualTo(HttpStatus.OK);
        String h1 = (String) mine.getBody().get("contentHash");

        ResponseEntity<Map> theirs = patch(editor, h1, key, e("Intro", "Opening"));

        assertThat(theirs.getStatusCode()).as(String.valueOf(theirs.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(theirs.getBody().get("contentHash")).isNotEqualTo(h1);
        assertThat(theirs.getBody().get("changes").toString()).contains("Opening");
        assertThat(stored()).isEqualTo(V0.replace("March", "April").replace("Intro", "Opening"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE document_id = ?", Integer.class,
                documentId)).isEqualTo(2);

        // and the same user's stale request under the key they never used is a plain 409, not someone's replay
        ResponseEntity<Map> stale = patch(editor, h0, newKey(), e("March", "May"));
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aRefusedEditStoresNoKeySoTheSameKeyWorksOnceTheRequestIsFixed() {
        String key = newKey();
        patch(admin, h0, newKey(), e("March", "April")); // moves the document on
        ResponseEntity<Map> stale = patch(admin, h0, key, e("Intro", "Opening"));
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE idempotency_key = ?",
                Integer.class, key)).isZero();

        String h1 = DocumentContent.sha256Hex(V0.replace("March", "April"));
        assertThat(patch(admin, h1, key, e("Intro", "Opening")).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void aMalformedKeyIs400AndNothingIsSaved() {
        var before = snapshot();
        for (String bad : List.of("short", "has spaces in it 123456", "x".repeat(129), "semi;colon-0123456789")) {
            assertThat(patch(admin, h0, bad, e("March", "April")).getStatusCode()).as(bad)
                    .isEqualTo(HttpStatus.BAD_REQUEST);
        }
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    @SuppressWarnings("rawtypes")
    void anEditWithoutAKeyStillWorks() {
        assertThat(patch(admin, h0, null, e("March", "April")).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE document_id = ?", Integer.class,
                documentId)).isZero();
    }

    @Test
    @SuppressWarnings("rawtypes")
    void anExpiredKeyIsNoLongerReplayedAndItsKeyCanBeUsedAgain() {
        String key = newKey();
        assertThat(patch(admin, h0, key, e("March", "April")).getStatusCode()).isEqualTo(HttpStatus.OK);
        jdbc.update("UPDATE document_edit_keys SET expires_at = now() - interval '1 minute' WHERE idempotency_key = ?",
                key);
        String h1 = DocumentContent.sha256Hex(V0.replace("March", "April"));

        ResponseEntity<Map> again = patch(admin, h1, key, e("Intro", "Opening"));

        assertThat(again.getStatusCode()).as(String.valueOf(again.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(stored()).contains("Opening");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE idempotency_key = ?",
                Integer.class, key)).isEqualTo(1);
    }

    /** TP-300: the table exists (Flyway ran on a database with documents) and each edit purges at most 100 expired keys. */
    @Test
    @SuppressWarnings("rawtypes")
    void eachEditRemovesAtMostOneHundredExpiredKeysAnywhere() {
        String otherDoc = documentId;
        for (int i = 0; i < 150; i++) {
            jdbc.update("INSERT INTO document_edit_keys (id, document_id, user_id, idempotency_key, request_fingerprint, "
                    + "response, created_at, expires_at) VALUES (?, ?, 'someone', ?, 'f', '{}', now() - interval '2 days', "
                    + "now() - interval '1 day' + (? * interval '1 second'))",
                    UUID.randomUUID().toString(), otherDoc, "expired-key-" + i + "-0000000000", i);
        }
        assertThat(expiredKeys()).isEqualTo(150);

        ResponseEntity<Map> first = patch(admin, h0, newKey(), e("March", "April"));
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(expiredKeys()).as("100 of 150 removed by the first edit").isEqualTo(50);

        ResponseEntity<Map> second = patch(admin, (String) first.getBody().get("contentHash"), newKey(),
                e("April", "May"));
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(expiredKeys()).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE document_id = ? AND expires_at > now()",
                Integer.class, documentId)).as("live keys are kept").isEqualTo(2);
    }

    private int expiredKeys() {
        return jdbc.queryForObject("SELECT count(*) FROM document_edit_keys WHERE document_id = ? AND expires_at < now()",
                Integer.class, documentId);
    }

    // ---------------------------------------------------------------------------------------------------

    private static void waitFor(CountDownLatch latch) {
        try {
            latch.await(60, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static String newKey() {
        return UUID.randomUUID().toString();
    }

    private static Map<String, Object> e(String oldText, String newText) {
        return Map.of("oldText", oldText, "newText", newText);
    }

    private String docUrl() {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + NAME);
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> patch(HttpHeaders who, String base, String key, Map<String, Object> edit) {
        Map<String, Object> body = new HashMap<>();
        body.put("baseContentHash", base);
        body.put("edits", List.of(edit));
        if (key != null) {
            body.put("idempotencyKey", key);
        }
        return rest.exchange(docUrl(), HttpMethod.PATCH, new HttpEntity<>(body, who), Map.class);
    }

    private String stored() {
        return com.conductor.support.StoredDocuments.text(jdbc, "work_item_id = ? AND filename = ?", workItemId, NAME);
    }

    private List<Map<String, Object>> snapshot() {
        return new ArrayList<>(jdbc.queryForList("SELECT * FROM documents WHERE work_item_id = ? AND filename = ?",
                workItemId, NAME));
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private Map<String, Object> post(String path, Map<String, Object> body, HttpHeaders who) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, who), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }

    @SuppressWarnings("rawtypes")
    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth((String) login.getBody().get("accessToken"));
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
