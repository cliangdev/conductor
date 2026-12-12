package com.conductor.trash;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.search.SearchIndexWriter;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.conductor.support.InMemoryStorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;

import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.service.DocumentService;
import com.conductor.service.ProjectDocService;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * COND-163 / AC-P0-8.3: the daily purge removes what has been in the trash 720 hours or longer, across all three kinds:
 * the content folder first, then the row with its versions and index entry. A younger item is untouched, and a failed
 * storage delete leaves the row so the next run retries.
 */
class TrashPurgeTest extends AbstractNoneWebIntegrationTest {

    private static final int HOURS = 720;

    @Autowired private TrashPurgeService purge;
    @Autowired private TrashPurger purger;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ProjectDocService projectDocService;
    @Autowired private com.conductor.repository.ProjectDocRepository projectDocRepository;
    @Autowired private org.springframework.transaction.PlatformTransactionManager transactionManager;
    @Autowired private DocumentService documentService;
    @Autowired private KnowledgePageService knowledgePageService;

    private InMemoryStorageService bucket = new InMemoryStorageService();
    private Object realStorage;
    private String projectId;
    private String workItemId;
    private String userId;

    @BeforeEach
    void setUp() {
        realStorage = ReflectionTestUtils.getField(purger, "storageService");
        ReflectionTestUtils.setField(purger, "storageService", bucket);
        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("tp-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        userId = user.getId();
        Project project = new Project();
        project.setName("Purge");
        project.setKey("TP" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
        workItemId = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO work_items (id, project_id, item_type, title, created_by, sequence_number, workflow, "
                + "workflow_version, current_status) VALUES (?, ?, 'PRD', 'Spec', ?, 1, 'ENGINEERING', 1, 'DRAFT')",
                workItemId, projectId, userId);
        purge.maxPerKind = TrashPurgeService.MAX_PER_KIND;
        // Other tests share the database: take any expired row they left out of this run's way.
        jdbc.update("UPDATE project_docs SET deleted_at = NULL WHERE deleted_at < now() - interval '1 hour'");
        jdbc.update("UPDATE documents SET deleted_at = NULL WHERE deleted_at < now() - interval '1 hour'");
        jdbc.update("UPDATE knowledge_pages SET deleted_at = NULL WHERE deleted_at < now() - interval '1 hour'");
    }

    @AfterEach
    void restore() {
        ReflectionTestUtils.setField(purger, "storageService", realStorage);
    }

    /** TP-81 */
    @Test
    void purgesAnItemTrashed720HoursAgoInEveryKindAndLeavesOneTrashed719HoursAgo() {
        String oldDoc = projectDoc("doc-old", ageHours(HOURS + 1));
        String youngDoc = projectDoc("doc-young", ageHours(HOURS - 1));
        String oldWi = workItemDocument("wi-old", ageHours(HOURS + 1));
        String youngWi = workItemDocument("wi-young", ageHours(HOURS - 1));
        String oldPage = wikiPage("page-old", ageHours(HOURS + 1), "old.md");
        String youngPage = wikiPage("page-young", ageHours(HOURS - 1), "young.md");

        TrashPurgeService.Result result = purge.purgeExpired();

        assertThat(result.purged()).isEqualTo(3);
        assertThat(result.failed()).isZero();
        assertGone(oldDoc, oldWi, oldPage);
        assertThat(rows("project_docs", youngDoc)).isEqualTo(1);
        assertThat(rows("documents", youngWi)).isEqualTo(1);
        assertThat(rows("knowledge_pages", youngPage)).isEqualTo(1);
        assertThat(bucket.objects.keySet()).allMatch(k -> k.contains("young") || isImage(k));
        assertThat(bucket.objects).hasSize(5);
        assertThat(indexRows(youngDoc, youngWi, youngPage)).isEqualTo(3);
    }

    @Test
    void neverTouchesLiveItemsOrWikiTombstonesWithoutADeletionTime() {
        String live = projectDoc("doc-live", null);
        String liveWi = workItemDocument("wi-live", null);
        String tombstone = wikiPage("page-tomb", null, "tomb.md");
        jdbc.update("UPDATE knowledge_pages SET deleted = true WHERE id = ?", tombstone);

        TrashPurgeService.Result result = purge.purgeExpired();

        assertThat(result.purged()).isZero();
        assertThat(rows("project_docs", live)).isEqualTo(1);
        assertThat(rows("documents", liveWi)).isEqualTo(1);
        assertThat(rows("knowledge_pages", tombstone)).isEqualTo(1);
        assertThat(bucket.objects).hasSize(4);
    }

    /** TP-144 */
    @Test
    void purgingAProjectDocKeepsItsImagesSoADocThatPastedOneStillShowsIt() {
        String doc = projectDoc("doc-shared", ageHours(HOURS + 1));
        String image = "projects/" + projectId + "/docs/doc-shared/images/pic.png";
        String other = projectDoc("doc-pasted", null);
        jdbc.update("UPDATE project_docs SET content = ? WHERE id = ?", "![x](conductor-image:" + image + ")", other);

        TrashPurgeService.Result result = purge.purgeExpired();

        assertThat(result.purged()).isEqualTo(1);
        assertThat(rows("project_docs", doc)).isZero();
        assertThat(count("SELECT count(*) FROM doc_versions WHERE doc_id = ?", doc)).isZero();
        assertThat(bucket.objects).doesNotContainKey(projectId + "/docs/doc-shared/hash");
        assertThat(bucket.objects).containsKey(image);
        assertThat(bucket.objects).containsKey(projectId + "/docs/doc-pasted/hash");
    }

    /** TP-145: a storage delete that fails partway rolls the row back, and the next run finishes the purge. */
    @Test
    void aStorageFailurePartwayRollsTheRowBackAndTheNextRunFinishesIt() {
        String doc = projectDoc("doc-partial", ageHours(HOURS + 1));
        bucket.objects.put(projectId + "/docs/" + doc + "/second", new byte[]{3});
        InMemoryStorageService partial = new InMemoryStorageService() {
            @Override public void deleteByPrefix(String prefix) {
                objects.remove(prefix + "hash");
                throw new IllegalStateException("storage failed after one object");
            }
        };
        partial.objects.putAll(bucket.objects);
        ReflectionTestUtils.setField(purger, "storageService", partial);

        TrashPurgeService.Result first = purge.purgeExpired();

        assertThat(first.failed()).isEqualTo(1);
        assertThat(rows("project_docs", doc)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT deleted_at IS NOT NULL FROM project_docs WHERE id = ?",
                Boolean.class, doc)).isTrue();
        assertThat(partial.objects).doesNotContainKey(projectId + "/docs/" + doc + "/hash")
                .containsKey(projectId + "/docs/" + doc + "/second");

        partial.objects.keySet().removeIf(k -> k.startsWith(projectId + "/docs/" + doc + "/second"));
        ReflectionTestUtils.setField(purger, "storageService", bucket);
        TrashPurgeService.Result second = purge.purgeExpired();

        assertThat(second.failed()).isZero();
        assertThat(rows("project_docs", doc)).isZero();
        assertThat(count("SELECT count(*) FROM doc_versions WHERE doc_id = ?", doc)).isZero();
    }

    @Test
    void doesNotDeleteASiblingFolderThatSharesTheIdPrefix() {
        String doc = projectDoc("doc-1", ageHours(HOURS + 1));
        bucket.objects.put(projectId + "/docs/doc-10/hash", new byte[]{1});
        bucket.objects.put("projects/" + projectId + "/docs/doc-10/images/a.png", new byte[]{1});

        purge.purgeExpired();

        assertThat(rows("project_docs", doc)).isZero();
        assertThat(bucket.objects).containsKey(projectId + "/docs/doc-10/hash");
    }

    @Test
    void aFailedStorageDeleteKeepsTheRowAndTheNextRunRetries() {
        String doc = projectDoc("doc-flaky", ageHours(HOURS + 1));
        String page = wikiPage("page-flaky", ageHours(HOURS + 1), "flaky.md");
        InMemoryStorageService failing = new InMemoryStorageService() {
            @Override public void deleteByPrefix(String prefix) {
                if (prefix.contains("doc-flaky")) {
                    throw new IllegalStateException("storage down");
                }
                super.deleteByPrefix(prefix);
            }
        };
        failing.objects.putAll(bucket.objects);
        ReflectionTestUtils.setField(purger, "storageService", failing);

        TrashPurgeService.Result first = purge.purgeExpired();

        assertThat(first.purged()).isEqualTo(1);
        assertThat(first.failed()).isEqualTo(1);
        assertThat(first.remaining()).isEqualTo(1);
        assertThat(rows("project_docs", doc)).isEqualTo(1);
        assertThat(indexRows(doc)).isEqualTo(1);
        assertThat(rows("knowledge_pages", page)).isZero();

        ReflectionTestUtils.setField(purger, "storageService", bucket);
        TrashPurgeService.Result second = purge.purgeExpired();

        assertThat(second.purged()).isEqualTo(1);
        assertThat(second.failed()).isZero();
        assertThat(rows("project_docs", doc)).isZero();
        assertThat(bucket.objects).doesNotContainKey(projectId + "/docs/doc-flaky/hash");
    }

    @Test
    void capsEachKindPerRunAndReportsWhatRemains() {
        projectDoc("cap-1", ageHours(HOURS + 3));
        projectDoc("cap-2", ageHours(HOURS + 2));
        projectDoc("cap-3", ageHours(HOURS + 1));
        purge.maxPerKind = 2;

        TrashPurgeService.Result result = purge.purgeExpired();

        assertThat(result.purged()).isEqualTo(2);
        assertThat(result.remaining()).isEqualTo(1);
        assertThat(rows("project_docs", "cap-3")).isEqualTo(1);
    }

    @Test
    void anItemRestoredBeforeItsRowGoesIsSkipped() {
        String doc = projectDoc("doc-restored", ageHours(HOURS + 1));
        jdbc.update("UPDATE project_docs SET deleted_at = NULL WHERE id = ?", doc);

        boolean removed = purger.purgeOne(new TrashPurger.Expired(doc, List.of(projectId + "/docs/" + doc + "/")),
                id -> false, id -> { throw new AssertionError("a restored item's row must not be deleted"); });

        assertThat(removed).isFalse();
        assertThat(rows("project_docs", doc)).isEqualTo(1);
        assertThat(bucket.objects).containsKey(projectId + "/docs/" + doc + "/hash");
    }

    @Test
    void refusesAnyFolderShorterThanTheItemsOwn() {
        for (String bad : new String[]{"", "/", "p1/", "p1/docs/", "p1/issues/w1/", "p1/knowledge/", "p1/docs/d1/x/",
                "p1/other/d1/", "projects/p1/", "projects/p1/docs/", "projects/p1/docs/d1/", "projects/p1/docs/d1/images/", "projects/p1/issues/w1/d1/", "projects//docs/d1/", "p1/issues/w1/d1/x/", "//docs/d1/", "p1//d1/"}) {
            assertThatThrownBy(() -> TrashPurger.requireItemFolder(bad))
                    .as("folder %s", bad).isInstanceOf(IllegalArgumentException.class);
        }
        TrashPurger.requireItemFolder("p1/docs/d1/");
        TrashPurger.requireItemFolder("p1/knowledge/pg1/");
        TrashPurger.requireItemFolder("p1/issues/w1/d1/");
    }


    /** TP-141: a restore that arrives while a purge is deleting the files waits, then finds the item gone. */
    @Test
    void aRestoreDuringAPurgeWaitsAndThenFindsAProjectDocGone() throws Exception {
        String doc = projectDoc("doc-race", ageHours(HOURS + 1));
        assertRestoreWaitsForPurge(doc, "project_docs", id -> projectDocService.restoreDoc(projectId, id));
    }

    @Test
    void aRestoreDuringAPurgeWaitsAndThenFindsAWorkItemDocumentGone() throws Exception {
        String doc = workItemDocument("wi-race", ageHours(HOURS + 1));
        assertRestoreWaitsForPurge(doc, "documents", id -> documentService.restoreDocument(projectId, id));
    }

    @Test
    void aRestoreDuringAPurgeWaitsAndThenFindsAWikiPageGone() throws Exception {
        String page = wikiPage("page-race", ageHours(HOURS + 1), "race.md");
        jdbc.update("UPDATE knowledge_pages SET frontmatter = '{\"type\":\"note\"}'::jsonb WHERE id = ?", page);
        assertRestoreWaitsForPurge(page, "knowledge_pages", id -> knowledgePageService.restorePage(projectId, id));
    }

    /**
     * TP-146: the page's text is in storage, and the purge has already deleted it but not yet committed. The restore
     * must still queue on the row lock and then be not found, not fail on the missing object.
     */
    @Test
    void aWikiRestoreThatLandsAfterThePurgeDeletedTheObjectsStillQueuesAndThenFindsItNotFound() throws Exception {
        String page = wikiPage("page-stored", ageHours(HOURS + 1), "stored.md");
        byte[] text = "---\ntype: note\n---\nbody".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        String hash = com.conductor.service.DocumentContent.sha256HexOf(text);
        String path = projectId + "/knowledge/" + page + "/" + hash;
        jdbc.update("UPDATE knowledge_pages SET frontmatter = NULL, body = NULL, storage_path = ?, content_hash = ? "
                + "WHERE id = ?", path, hash, page);
        bucket.objects.put(path, text);
        assertRestoreWaitsForPurge(page, "knowledge_pages", id -> knowledgePageService.restorePage(projectId, id), true);
    }

    private void assertRestoreWaitsForPurge(String id, String table, Consumer<String> restore) throws Exception {
        assertRestoreWaitsForPurge(id, table, restore, false);
    }

    private void assertRestoreWaitsForPurge(String id, String table, Consumer<String> restore, boolean deleteFirst)
            throws Exception {
        CountDownLatch storageEntered = new CountDownLatch(1);
        CountDownLatch releaseStorage = new CountDownLatch(1);
        InMemoryStorageService blocking = new InMemoryStorageService() {
            @Override public void deleteByPrefix(String prefix) {
                if (deleteFirst) {
                    super.deleteByPrefix(prefix);
                }
                storageEntered.countDown();
                try {
                    if (!releaseStorage.await(30, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("test never released the storage delete");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                super.deleteByPrefix(prefix);
            }
        };
        blocking.objects.putAll(bucket.objects);
        ReflectionTestUtils.setField(purger, "storageService", blocking);
        Object realWikiStorage = ReflectionTestUtils.getField(knowledgePageService, "storageService");
        ReflectionTestUtils.setField(knowledgePageService, "storageService", blocking);

        CompletableFuture<TrashPurgeService.Result> purging = CompletableFuture.supplyAsync(purge::purgeExpired);
        try {
            assertThat(storageEntered.await(30, TimeUnit.SECONDS)).isTrue();
            CompletableFuture<Void> restoring = CompletableFuture.runAsync(() -> restore.accept(id));

            assertThatThrownBy(() -> restoring.get(1, TimeUnit.SECONDS))
                    .as("the restore must queue behind the purge's row lock")
                    .isInstanceOf(TimeoutException.class);
            releaseStorage.countDown();

            purging.get(30, TimeUnit.SECONDS);
            assertThatThrownBy(() -> restoring.get(30, TimeUnit.SECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .hasRootCauseInstanceOf(jakarta.persistence.EntityNotFoundException.class);
            assertThat(rows(table, id)).isZero();
        } finally {
            releaseStorage.countDown();
            ReflectionTestUtils.setField(knowledgePageService, "storageService", realWikiStorage);
        }
    }

    @Test
    void trashingAProjectDocStampsOnlyTheTrashColumnsSoAConcurrentEditSurvives() {
        String doc = projectDoc("doc-edit", null);
        new org.springframework.transaction.support.TransactionTemplate(transactionManager).executeWithoutResult(st -> {
            projectDocRepository.findById(doc).orElseThrow();
            jdbc.update("UPDATE project_docs SET content = 'edited meanwhile' WHERE id = ?", doc);
            assertThat(projectDocRepository.trash(doc, OffsetDateTime.now(), null, "tester")).isEqualTo(1);
        });

        assertThat(jdbc.queryForObject("SELECT content FROM project_docs WHERE id = ?", String.class, doc))
                .isEqualTo("edited meanwhile");
        assertThat(jdbc.queryForObject("SELECT deleted_at IS NOT NULL FROM project_docs WHERE id = ?", Boolean.class, doc)).isTrue();
    }

    private OffsetDateTime ageHours(int hours) {
        return OffsetDateTime.now().minusHours(hours).minusMinutes(1);
    }

    private String projectDoc(String id, OffsetDateTime deletedAt) {
        jdbc.update("INSERT INTO project_docs (id, project_id, title, content, created_by, updated_by, deleted_at) "
                + "VALUES (?, ?, ?, 'text', ?, ?, ?)", id, projectId, "T " + id, userId, userId, deletedAt);
        jdbc.update("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES (?, 1, 'v1', ?)",
                id, userId);
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text) "
                + "VALUES (?, ?, ?, 't', 'x')", SearchIndexWriter.KIND_PROJECT_DOC, id, projectId);
        bucket.objects.put(projectId + "/docs/" + id + "/hash", new byte[]{1});
        bucket.objects.put("projects/" + projectId + "/docs/" + id + "/images/pic.png", new byte[]{2});
        return id;
    }

    private String workItemDocument(String id, OffsetDateTime deletedAt) {
        jdbc.update("INSERT INTO documents (id, work_item_id, filename, content_type, content, created_at, updated_at, "
                + "deleted_at) VALUES (?, ?, ?, 'text/markdown', 'text', now(), now(), ?)",
                id, workItemId, id + ".md", deletedAt);
        jdbc.update("INSERT INTO document_versions (id, document_id, version_number, author_id, source) "
                + "VALUES (?, ?, 1, ?, 'web')", "dv-" + id, id, userId);
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text) "
                + "VALUES (?, ?, ?, 't', 'x')", SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, id, projectId);
        bucket.objects.put(projectId + "/issues/" + workItemId + "/" + id + "/hash", new byte[]{1});
        return id;
    }

    private String wikiPage(String id, OffsetDateTime deletedAt, String path) {
        jdbc.update("INSERT INTO knowledge_pages (id, project_id, path, page_type, title, frontmatter, body, "
                + "content_hash, deleted, deleted_at) VALUES (?, ?, ?, 'note', 'T', '{}'::jsonb, 'b', 'h', ?, ?)",
                id, projectId, path, deletedAt != null, deletedAt);
        jdbc.update("INSERT INTO knowledge_page_revisions (id, page_id, version, change_kind) VALUES (?, ?, 1, 'CREATE')",
                "rev-" + id, id);
        jdbc.update("INSERT INTO knowledge_page_revisions (id, page_id, version, change_kind) VALUES (?, ?, 2, 'DELETE')",
                "rev2-" + id, id);
        jdbc.update("INSERT INTO knowledge_links (id, project_id, from_page_id, to_path) VALUES (?, ?, ?, 'x.md')",
                "ln-" + id, projectId, id);
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text) "
                + "VALUES (?, ?, ?, 't', 'x')", SearchIndexWriter.KIND_WIKI_PAGE, id, projectId);
        bucket.objects.put(projectId + "/knowledge/" + id + "/hash", new byte[]{1});
        return id;
    }

