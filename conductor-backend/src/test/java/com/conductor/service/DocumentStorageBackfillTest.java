package com.conductor.service;

import com.conductor.entity.Document;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.DocumentStorageBackfill.Result;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BiConsumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * COND-137: the document-storage backfill moves text still held in {@code documents.content} to hash-named
 * objects. Real Postgres; storage is an in-memory map so failures can be injected. Each test works in its own
 * project (the database is shared), and runs the backfill restricted to it.
 */
class DocumentStorageBackfillTest extends AbstractNoneWebIntegrationTest {

    @Autowired private DocumentRepository documentRepository;
    @Autowired private WorkItemRepository workItemRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private final Map<String, byte[]> objects = new ConcurrentHashMap<>();
    private final List<String> deleted = new ArrayList<>();
    private StorageService storage;
    private BiConsumer<String, byte[]> onUpload = (path, bytes) -> { };
    private BiConsumer<String, byte[]> uploadFailure = null;
    private java.util.function.UnaryOperator<byte[]> downloadTamper = b -> b;

    private Project project;
    private WorkItem workItem;

    @BeforeEach
    void setUp() {
        storage = mock(StorageService.class);
        doAnswer(inv -> {
            String path = inv.getArgument(0);
            byte[] bytes = inv.getArgument(1);
            if (uploadFailure != null) {
                uploadFailure.accept(path, bytes);
            }
            objects.putIfAbsent(path, bytes);
            onUpload.accept(path, bytes);
            return null;
        }).when(storage).uploadIfAbsent(anyString(), org.mockito.ArgumentMatchers.any(byte[].class), anyString());
        when(storage.download(anyString())).thenAnswer(inv -> downloadTamper.apply(objects.get(inv.<String>getArgument(0))));
        doAnswer(inv -> {
            deleted.add(inv.getArgument(0));
            objects.remove(inv.<String>getArgument(0));
            return null;
        }).when(storage).delete(anyString());

        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail(UUID.randomUUID() + "@backfill.test");
        user.setName("Backfill");
        user = userRepository.save(user);
        project = new Project();
        project.setName("Backfill");
        project.setKey("BF" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        project = projectRepository.save(project);
        workItem = new WorkItem();
        workItem.setProject(project);
        workItem.setType("PRD");
        workItem.setTitle("PRD");
        workItem.setCreatedBy(user);
        workItem.setWorkflow("ENGINEERING");
        workItem.setWorkflowVersion(1);
        workItem.setCurrentStatus("DRAFT");
        workItem.setSequenceNumber(1);
        workItem = workItemRepository.save(workItem);
    }

    private DocumentStorageBackfill backfill(int batch) {
        return new DocumentStorageBackfill(documentRepository, storage, transactionManager, true, false, batch,
                Duration.ofSeconds(20), System::nanoTime);
    }

    private String legacyRow(String filename, String text, String hash, String storagePath) {
        Document d = new Document();
        d.setWorkItem(workItem);
        d.setFilename(filename);
        d.setContent(text);
        d.setContentHash(hash);
        d.setStoragePath(storagePath);
        return documentRepository.save(d).getId();
    }

    private String path(String id, String text) {
        return project.getId() + "/issues/" + workItem.getId() + "/" + id + "/" + DocumentContent.sha256Hex(text);
    }

    private Map<String, Object> row(String id) {
        return jdbc.queryForMap("SELECT content, content_hash, storage_path FROM documents WHERE id = ?", id);
    }

    private void assertMoved(String id, String text) {
        Map<String, Object> r = row(id);
        assertThat(r.get("content")).isNull();
        assertThat(r.get("content_hash")).isEqualTo(DocumentContent.sha256Hex(text));
        assertThat(r.get("storage_path")).isEqualTo(path(id, text));
        assertThat(new String(objects.get(path(id, text)), StandardCharsets.UTF_8)).isEqualTo(text);
    }

    private void assertUntouched(String id, String text) {
        Map<String, Object> r = row(id);
        assertThat(r.get("content")).isEqualTo(text);
    }

    // ---- TP-137 ----

    @Test
    void movesABatchOfRowsToVerifiedHashNamedObjectsAndClearsContent() {
        String a = legacyRow("a.md", "alpha", null, null);
        String b = legacyRow("b.md", "beta", DocumentContent.sha256Hex("beta"), null);

        Result result = backfill(100).run(project.getId());

        assertThat(result).isEqualTo(new Result(2, 0, 0, 0));
        assertMoved(a, "alpha");
        assertMoved(b, "beta");
        // reads go through the same reader the API uses
        Document read = documentRepository.findById(a).orElseThrow();
        assertThat(new DocumentContentReader(storage).read(read)).isEqualTo("alpha");
    }

    @Test
    void aStaleStoredHashTakesTheTextsHashAndKeepsTheMutableLegacyObjectForRecovery() {
        String legacyPath = project.getId() + "/issues/" + workItem.getId() + "/mutable/spec.md";
        objects.put(legacyPath, "old".getBytes(StandardCharsets.UTF_8));
        String id = legacyRow("spec.md", "fresh text", "0".repeat(64), legacyPath);

        Result result = backfill(100).run(project.getId());

        assertThat(result.moved()).isEqualTo(1);
        assertMoved(id, "fresh text");
        assertThat(deleted).as("the row's hash disagreed with its text: the legacy object is kept").isEmpty();
    }

    @Test
    void aMutableLegacyObjectIsDeletedAfterCommitWhenTheStoredHashMatchesTheText() {
        String legacyPath = project.getId() + "/issues/" + workItem.getId() + "/mutable/spec.md";
        objects.put(legacyPath, "fresh text".getBytes(StandardCharsets.UTF_8));
        String id = legacyRow("spec.md", "fresh text", DocumentContent.sha256Hex("fresh text"), legacyPath);

        Result result = backfill(100).run(project.getId());

        assertThat(result.moved()).isEqualTo(1);
        assertMoved(id, "fresh text");
        assertThat(deleted).containsExactly(legacyPath);
    }

    // ---- TP-138 ----

    @Test
    void aRowEditedBetweenUploadAndCommitIsSkippedUntouched() {
        String id = legacyRow("a.md", "before", null, null);
        onUpload = (p, b) -> jdbc.update("UPDATE documents SET content = 'edited meanwhile' WHERE id = ?", id);

        Result result = backfill(100).run(project.getId());

        assertThat(result).isEqualTo(new Result(0, 1, 0, 1));
        Map<String, Object> r = row(id);
        assertThat(r.get("content")).isEqualTo("edited meanwhile");
        assertThat(r.get("storage_path")).isNull();
        assertThat(deleted).isEmpty();
    }

    @Test
    void aRowMovedByASaveMeanwhileIsSkipped() {
        String id = legacyRow("a.md", "before", null, null);
        onUpload = (p, b) -> jdbc.update(
                "UPDATE documents SET content = NULL, content_hash = 'abc', storage_path = 'x/abc' WHERE id = ?", id);

        Result result = backfill(100).run(project.getId());

        assertThat(result.skipped()).isEqualTo(1);
        assertThat(row(id).get("storage_path")).isEqualTo("x/abc");
    }

    @Test
    void aFailedUploadLeavesTheRowWithItsTextAndOthersStillMove() {
        String bad = legacyRow("bad.md", "bad text", null, null);
        String good = legacyRow("good.md", "good text", null, null);
        uploadFailure = (p, b) -> {
            if (p.contains("/" + bad + "/")) {
                throw new IllegalStateException("bucket unavailable");
            }
        };

        Result result = backfill(100).run(project.getId());

        assertThat(result).isEqualTo(new Result(1, 0, 1, 1));
        assertUntouched(bad, "bad text");
        assertThat(row(bad).get("storage_path")).isNull();
        assertMoved(good, "good text");
    }

    @Test
    void aHashMismatchOnVerifyLeavesTheRowWithItsText() {
        String id = legacyRow("a.md", "real text", null, null);
        downloadTamper = b -> "corrupted".getBytes(StandardCharsets.UTF_8);

        Result result = backfill(100).run(project.getId());

        assertThat(result).isEqualTo(new Result(0, 0, 1, 1));
        assertUntouched(id, "real text");
        assertThat(row(id).get("storage_path")).isNull();
    }

    // ---- TP-139 ----

    @Test
    void runningAgainAndRunningWithNothingLeftAreNoOps() {
        String id = legacyRow("a.md", "once", null, null);
        DocumentStorageBackfill job = backfill(100);

        assertThat(job.run(project.getId()).moved()).isEqualTo(1);
        Map<String, Object> afterFirst = row(id);
        Result second = job.run(project.getId());

        assertThat(second).isEqualTo(new Result(0, 0, 0, 0));
        assertThat(row(id)).isEqualTo(afterFirst);
    }

    @Test
    void aBatchIsBoundedAndSuccessiveRunsDrainTheRest() {
        for (int i = 0; i < 5; i++) {
            legacyRow("f" + i + ".md", "text " + i, null, null);
        }
        DocumentStorageBackfill job = backfill(2);

        assertThat(job.run(project.getId())).isEqualTo(new Result(2, 0, 0, 3));
        assertThat(job.run(project.getId())).isEqualTo(new Result(2, 0, 0, 1));
        assertThat(job.run(project.getId())).isEqualTo(new Result(1, 0, 0, 0));
    }

    @Test
    void aRunStopsStartingRowsOnceItsTimeBudgetIsSpent() {
        for (int i = 0; i < 4; i++) {
            legacyRow("f" + i + ".md", "text " + i, null, null);
        }
        AtomicLong now = new AtomicLong();
        // every clock read is 10s later: the run starts at 10s, so checks at 20s and 30s show 10s and 20s spent (under 25s), then 30s (over)
        DocumentStorageBackfill job = new DocumentStorageBackfill(documentRepository, storage, transactionManager,
                true, false, 100, Duration.ofSeconds(25), () -> now.addAndGet(Duration.ofSeconds(10).toNanos()));

        Result result = job.run(project.getId());

        assertThat(result.moved()).isEqualTo(2);
        assertThat(result.remaining()).isEqualTo(2);
    }

    @Test
    void twoRunsAtOnceMoveEachRowExactlyOnce() throws Exception {
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < 6; i++) {
            ids.add(legacyRow("f" + i + ".md", "text " + i, null, null));
        }
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<Result>> runs = new ArrayList<>();
            for (int i = 0; i < 2; i++) {
                runs.add(pool.submit(() -> {
                    start.await();
                    return backfill(100).run(project.getId());
                }));
            }
            start.countDown();
            int moved = 0;
            for (Future<Result> run : runs) {
                Result r = run.get();
                assertThat(r.failed()).isZero();
                moved += r.moved();
            }
            assertThat(moved).isEqualTo(6);
        } finally {
            pool.shutdownNow();
        }
        for (int i = 0; i < 6; i++) {
            assertMoved(ids.get(i), "text " + i);
        }
    }

    @Test
    void aDocumentDeletedBetweenUploadAndCommitLeavesNoObjectBehind() {
        String id = legacyRow("a.md", "doomed", null, null);
        onUpload = (p, b) -> jdbc.update("DELETE FROM documents WHERE id = ?", id);

        Result result = backfill(100).run(project.getId());

        assertThat(result.moved()).isZero();
        assertThat(objects.keySet()).noneMatch(k -> k.contains("/" + id + "/"));
    }

    // Empty text is moved, not skipped: content "" is non-null, so skipping it would keep `remaining` above 0 and
    // block dropping the column; a save of "" also writes an (empty) object.
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"", "a\r\nb", "\uFEFFx", "\uD83D\uDE00 \u00fc"})
    void movesTextByteExactlyWithTheSameHashAsTheSavePath(String text) {
        String id = legacyRow("t.md", text, null, null);

        Result result = backfill(100).run(project.getId());

        assertThat(result.moved()).isEqualTo(1);
        assertMoved(id, text);
        Document moved = documentRepository.findById(id).orElseThrow();
        assertThat(moved.getContentHash()).isEqualTo(DocumentContent.sha256Hex(text));
        assertThat(new DocumentContentReader(storage).read(moved)).isEqualTo(text);
        assertThat(objects.get(path(id, text))).isEqualTo(text.getBytes(StandardCharsets.UTF_8));
    }
}
