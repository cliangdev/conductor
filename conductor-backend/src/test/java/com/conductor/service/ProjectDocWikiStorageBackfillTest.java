package com.conductor.service;

import com.conductor.entity.MemberRole;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.ProjectMember;
import com.conductor.entity.User;
import com.conductor.knowledge.Actor;
import com.conductor.knowledge.page.FrontmatterParser;
import com.conductor.knowledge.page.KnowledgePageRepository;
import com.conductor.knowledge.page.KnowledgePageRevisionRepository;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.knowledge.page.PageWrite;
import com.conductor.repository.DocVersionRepository;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.scheduling.ScheduledJobLeaseRepository;
import com.conductor.scheduling.ScheduledJobRegistry;
import com.conductor.scheduling.ScheduledJobRunner;
import com.conductor.scheduling.TickOutcome;
import com.conductor.service.ProjectDocWikiStorageBackfill.Result;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.conductor.support.InMemoryStorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * COND-151: the Project Doc and wiki backfill. Real Postgres; the bucket is an in-memory map the services and the
 * backfill share, with hooks to inject failures. Rows are created by the real services with the row copy on (the soak
 * state), then their storage pointers are stripped so they look like rows saved before cloud storage. Each test works
 * in its own project and runs the backfill restricted to it.
 */
class ProjectDocWikiStorageBackfillTest extends AbstractNoneWebIntegrationTest {

    @Autowired private ProjectDocService docService;
    @Autowired private KnowledgePageService pageService;
    @Autowired private DocumentContentReader documentContentReader;
    @Autowired private FrontmatterParser parser;
    @Autowired private KnowledgePageRepository pageRepository;
    @Autowired private KnowledgePageRevisionRepository revisionRepository;
    @Autowired private DocVersionRepository versionRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private ProjectMemberRepository memberRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private ScheduledJobLeaseRepository leases;
    @Autowired private JdbcTemplate jdbc;

    private static final class Bucket extends InMemoryStorageService {
        BiConsumer<String, byte[]> beforeUpload = (path, bytes) -> { };
        boolean inTransactionCall;
        boolean tamperDownloads;

        @Override public void uploadIfAbsent(String path, byte[] content, String contentType) {
            inTransactionCall |= TransactionSynchronizationManager.isActualTransactionActive();
            beforeUpload.accept(path, content);
            super.uploadIfAbsent(path, content, contentType);
        }

        @Override public byte[] download(String path) {
            inTransactionCall |= TransactionSynchronizationManager.isActualTransactionActive();
            byte[] bytes = super.download(path);
            return tamperDownloads ? "tampered".getBytes(StandardCharsets.UTF_8) : bytes;
        }
    }

    private final Bucket bucket = new Bucket();
    private ProjectDocService docTarget;
    private KnowledgePageService pageTarget;
    private Object realDocStorage;
    private Object realPageStorage;
    private Object realReaderStorage;
    private Object realDocSecurity;
    private String projectId;
    private User user;
    private ProjectActor human;