    private void assertGone(String doc, String wi, String page) {
        assertThat(rows("project_docs", doc)).isZero();
        assertThat(count("SELECT count(*) FROM doc_versions WHERE doc_id = ?", doc)).isZero();
        assertThat(rows("documents", wi)).isZero();
        assertThat(count("SELECT count(*) FROM document_versions WHERE document_id = ?", wi)).isZero();
        assertThat(rows("knowledge_pages", page)).isZero();
        assertThat(count("SELECT count(*) FROM knowledge_page_revisions WHERE page_id = ?", page)).isZero();
        assertThat(count("SELECT count(*) FROM knowledge_links WHERE from_page_id = ?", page)).isZero();
        assertThat(indexRows(doc, wi, page)).isZero();
        assertThat(bucket.objects.keySet()).filteredOn(k -> !isImage(k))
                .noneMatch(k -> k.contains("-old/") || k.contains("/" + doc + "/")
                        || k.contains("/" + wi + "/") || k.contains("/" + page + "/"));
    }

    /** A Project Doc's images are kept on purge: another doc may point at them. */
    private static boolean isImage(String key) {
        return key.startsWith("projects/") && key.contains("/images/");
    }

    private int rows(String table, String id) {
        return count("SELECT count(*) FROM " + table + " WHERE id = ?", id);
    }

    private int indexRows(String... ids) {
        int total = 0;
        for (String id : ids) {
            total += count("SELECT count(*) FROM document_search_index WHERE document_id = ?", id);
        }
        return total;
    }

    private int count(String sql, Object arg) {
        return jdbc.queryForObject(sql, Integer.class, arg);
    }
}
