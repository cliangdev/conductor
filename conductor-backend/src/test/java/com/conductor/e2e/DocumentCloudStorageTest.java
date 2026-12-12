package com.conductor.e2e;

import com.conductor.service.DocumentContent;
import com.conductor.service.DocumentService;
import com.conductor.service.StorageService;
import com.conductor.support.AbstractE2ETest;
import com.conductor.support.StorageTransactionProbe;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-135: cloud storage is the only copy of a document's text. Every save writes a new object named by its
 * content hash and leaves the row's {@code content} null; reads fetch the object; a document saved before this
 * (text only in the row) is still readable and moves to storage on its next save. HTTP against real Postgres,
 * with the {@code local} storage backend standing in for the bucket (objects are files under the storage root).
 */
class DocumentCloudStorageTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;
    @Autowired StorageService storage;
    @Autowired org.springframework.context.ApplicationContext context;
    @Autowired DocumentService documentService;
    @Autowired PlatformTransactionManager transactionManager;
    @Value("${local.storage.path}") String storageRoot;

    HttpHeaders admin;
    String projectId;
    String workItemId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        admin = login("admin-" + tag + "@doc-cloud.test");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Cloud " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
    }

    // ---- TP-127: every kind of save writes a hash-named object and nulls the row ----

    @Test
    void createWritesAHashNamedObjectAndTheRowCopy() {
        ResponseEntity<Map> created = rest.exchange(url(docsUrl()), HttpMethod.POST, new HttpEntity<>(
                Map.of("filename", "a.md", "content", "# one", "contentType", "text/markdown"), admin), Map.class);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertStoredAs(id(created), "# one");
    }

    @Test
    void anOverwriteMovesTheRowToTheNewObjectAndKeepsTheEarlierVersionInStorage() {
        String id = put("spec.md", "v1", null);
        String oldPath = pathOf(id);
        assertThat(storage.objectSize(oldPath)).isPresent();

        ResponseEntity<Map> second = putResponse("spec.md", "v2", DocumentContent.sha256Hex("v1"));
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertStoredAs(id, "v2");
        assertThat(pathOf(id)).isNotEqualTo(oldPath);
        assertThat(storage.objectSize(oldPath))
                .as("an earlier version is never deleted by a save: a concurrent revert may point at it").isPresent();
    }

    @Test
    void anEditSavesToANewObjectAndKeepsTheResponseShape() {
        String id = put("spec.md", "March plan", null);
        ResponseEntity<Map> edited = rest.exchange(url(docUrl("spec.md")), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex("March plan"),
                        "edits", List.of(Map.of("oldText", "March", "newText", "April"))), admin), Map.class);
        assertThat(edited.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(edited.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex("April plan"));
        assertThat(edited.getBody().get("replacements")).isEqualTo(1);
        assertStoredAs(id, "April plan");
    }

    @Test
    void anInAppAgentSaveWritesToStorageToo() {
        String id = put("spec.md", "v1", null);
        asMachine(() -> documentService.upsertDocumentByFilename(projectId, workItemId, "spec.md", "agent v2",
                "text/markdown", DocumentContent.sha256Hex("v1")));
        assertStoredAs(id, "agent v2");
    }

    @Test
    void aHtmlAndANonTextDocumentUseTheSameScheme() {
        String html = put("page.html", "<p>hi</p>", null, "text/html");
        assertStoredAs(html, "<p>hi</p>");
        String json = put("data.json", "{\"a\":1}", null, "application/json");
        assertStoredAs(json, "{\"a\":1}");
        ResponseEntity<Map> fetched = get(docsUrl() + "/" + json);
        assertThat(fetched.getBody().get("storageUrl")).as("non-text keeps its signed link").isNotNull();
        assertThat(fetched.getBody()).as("the bucket path is internal").doesNotContainKey("storagePath");
        assertThat(get(docsUrl() + "/" + html).getBody().get("storageUrl")).as("text gets no link").isNull();
    }

    @Test
    void anIdenticalSaveWritesNothing() {
        String id = put("spec.md", "same", null);
        String path = pathOf(id);
        Object updatedAt = jdbc.queryForObject("SELECT updated_at FROM documents WHERE id = ?", Object.class, id);
        assertThat(putResponse("spec.md", "same", DocumentContent.sha256Hex("same")).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(pathOf(id)).isEqualTo(path);
        assertThat(storage.objectSize(path)).isPresent();
        assertThat(jdbc.queryForObject("SELECT updated_at FROM documents WHERE id = ?", Object.class, id))
                .isEqualTo(updatedAt);
    }

    @Test
    void deletingADocumentKeepsItsObjectInTheTrashAndDeletingTheWorkItemRemovesIt() {
        String id = put("spec.md", "bye", null);
        String path = pathOf(id);
        rest.exchange(url(docsUrl() + "/" + id), HttpMethod.DELETE, new HttpEntity<>(admin), Void.class);
        assertThat(storage.objectSize(path)).as("a trashed document keeps its object (COND-162)").isPresent();

        rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId), HttpMethod.DELETE,
                new HttpEntity<>(admin), Void.class);
        assertThat(storage.objectSize(path)).isEmpty();
    }

    // ---- security: names, labels, deletes ----

    @Test
    void anObjectNameNeverContainsAnyPartOfTheFilename() {
        for (String hostile : List.of("../../x", "a/b\\c")) {
            ResponseEntity<Map> created = rest.exchange(url(docsUrl()), HttpMethod.POST, new HttpEntity<>(
                    Map.of("filename", hostile, "content", "payload " + hostile, "contentType", "text/markdown"),
                    admin), Map.class);
            assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
            String id = id(created);
            assertThat(pathOf(id)).isEqualTo(projectId + "/issues/" + workItemId + "/" + id + "/"
                    + DocumentContent.sha256Hex("payload " + hostile));
            assertThat(Paths.get(storageRoot, pathOf(id))).exists();
        }
    }

    @Test
    void trashingADocumentLeavesItsObjectBeforeAndAfterTheCommit() {
        String id = put("spec.md", "bye", null);
        String path = pathOf(id);
        boolean[] stillThereInside = new boolean[1];
        asMachine(() -> {
            new TransactionTemplate(transactionManager).executeWithoutResult(s -> {
                documentService.deleteDocument(projectId, workItemId, id);
                stillThereInside[0] = storage.objectSize(path).isPresent();
            });
            return null;
        });
        assertThat(stillThereInside[0]).as("object still there before the commit").isTrue();
        assertThat(storage.objectSize(path)).as("a trashed document keeps its object after the commit").isPresent();
    }

    /** Saves keep earlier versions, so a delete must remove every one of them (a pasted secret edited out). */
    private List<String> threeVersions(String filename) {
        String id = put(filename, "secret-v1", null);
        List<String> paths = new java.util.ArrayList<>(List.of(pathOf(id)));
        putResponse(filename, "v2", DocumentContent.sha256Hex("secret-v1"));
        paths.add(pathOf(id));
        putResponse(filename, "v3", DocumentContent.sha256Hex("v2"));
        paths.add(pathOf(id));
        assertThat(paths).doesNotHaveDuplicates();
        paths.forEach(p -> assertThat(storage.objectSize(p)).as(p).isPresent());
        return paths;
    }

    @Test
    void deletingADocumentKeepsEveryVersionInTheTrash() {
        List<String> versions = threeVersions("spec.md");
        String sibling = put("other.md", "stay", null);
        String id = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = 'spec.md'",
                String.class, workItemId);

        rest.exchange(url(docsUrl() + "/" + id), HttpMethod.DELETE, new HttpEntity<>(admin), Void.class);

        versions.forEach(p -> assertThat(storage.objectSize(p)).as(p).isPresent());
        assertThat(storage.objectSize(pathOf(sibling))).isPresent();
    }

    @Test
    void aRolledBackDeleteLeavesEveryVersion() {
        List<String> versions = threeVersions("spec.md");
        String id = jdbc.queryForObject("SELECT id FROM documents WHERE work_item_id = ? AND filename = 'spec.md'",
                String.class, workItemId);
        asMachine(() -> {
            new TransactionTemplate(transactionManager).executeWithoutResult(s -> {
                documentService.deleteDocument(projectId, workItemId, id);
                s.setRollbackOnly();
            });
            return null;
        });
        versions.forEach(p -> assertThat(storage.objectSize(p)).as(p).isPresent());
        assertThat(get(byNameUrl("spec.md")).getBody().get("content")).isEqualTo("v3");
    }

    @Test
    void deletingAWorkItemRemovesEveryVersionOfEveryDocument() {
        List<String> first = threeVersions("a.md");
        List<String> second = threeVersions("b.md");
        ResponseEntity<Void> deleted = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/"
                + workItemId), HttpMethod.DELETE, new HttpEntity<>(admin), Void.class);
        assertThat(deleted.getStatusCode().is2xxSuccessful()).isTrue();
        first.forEach(p -> assertThat(storage.objectSize(p)).as(p).isEmpty());
        second.forEach(p -> assertThat(storage.objectSize(p)).as(p).isEmpty());
    }

    // ---- a revert races the save that replaced the version it returns to ----

    @Test
    void aRevertToTheVersionJustReplacedIsStillReadableWhenTheOtherWritersCommitFirst() throws Exception {
        String id = put("spec.md", "X", null);
        String pathX = pathOf(id);
        // W1 replaces X with Y and commits.
        assertThat(putResponse("spec.md", "Y", DocumentContent.sha256Hex("X")).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch holding = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try {
            // Hold the row lock so W2 (revert to X, based on Y) uploads, finds X already there, and waits to commit.
            Future<?> lockHolder = pool.submit(() -> new TransactionTemplate(transactionManager)
                    .executeWithoutResult(s -> {
                        jdbc.queryForObject("SELECT id FROM documents WHERE id = ? FOR UPDATE", String.class, id);
                        holding.countDown();
                        await(release);
                    }));
            assertThat(holding.await(10, TimeUnit.SECONDS)).isTrue();
            Future<ResponseEntity<Map>> revert = pool.submit(() -> putResponse("spec.md", "X",
                    DocumentContent.sha256Hex("Y")));
            Thread.sleep(500);
            assertThat(storage.objectSize(pathX))
                    .as("W1's commit did not delete the version W2 is about to point at").isPresent();
            release.countDown();
            lockHolder.get(10, TimeUnit.SECONDS);
            assertThat(revert.get(20, TimeUnit.SECONDS).getStatusCode()).isEqualTo(HttpStatus.OK);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(pathOf(id)).isEqualTo(pathX);
        assertThat(get(byNameUrl("spec.md")).getBody().get("content")).isEqualTo("X");
    }

    // ---- no storage I/O while a database transaction is open ----

    @Test
    void createOverwriteAndEditDoNoStorageCallsInsideATransaction() {
        try (StorageTransactionProbe probe = StorageTransactionProbe.install(context)) {
            ResponseEntity<Map> created = rest.exchange(url(docsUrl()), HttpMethod.POST, new HttpEntity<>(
                    Map.of("filename", "a.md", "content", "one two", "contentType", "text/markdown"), admin),
                    Map.class);
            assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
            put("spec.md", "alpha beta", null);
            assertThat(putResponse("spec.md", "alpha gamma", DocumentContent.sha256Hex("alpha beta"))
                    .getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(rest.exchange(url(docUrl("spec.md")), HttpMethod.PATCH, new HttpEntity<>(
                    Map.of("baseContentHash", DocumentContent.sha256Hex("alpha gamma"),
                            "edits", List.of(Map.of("oldText", "gamma", "newText", "delta"))), admin), Map.class)
                    .getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(get(byNameUrl("spec.md")).getBody().get("content")).isEqualTo("alpha delta");

            // reads now come from the row copy, so only the four uploads are left to observe
            assertThat(probe.calls()).as("the paths were exercised").hasSizeGreaterThanOrEqualTo(4);
            assertThat(probe.callsInsideATransaction()).isEmpty();
        }
    }

    // ---- TP-128: reads return the stored content, shapes unchanged ----

    @Test
    void readsByIdByFilenameAndAgentReturnTheStoredContentWithTheUsualShape() {
        String id = put("spec.md", "line one\nline two", null);
        String hash = DocumentContent.sha256Hex("line one\nline two");

        Map<?, ?> byId = get(docsUrl() + "/" + id).getBody();
        assertThat(byId.get("content")).isEqualTo("line one\nline two");
        assertThat(byId.get("contentHash")).isEqualTo(hash);
        assertThat(byId.get("filename")).isEqualTo("spec.md");
        assertThat(byId.get("contentType")).isEqualTo("text/markdown");

        Map<?, ?> byName = get(byNameUrl("spec.md")).getBody();
        assertThat(byName.get("content")).isEqualTo("line one\nline two");
        assertThat(byName.get("id")).isEqualTo(id);

        assertThat(asMachine(() -> documentService.getDocumentByFilename(projectId, workItemId, "spec.md")).content())
                .isEqualTo("line one\nline two");

        // The list never downloads and carries no content.
        List<Map<String, Object>> list = rest.exchange(url(docsUrl()), HttpMethod.GET, new HttpEntity<>(admin),
                List.class).getBody();
        assertThat(list).hasSize(1);
        assertThat(list.get(0)).doesNotContainKey("content").doesNotContainKey("storagePath");
    }

    @Test
    void aLineCommentQuotesTheStoredLine() {
        String id = put("spec.md", "line one\nline two", null);
        ResponseEntity<Map> comment = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/"
                + workItemId + "/comments"), HttpMethod.POST, new HttpEntity<>(
                Map.of("documentId", id, "content", "why?", "lineNumber", 2), admin), Map.class);
        assertThat(comment.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(jdbc.queryForObject("SELECT quoted_text FROM comments WHERE id = ?", String.class,
                comment.getBody().get("id"))).isEqualTo("line two");
    }

    @Test
    void anObjectThatDoesNotMatchTheRowHashIsNeverServed() throws Exception {
        String id = put("spec.md", "genuine", null);
        dropRowCopy(id);
        Files.writeString(Paths.get(storageRoot, pathOf(id)), "tampered");
        ResponseEntity<String> read = rest.exchange(url(byNameUrl("spec.md")), HttpMethod.GET,
                new HttpEntity<>(admin), String.class);
        assertThat(read.getStatusCode().is5xxServerError()).isTrue();
        assertThat(read.getBody()).doesNotContain("tampered").doesNotContain("genuine");
    }

    @Test
    void aMissingObjectWithNoRowTextIsAServerErrorNotAnEmptyDocument() {
        String id = put("spec.md", "genuine", null);
        dropRowCopy(id);
        storage.delete(pathOf(id));
        ResponseEntity<String> read = rest.exchange(url(byNameUrl("spec.md")), HttpMethod.GET,
                new HttpEntity<>(admin), String.class);
        assertThat(read.getStatusCode().is5xxServerError()).isTrue();
    }

    // ---- TP-129: failures leave the previous version current ----

    @Test
    void aFailingUploadChangesNothing() throws Exception {
        String id = put("spec.md", "v1", null);
        String commentId = commentOn(id);
        String before = pathOf(id);
        Path versionDir = Paths.get(storageRoot, before).getParent();
        assertThat(versionDir.toFile().setWritable(false)).isTrue();
        try {
            ResponseEntity<String> failed = rest.exchange(url(docUrl("spec.md")), HttpMethod.PUT,
                    new HttpEntity<>(Map.of("content", "v2", "contentType", "text/markdown",
                            "baseContentHash", DocumentContent.sha256Hex("v1")), admin), String.class);
            assertThat(failed.getStatusCode().is5xxServerError()).isTrue();
        } finally {
            versionDir.toFile().setWritable(true);
        }
        assertThat(pathOf(id)).isEqualTo(before);
        assertThat(jdbc.queryForObject("SELECT content_hash FROM documents WHERE id = ?", String.class, id))
                .isEqualTo(DocumentContent.sha256Hex("v1"));
        assertThat(new String(storage.download(before), StandardCharsets.UTF_8)).isEqualTo("v1");
        assertThat(jdbc.queryForObject("SELECT document_hash FROM comments WHERE id = ?", String.class, commentId))
                .isEqualTo(DocumentContent.sha256Hex("v1"));
        assertThat(get(byNameUrl("spec.md")).getBody().get("content")).isEqualTo("v1");
    }

    @Test
    void aWriterThatLosesAfterUploadingLeavesThePreviousVersionCurrentAndItsObjectAsAnOrphan() throws Exception {
        String id = put("spec.md", "v1", null);
        String winnerHash = DocumentContent.sha256Hex("winner");
        String winnerPath = objectPathFor(id, "winner");
        String loserPath = objectPathFor(id, "loser");

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch holding = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try {
            // A "winner" holds the row lock, so the HTTP save uploads and then waits at its commit step.
            Future<?> winner = pool.submit(() -> new TransactionTemplate(transactionManager).executeWithoutResult(s -> {
                jdbc.queryForObject("SELECT id FROM documents WHERE id = ? FOR UPDATE", String.class, id);
                holding.countDown();
                await(release);
                storage.uploadIfAbsent(winnerPath, "winner".getBytes(StandardCharsets.UTF_8), "text/markdown");
                jdbc.update("UPDATE documents SET content_hash = ?, storage_path = ? WHERE id = ?",
                        winnerHash, winnerPath, id);
            }));
            assertThat(holding.await(10, TimeUnit.SECONDS)).isTrue();
            Future<ResponseEntity<Map>> loser = pool.submit(() -> putResponse("spec.md", "loser",
                    DocumentContent.sha256Hex("v1")));
            long deadline = System.currentTimeMillis() + 10_000;
            while (storage.objectSize(loserPath).isEmpty() && System.currentTimeMillis() < deadline) {
                Thread.sleep(20);
            }
            assertThat(storage.objectSize(loserPath)).as("the loser uploaded before waiting at the lock").isPresent();
            release.countDown();
            winner.get(10, TimeUnit.SECONDS);

            ResponseEntity<Map> refused = loser.get(20, TimeUnit.SECONDS);
            assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
            assertThat(refused.getBody().get("currentContentHash")).isEqualTo(winnerHash);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(storage.objectSize(loserPath)).as("the loser's object is left, never deleted on a refused save").isPresent();
        assertThat(pathOf(id)).isEqualTo(winnerPath);
        assertThat(new String(storage.download(winnerPath), StandardCharsets.UTF_8)).isEqualTo("winner");
    }

    @Test
    void twoEditsWithTheSameBaseOneWinsTheOtherGets409AndTheWinnersObjectIsCurrent() throws Exception {
        String id = put("spec.md", "one two", null);
        String base = DocumentContent.sha256Hex("one two");
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<CompletableFuture<ResponseEntity<Map>>> calls = List.of("A", "B").stream()
                    .map(tag -> CompletableFuture.supplyAsync(() -> {
                        await(go);
                        return rest.exchange(url(docUrl("spec.md")), HttpMethod.PATCH, new HttpEntity<>(
                                Map.of("baseContentHash", base, "edits",
                                        List.of(Map.of("oldText", "one", "newText", tag))), admin), Map.class);
                    }, pool)).toList();
            go.countDown();
            List<HttpStatus> statuses = calls.stream()
                    .map(f -> HttpStatus.valueOf(f.join().getStatusCode().value())).toList();
            assertThat(statuses).containsExactlyInAnyOrder(HttpStatus.OK, HttpStatus.CONFLICT);
        } finally {
            pool.shutdownNow();
        }
        String current = (String) get(byNameUrl("spec.md")).getBody().get("content");
        assertThat(current).isIn("A two", "B two");
        assertStoredAs(id, current);
        assertThat(storage.objectSize(objectPathFor(id, current.equals("A two") ? "B two" : "A two")))
                .as("the loser's object is left, never deleted on a refused save").isPresent();
    }

    // ---- rollback, then forward again: the old release rewrote the row's text and left the object alone ----

    @Test
    void aRowRewrittenTheOldWayIsServedFromTheRowNeverACorruptHash500() {
        String id = put("spec.md", "from the new code", null);
        assertThat(jdbc.queryForObject("SELECT content FROM documents WHERE id = ?", String.class, id))
                .as("the old release reads this column").isEqualTo("from the new code");
        // The old release: text and hash rewritten in the row, storage_path and the object left as they were.
        String rewritten = "rewritten while rolled back";
        jdbc.update("UPDATE documents SET content = ?, content_hash = ? WHERE id = ?", rewritten,
                DocumentContent.sha256Hex(rewritten), id);

        ResponseEntity<Map> read = get(byNameUrl("spec.md"));
        assertThat(read.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(read.getBody().get("content")).isEqualTo(rewritten);

        // Rolled forward: the next save carries on from the rewritten version and brings row and object back in step.
        assertThat(putResponse("spec.md", "after rollforward", DocumentContent.sha256Hex(rewritten)).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertStoredAs(id, "after rollforward");
    }

    // ---- TP-130: a document saved before this change ----

    @Test
    void aLegacyRowWithTextAndNoObjectIsReadableAndMovesToStorageOnItsNextSave() {
        String id = put("spec.md", "seed", null);
        storage.delete(pathOf(id));
        String legacy = "legacy text";
        jdbc.update("UPDATE documents SET content = ?, content_hash = ?, storage_path = NULL WHERE id = ?",
                legacy, DocumentContent.sha256Hex(legacy), id);

        Map<?, ?> read = get(byNameUrl("spec.md")).getBody();
        assertThat(read.get("content")).isEqualTo(legacy);
        assertThat(read.get("contentHash")).isEqualTo(DocumentContent.sha256Hex(legacy));

        assertThat(putResponse("spec.md", "after", DocumentContent.sha256Hex(legacy)).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertStoredAs(id, "after");
    }

    @Test
    void aLegacyEditMovesToStorageAndTheStaleMutableObjectIsRemoved() {
        String id = put("spec.md", "seed", null);
        String mutable = projectId + "/issues/" + workItemId + "/" + id + "/spec.md";
        storage.upload(mutable, "stale".getBytes(StandardCharsets.UTF_8), "text/markdown");
        storage.delete(pathOf(id));
        jdbc.update("UPDATE documents SET content = 'March plan', content_hash = ?, storage_path = ? WHERE id = ?",
                DocumentContent.sha256Hex("March plan"), mutable, id);

        ResponseEntity<Map> edited = rest.exchange(url(docUrl("spec.md")), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex("March plan"),
                        "edits", List.of(Map.of("oldText", "March", "newText", "April"))), admin), Map.class);
        assertThat(edited.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertStoredAs(id, "April plan");
        assertThat(storage.objectSize(mutable)).isEmpty();
    }

    // ---- write-once objects ----

    @Test
    void uploadIfAbsentNeverOverwritesAnExistingObject() throws Exception {
        String path = projectId + "/issues/" + workItemId + "/doc/" + UUID.randomUUID();
        storage.uploadIfAbsent(path, "first".getBytes(StandardCharsets.UTF_8), "text/markdown");
        storage.uploadIfAbsent(path, "second".getBytes(StandardCharsets.UTF_8), "text/markdown");
        assertThat(new String(storage.download(path), StandardCharsets.UTF_8)).isEqualTo("first");
    }

    // ---------------------------------------------------------------------------------------------------

    /** A row as saved with row-copy off (or by the release that stores text only in storage). */
    private void dropRowCopy(String id) {
        jdbc.update("UPDATE documents SET content = NULL WHERE id = ?", id);
    }

    private void assertStoredAs(String id, String content) {
        String hash = DocumentContent.sha256Hex(content);
        Map<String, Object> row = jdbc.queryForMap(
                "SELECT content, content_hash, storage_path FROM documents WHERE id = ?", id);
        assertThat(row.get("content")).as("the row holds the temporary copy of the text (row-copy on)")
                .isEqualTo(content);
        assertThat(row.get("content_hash")).isEqualTo(hash);
        assertThat(row.get("storage_path")).isEqualTo(objectPathFor(id, content));
        assertThat(new String(storage.download((String) row.get("storage_path")), StandardCharsets.UTF_8))
                .isEqualTo(content);
    }

    private String objectPathFor(String documentId, String content) {
        return projectId + "/issues/" + workItemId + "/" + documentId + "/" + DocumentContent.sha256Hex(content);
    }

    private String pathOf(String documentId) {
        return jdbc.queryForObject("SELECT storage_path FROM documents WHERE id = ?", String.class, documentId);
    }

    private String commentOn(String documentId) {
        ResponseEntity<Map> c = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId
                + "/comments"), HttpMethod.POST, new HttpEntity<>(
                Map.of("documentId", documentId, "content", "note", "lineNumber", 1), admin), Map.class);
        assertThat(c.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return (String) c.getBody().get("id");
    }

    private <T> T asMachine(java.util.function.Supplier<T> call) {
        var ctx = new org.springframework.security.core.context.SecurityContextImpl();
        ctx.setAuthentication(new com.conductor.security.WorkflowRunAuthenticationToken(projectId, "run-1"));
        org.springframework.security.core.context.SecurityContextHolder.setContext(ctx);
        try {
            return call.get();
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }
    }

    private String put(String filename, String content, String base) {
        return put(filename, content, base, "text/markdown");
    }

    private String put(String filename, String content, String base, String type) {
        ResponseEntity<Map> r = rest.exchange(url(docUrl(filename)), HttpMethod.PUT, new HttpEntity<>(
                base == null ? Map.of("content", content, "contentType", type)
                        : Map.of("content", content, "contentType", type, "baseContentHash", base), admin), Map.class);
        assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.CREATED);
        return id(r);
    }

    private ResponseEntity<Map> putResponse(String filename, String content, String base) {
        return rest.exchange(url(docUrl(filename)), HttpMethod.PUT, new HttpEntity<>(
                Map.of("content", content, "contentType", "text/markdown", "baseContentHash", base), admin),
                Map.class);
    }

    private ResponseEntity<Map> get(String path) {
        ResponseEntity<Map> r = rest.exchange(url(path.startsWith("/api") ? path : path), HttpMethod.GET,
                new HttpEntity<>(admin), Map.class);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return r;
    }

    private static String id(ResponseEntity<Map> r) {
        return (String) r.getBody().get("id");
    }

    private String docsUrl() {
        return "/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents";
    }

    private String byNameUrl(String filename) {
        return docsUrl() + "/by-filename/" + filename;
    }

    private String docUrl(String filename) {
        return docsUrl() + "/" + filename;
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(30, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private HttpHeaders login(String email) {
        var login = rest.postForEntity(url("/api/v1/auth/local"), Map.of("email", email, "password", "conductor"),
                Map.class);
        assertThat(login.getStatusCode()).isEqualTo(HttpStatus.OK);
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth((String) login.getBody().get("accessToken"));
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
