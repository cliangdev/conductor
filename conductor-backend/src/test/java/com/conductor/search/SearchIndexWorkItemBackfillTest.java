package com.conductor.search;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.service.DocumentContent;
import com.conductor.service.DocumentContentReader;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.conductor.support.InMemoryStorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-159 / AC-P0-9.3: the reconciler (the {@code search-index-reconcile} Cloud Scheduler job) indexes Work Item
 * documents saved before the index knew them, reading their content files; a document whose file is missing is skipped.
 */
class SearchIndexWorkItemBackfillTest extends AbstractNoneWebIntegrationTest {

    @Autowired private SearchIndexReconciler reconciler;
    @Autowired private SearchIndexWriter writer;
    @Autowired private DocumentContentReader contentReader;
    @Autowired private DocumentSearchService search;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private JdbcTemplate jdbc;

    private final InMemoryStorageService bucket = new InMemoryStorageService();
    private Object realStorage;
    private String projectId;
    private String workItemId;

    @BeforeEach
    void setUp() {
        reconciler.resetCursors();
        realStorage = ReflectionTestUtils.getField(contentReader, "storageService");
        ReflectionTestUtils.setField(contentReader, "storageService", bucket);
        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("bf-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Backfill");
        project.setKey("BF" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
        workItemId = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO work_items (id, project_id, item_type, title, created_by, sequence_number, workflow, "
                + "workflow_version, current_status) VALUES (?, ?, 'PRD', 'Spec', ?, 1, 'ENGINEERING', 1, 'DRAFT')",
                workItemId, projectId, user.getId());
    }

    @AfterEach
    void restore() {
        reconciler.maxDownloadsPerKind = SearchIndexReconciler.MAX_DOWNLOADS_PER_KIND;
        reconciler.resetCursors();
        ReflectionTestUtils.setField(contentReader, "storageService", realStorage);
    }

    /** TP-69 */
    @Test
    void indexesExistingDocumentsFromTheirContentFilesAndTheRowCopy() {
        String text = "# Spec\nRetries need idempotency keys.";
        String hash = DocumentContent.sha256Hex(text);
        String path = projectId + "/documents/d-stored/" + hash;
        bucket.objects.put(path, text.getBytes(StandardCharsets.UTF_8));
        insertDocument("d-stored", "stored.md", null, path, hash);
        insertDocument("d-row", "row.md", "A row copy mentioning idempotency too", null, null);
        assertThat(search.search(projectId, "idempotency", "work_item_document", 10)).isEmpty();

        reconciler.run();

        assertThat(search.search(projectId, "idempotency", "work_item_document", 10))
                .extracting(DocumentSearchService.Hit::filename).containsExactlyInAnyOrder("stored.md", "row.md");
        assertThat(search.search(projectId, "idempotency", "work_item_document", 10).get(0).location())
                .startsWith("BF").contains(" / ");
    }

    /** TP-97 */
    @Test
    void skipsADocumentWhoseContentFileIsMissingAndStillIndexesTheOthers() {
        String hash = DocumentContent.sha256Hex("gone");
        insertDocument("d-missing", "missing.md", null, projectId + "/documents/d-missing/" + hash, hash);
        insertDocument("d-ok", "ok.md", "pangolin survives", null, null);

        int changed = reconciler.run();

        assertThat(changed).isGreaterThanOrEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE document_id = 'd-missing'",
                Integer.class)).isZero();
        assertThat(search.search(projectId, "pangolin", "work_item_document", 10)).hasSize(1);
    }

    @Test
    void removesTheIndexRowOfADocumentDeletedBehindTheApp() {
        insertDocument("d-gone", "gone.md", "quokka", null, null);
        reconciler.run();
        assertThat(search.search(projectId, "quokka", "work_item_document", 10)).hasSize(1);

        jdbc.update("DELETE FROM documents WHERE id = 'd-gone'");
        reconciler.run();

        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE document_id = 'd-gone'",
                Integer.class)).isZero();
    }

    @Test
    void unreadableDocumentsAheadOfGoodOnesDoNotStarveThemWhenTheDownloadCapIsSmaller() {
        reconciler.maxDownloadsPerKind = 2;
        for (int i = 1; i <= 3; i++) {
            String hash = DocumentContent.sha256Hex("lost" + i);
            insertDocument("00-bad-" + i, "bad" + i + ".md", null, projectId + "/documents/00-bad-" + i + "/" + hash, hash);
        }
        for (int i = 1; i <= 3; i++) {
            String text = "sturdy marmot " + i;
            String hash = DocumentContent.sha256Hex(text);
            String path = projectId + "/documents/01-good-" + i + "/" + hash;
            bucket.objects.put(path, text.getBytes(StandardCharsets.UTF_8));
            insertDocument("01-good-" + i, "good" + i + ".md", null, path, hash);
        }

        for (int run = 0; run < 4; run++) {
            reconciler.run();
        }

        assertThat(search.search(projectId, "marmot", "work_item_document", 10)).hasSize(3);
    }

    @Test
    void aRetitleDoesNotHideATextAnOlderRevisionChangedFromTheReconciler() {
        insertDocument("d-retitle", "t.md", "original wombat", null, null);
        reconciler.run();
        // An older backend revision edits the text (no index write) and moves updated_at forward.
        jdbc.update("UPDATE documents SET content = 'edited platypus', updated_at = now() + interval '1 minute' WHERE id = 'd-retitle'");

        // A newer-revision save that only retitles: the text is not at hand.
        writer.retitle(SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, "d-retitle", "t.md");
        reconciler.run();

        assertThat(search.search(projectId, "platypus", "work_item_document", 10)).hasSize(1);
        assertThat(search.search(projectId, "wombat", "work_item_document", 10)).isEmpty();
    }

    private void insertDocument(String id, String filename, String content, String path, String hash) {
        jdbc.update("INSERT INTO documents (id, work_item_id, filename, content_type, content, storage_path, content_hash, "
                + "created_at, updated_at) VALUES (?, ?, ?, 'text/markdown', ?, ?, ?, now(), now())",
                id, workItemId, filename, content, path, hash);
    }
}