    @BeforeEach
    void setUp() {
        docTarget = AopTestUtils.getUltimateTargetObject(docService);
        pageTarget = AopTestUtils.getUltimateTargetObject(pageService);
        realDocStorage = ReflectionTestUtils.getField(docTarget, "storageService");
        realPageStorage = ReflectionTestUtils.getField(pageTarget, "storageService");
        realReaderStorage = ReflectionTestUtils.getField(documentContentReader, "storageService");
        realDocSecurity = ReflectionTestUtils.getField(docTarget, "projectSecurityService");
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        when(security.credentialType()).thenReturn("JWT_COOKIE");
        ReflectionTestUtils.setField(docTarget, "storageService", bucket);
        ReflectionTestUtils.setField(docTarget, "projectSecurityService", security);
        ReflectionTestUtils.setField(pageTarget, "storageService", bucket);
        ReflectionTestUtils.setField(documentContentReader, "storageService", bucket);
        ReflectionTestUtils.setField(docTarget, "rowCopyEnabled", true);
        ReflectionTestUtils.setField(pageTarget, "rowCopyEnabled", true);

        user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("bf-" + UUID.randomUUID() + "@example.com");
        user.setName("Dee Author");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Content backfill");
        project.setKey("CB" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
        ProjectMember member = new ProjectMember();
        member.setProject(project);
        member.setUser(user);
        member.setRoles(Set.of(MemberRole.ADMIN));
        memberRepository.save(member);
        human = ProjectActor.of(user);
    }

    @AfterEach
    void restore() {
        ReflectionTestUtils.setField(docTarget, "storageService", realDocStorage);
        ReflectionTestUtils.setField(docTarget, "projectSecurityService", realDocSecurity);
        ReflectionTestUtils.setField(pageTarget, "storageService", realPageStorage);
        ReflectionTestUtils.setField(documentContentReader, "storageService", realReaderStorage);
        ReflectionTestUtils.setField(docTarget, "rowCopyEnabled", true);
        ReflectionTestUtils.setField(pageTarget, "rowCopyEnabled", true);
    }

    private ProjectDocWikiStorageBackfill backfill(boolean docs, boolean docsRowCopy, boolean wiki, boolean wikiRowCopy,
                                                   int batch) {
        return new ProjectDocWikiStorageBackfill(jdbc, bucket, parser, pageRepository, revisionRepository,
                transactionManager, docs, docsRowCopy, wiki, wikiRowCopy, batch, Duration.ofSeconds(20), System::nanoTime);
    }

    private ProjectDocWikiStorageBackfill backfill() {
        return backfill(true, false, true, false, 100);
    }

    /** Runs until nothing remains (bounded), as the scheduled job would over time. */
    private Result runToCompletion(ProjectDocWikiStorageBackfill job) {
        Result last = null;
        for (int i = 0; i < 20; i++) {
            last = job.run(projectId);
            if (last.remaining() == 0) {
                return last;
            }
        }
        throw new AssertionError("backfill did not finish: " + last);
    }

    // ---- fixtures ----

    private static String wiki(String title, String body) {
        return "---\ntype: note\ntitle: " + title + "\n---\n\n" + body;
    }

    private String docId;
    private final List<String> docTexts = new ArrayList<>();

    /** A doc with versions 1..5 and a wiki page with revisions 1..3, saved with the row copy on. */
    private void seedHistory() {
        ProjectDoc doc = docService.createDoc(projectId, null, "History", "doc text 1", human);
        docId = doc.getId();
        docTexts.add("doc text 1");
        for (int v = 2; v <= 5; v++) {
            String text = "doc text " + v + " with ünïcode";
            docService.updateDoc(projectId, docId, text, human, ProjectDocService.contentHash(docService.getDoc(projectId, docId)), false);
            docTexts.add(text);
        }
        Actor actor = new Actor("librarian", "l1", null);
        pageService.batchWrite(projectId, List.of(new PageWrite("notes/h.md", wiki("H", "page one"), null, false)), List.of(), actor);
        pageService.batchWrite(projectId, List.of(new PageWrite("notes/h.md", wiki("H", "page two"), 1, false)), List.of(), actor);
        pageService.batchWrite(projectId, List.of(new PageWrite("notes/h.md", wiki("H", "page three"), 2, false)), List.of(), actor);
    }

    /** Makes every row look as it did before cloud storage: text only, no pointer. Returns the bucket as it was. */
    private Map<String, byte[]> makeLegacy() {
        jdbc.update("UPDATE project_docs SET content_hash = NULL, storage_path = NULL, size_bytes = NULL WHERE project_id = ?", projectId);
        jdbc.update("UPDATE doc_versions SET content_hash = NULL, storage_path = NULL, size_bytes = NULL "
                + "WHERE doc_id IN (SELECT id FROM project_docs WHERE project_id = ?)", projectId);
        jdbc.update("UPDATE knowledge_pages SET storage_path = NULL, size_bytes = NULL WHERE project_id = ?", projectId);
        jdbc.update("UPDATE knowledge_page_revisions SET content_hash = NULL, storage_path = NULL, size_bytes = NULL "
                + "WHERE page_id IN (SELECT id FROM knowledge_pages WHERE project_id = ?)", projectId);
        return new HashMap<>(bucket.objects);
    }

    private int rowsHoldingText() {
        return jdbc.queryForObject("""
                SELECT (SELECT count(*) FROM project_docs WHERE project_id = ?1 AND content IS NOT NULL)
                     + (SELECT count(*) FROM doc_versions v JOIN project_docs d ON d.id = v.doc_id WHERE d.project_id = ?1 AND v.content IS NOT NULL)
                     + (SELECT count(*) FROM knowledge_pages WHERE project_id = ?1 AND (body IS NOT NULL OR frontmatter IS NOT NULL))
                     + (SELECT count(*) FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id
                          WHERE p.project_id = ?1 AND (r.body IS NOT NULL OR r.frontmatter IS NOT NULL))
                """.replace("?1", "'" + projectId + "'"), Integer.class);
    }

    private List<Map<String, Object>> historyRows() {
        List<Map<String, Object>> rows = new ArrayList<>();
        rows.addAll(jdbc.queryForList("""
                SELECT 'doc' AS k, v.version_number AS n, v.author_id, v.author_label, v.created_at, v.source, v.restored_from, v.name
                FROM doc_versions v JOIN project_docs d ON d.id = v.doc_id WHERE d.project_id = ? ORDER BY v.version_number
                """, projectId));
        rows.addAll(jdbc.queryForList("""
                SELECT 'doc-row' AS k, 0 AS n, created_by AS author_id, updated_by AS updated_by_id, created_at, updated_at, title
                FROM project_docs WHERE project_id = ?
                """, projectId));
        rows.addAll(jdbc.queryForList("""
                SELECT 'rev' AS k, r.version AS n, r.author_label, r.actor::text AS actor, r.created_at, r.source, r.change_kind
                FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id WHERE p.project_id = ? ORDER BY r.version
                """, projectId));
        rows.addAll(jdbc.queryForList("SELECT 'page' AS k, version AS n, updated_at, created_at, path, title FROM knowledge_pages WHERE project_id = ?", projectId));
        return rows;
    }

    // ---- TP-55 ----

    @Test
    void runsToRemainingZeroAndEveryVersionReadsBackIdenticalWithNoRowHoldingText() {
        seedHistory();
        Map<String, byte[]> original = makeLegacy();
        String pageBefore = pageService.getPages(projectId, List.of("notes/h.md")).get(0).content();
        assertThat(rowsHoldingText()).isEqualTo(10);

        Result result = runToCompletion(backfill());

        assertThat(result.failed()).isZero();
        assertThat(rowsHoldingText()).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM doc_versions WHERE doc_id = ? AND content_hash IS NULL", Integer.class, docId)).isZero();
        for (var version : versionRepository.findByDocIdOrderByVersionNumberDesc(docId)) {
            String expected = docTexts.get(version.getVersionNumber() - 1);
            assertThat(docService.readContent(version)).isEqualTo(expected);
            assertThat(version.getContentHash()).isEqualTo(DocumentContent.sha256Hex(expected));
            assertThat(version.getStoragePath()).isEqualTo(projectId + "/docs/" + docId + "/" + version.getContentHash());
        }
        assertThat(docService.readContent(docService.getDoc(projectId, docId))).isEqualTo(docTexts.get(4));
        assertThat(pageService.getPages(projectId, List.of("notes/h.md")).get(0).content()).isEqualTo(pageBefore);
        // The wiki objects are byte-identical to what COND-146 wrote for the same pages and revisions.
        for (var revision : revisionRepository.findByPage_IdOrderByVersionDesc(
                pageRepository.findByProjectIdAndPath(projectId, "notes/h.md").orElseThrow().getId())) {
            assertThat(original).containsKey(revision.getStoragePath());
            assertThat(bucket.objects.get(revision.getStoragePath())).isEqualTo(original.get(revision.getStoragePath()));
            assertThat(revision.getContentHash()).isEqualTo(DocumentContent.sha256HexOf(original.get(revision.getStoragePath())));
        }
        assertThat(bucket.inTransactionCall).as("no storage call inside a transaction").isFalse();
    }

    @Test
    void aSecondRunAfterCompletionDoesNothing() {
        seedHistory();
        makeLegacy();
        runToCompletion(backfill());
        int objects = bucket.objects.size();

        Result again = backfill().run(projectId);

        assertThat(again.moved()).isZero();
        assertThat(again.remaining()).isZero();
        assertThat(bucket.objects).hasSize(objects);
    }

    @Test
    void aBatchStopsAtItsRowLimitAndReportsWhatRemains() {
        seedHistory();
        makeLegacy();

        Result first = backfill(true, false, true, false, 4).run(projectId);

        assertThat(first.moved()).isEqualTo(4);
        assertThat(first.remaining()).isEqualTo(10 - 4);
        assertThat(rowsHoldingText()).isEqualTo(6);
    }

    // ---- TP-57 ----

    @Test
    void versionNumbersAuthorsAndTimesAreUnchanged() {
        seedHistory();
        makeLegacy();
        List<Map<String, Object>> before = historyRows();
        assertThat(before).hasSize(5 + 1 + 3 + 1);

        runToCompletion(backfill());

        assertThat(historyRows()).isEqualTo(before);
        assertThat(versionRepository.findByDocIdOrderByVersionNumberDesc(docId)).extracting(v -> v.getVersionNumber())
                .containsExactly(5, 4, 3, 2, 1);
    }

    // ---- TP-56 ----

    @Test
    void aDocEditedBetweenUploadAndCommitIsSkippedAndKeepsItsText() {
        ProjectDoc doc = docService.createDoc(projectId, null, "Raced", "original", human);
        makeLegacy();
        jdbc.update("DELETE FROM doc_versions WHERE doc_id = ?", doc.getId());
        bucket.beforeUpload = (path, bytes) ->
                jdbc.update("UPDATE project_docs SET content = 'edited by an older backend' WHERE id = ?", doc.getId());

        Result first = backfill().run(projectId);

        assertThat(first.table("project_docs").skipped()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT content FROM project_docs WHERE id = ?", String.class, doc.getId()))
                .isEqualTo("edited by an older backend");
        assertThat(jdbc.queryForObject("SELECT storage_path FROM project_docs WHERE id = ?", String.class, doc.getId())).isNull();

        bucket.beforeUpload = (path, bytes) -> { };
        runToCompletion(backfill());
        assertThat(docService.readContent(docService.getDoc(projectId, doc.getId()))).isEqualTo("edited by an older backend");
        assertThat(rowsHoldingText()).isZero();
    }

    @Test
    void aWikiPageEditedBetweenUploadAndCommitIsSkippedAndKeepsItsText() {
        seedHistory();
        makeLegacy();
        jdbc.update("DELETE FROM knowledge_page_revisions WHERE page_id IN (SELECT id FROM knowledge_pages WHERE project_id = ?)", projectId);
        jdbc.update("DELETE FROM doc_versions WHERE doc_id = ?", docId);
        jdbc.update("DELETE FROM project_docs WHERE id = ?", docId);
        bucket.beforeUpload = (path, bytes) -> jdbc.update(
                "UPDATE knowledge_pages SET body = 'edited by an older backend', version = version + 1 WHERE project_id = ?", projectId);

        Result first = backfill().run(projectId);

        assertThat(first.table("knowledge_pages").skipped()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT body FROM knowledge_pages WHERE project_id = ?", String.class, projectId))
                .isEqualTo("edited by an older backend");
        assertThat(jdbc.queryForObject("SELECT storage_path FROM knowledge_pages WHERE project_id = ?", String.class, projectId)).isNull();
    }

    @Test
    void aWikiPageWhoseObjectWasWrittenInYamlOrderKeepsItsHashAfterBackfillAndAnIdenticalRewriteRecordsNoRevision() {
        String doc = "---\ntype: note\ntitle: Ordered\nzebra: 1\nalpha: 2\n---\n\nbody text";
        pageService.batchWrite(projectId, List.of(new PageWrite("ordered.md", doc, null, false)), List.of(), null);
        String before = jdbc.queryForObject("SELECT content_hash FROM knowledge_pages WHERE project_id = ?", String.class, projectId);
        // jsonb stores keys by length then bytes, so the row's key order differs from the YAML's.
        assertThat(jdbc.queryForObject("SELECT frontmatter::text FROM knowledge_pages WHERE project_id = ?", String.class, projectId))
                .doesNotContain("\"zebra\": 1, \"alpha\"");
        ReflectionTestUtils.setField(pageTarget, "rowCopyEnabled", false);

        runToCompletion(backfill());

        assertThat(jdbc.queryForObject("SELECT content_hash FROM knowledge_pages WHERE project_id = ?", String.class, projectId))
                .isEqualTo(before);
        assertThat(jdbc.queryForObject("SELECT body FROM knowledge_pages WHERE project_id = ?", String.class, projectId)).isNull();
        int revisions = jdbc.queryForObject("SELECT count(*) FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id "
                + "WHERE p.project_id = ?", Integer.class, projectId);
        pageService.batchWrite(projectId, List.of(new PageWrite("ordered.md", doc, 1, false)), List.of(), null);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id "
                + "WHERE p.project_id = ?", Integer.class, projectId)).isEqualTo(revisions);
    }

    @Test
    void theRowsTextWinsOverAStoredHashAnOlderBackendLeftBehind() {
        ProjectDoc doc = docService.createDoc(projectId, null, "Stale hash", "first text", human);
        jdbc.update("UPDATE project_docs SET content = 'text an older backend wrote' WHERE id = ?", doc.getId());

        runToCompletion(backfill());

        assertThat(docService.readContent(docService.getDoc(projectId, doc.getId()))).isEqualTo("text an older backend wrote");
        assertThat(jdbc.queryForObject("SELECT content_hash FROM project_docs WHERE id = ?", String.class, doc.getId()))
                .isEqualTo(DocumentContent.sha256Hex("text an older backend wrote"));
    }

    // ---- TP-96 ----

    @Test
    void anUploadFailureNeverClearsText() {
        seedHistory();
        makeLegacy();
        bucket.beforeUpload = (path, bytes) -> { throw new IllegalStateException("bucket down"); };

        Result result = backfill().run(projectId);

        assertThat(result.moved()).isZero();
        assertThat(result.failed()).isPositive();
        assertThat(rowsHoldingText()).isEqualTo(10);
    }

    @Test
    void aHashMismatchAfterUploadNeverClearsText() {
        seedHistory();
        makeLegacy();
        bucket.tamperDownloads = true;

        Result result = backfill().run(projectId);

        assertThat(result.moved()).isZero();
        assertThat(result.failed()).isPositive();
        assertThat(rowsHoldingText()).isEqualTo(10);
    }

    @Test
    void aSecondRunnerDuringAHeldLeaseDoesNothing() {
        seedHistory();
        makeLegacy();
        ProjectDocWikiStorageBackfill job = new ProjectDocWikiStorageBackfill(jdbc, bucket, parser, pageRepository,
                revisionRepository, transactionManager, true, false, true, false, 100, Duration.ofSeconds(20),
                System::nanoTime) {
            @Override public void run() {
                // The scheduled body is global; a test shares its database, so restrict it to this project.
                run(projectId);
            }
        };
        Object[] args = Arrays.stream(ScheduledJobRegistry.class.getConstructors()[0].getParameterTypes())
                .map(t -> t == ProjectDocWikiStorageBackfill.class ? job : mock(t)).toArray();
        ScheduledJobRegistry registry;
        try {
            registry = (ScheduledJobRegistry) ScheduledJobRegistry.class.getConstructors()[0].newInstance(args);
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
        ScheduledJobRunner runner = new ScheduledJobRunner(registry, leases, 3, true, 1);
        String name = "project-doc-wiki-storage-backfill";
        var definition = registry.find(name).orElseThrow();
        assertThat(leases.claim(name, "other-instance", definition.leaseTtl(), Duration.ZERO))
                .isEqualTo(ScheduledJobLeaseRepository.Claim.CLAIMED);

        try {
            assertThat(runner.run(name).outcome()).isEqualTo(TickOutcome.SKIPPED_LEASED);
            assertThat(rowsHoldingText()).isEqualTo(10);
        } finally {
            leases.release(name, "other-instance", "OK", null);
        }
    }

    @Test
    void rowsThatFailForeverInOneTableDoNotStopTheOtherTablesMoving() {
        seedHistory();
        makeLegacy();
        bucket.beforeUpload = (path, bytes) -> {
            if (path.contains("/docs/")) {
                throw new IllegalStateException("corrupt object at " + path);
            }
        };
        ProjectDocWikiStorageBackfill job = backfill(true, false, true, false, 4);

        for (int i = 0; i < 6; i++) {
            job.run(projectId);
        }

        assertThat(jdbc.queryForObject("SELECT count(*) FROM knowledge_pages WHERE project_id = ? AND body IS NOT NULL", Integer.class, projectId)).isZero();
        assertThat(rowsHoldingText()).as("only the doc and its 5 versions are left").isEqualTo(6);
    }

    // ---- gating ----

    @Test
    void aSourceThatIsOffOrStillCopyingRowsIsLeftAlone() {
        seedHistory();
        makeLegacy();

        assertThat(backfill(false, false, false, false, 100).run(projectId).moved()).isZero();
        assertThat(backfill(true, true, true, true, 100).run(projectId).moved()).isZero();
        assertThat(rowsHoldingText()).isEqualTo(10);

        Result docsOnly = backfill(true, false, false, false, 100).run(projectId);
        assertThat(docsOnly.moved()).isEqualTo(6);
        assertThat(rowsHoldingText()).isEqualTo(4);
    }
}
