package com.conductor.search;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.knowledge.page.KnowledgeSearchService;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.service.ProjectActor;
import com.conductor.service.ProjectDocService;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Raw JDBC stands in for an older backend revision that writes the source tables without the index. */
@Transactional
class SearchIndexReconcilerTest extends AbstractNoneWebIntegrationTest {

    @Autowired private SearchIndexReconciler reconciler;
    @Autowired private SearchIndexWriter writer;
    @Autowired private com.conductor.knowledge.page.KnowledgePageService pageService;
    @Autowired private ProjectDocService docService;
    @Autowired private KnowledgeSearchService wikiSearch;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private jakarta.persistence.EntityManager em;

    private User user;
    private String projectId;

    @BeforeEach
    void setUp() {
        user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("t-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Reconcile");
        project.setKey("RC" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.saveAndFlush(project).getId();
        // The cursor is in memory and shared with every other test in this context: a pass another test left unfinished
        // would start after this test's rows.
        reconciler.resetCursors();
    }

    /** Runs whole passes until one changes nothing, so rows other tests left on the shared database cannot hide ours. */
    private void reconcileUntilIdle() {
        reconciler.resetCursors();
        for (int pass = 0; pass < 50; pass++) {
            if (reconciler.run() == 0) {
                return;
            }
        }
        throw new AssertionError("the reconciler still had work after 50 passes");
    }

    @Test
    void repairsMissingStaleAndOrphanedRowsLeftByAnOlderRevision() {
        // Missing: a doc and a wiki page inserted with no index row.
        jdbc.update("INSERT INTO project_docs (id, project_id, title, content, created_by_label, updated_by_label) VALUES ('old-doc', ?, 'Old', '<p>aardvark</p><script>secretToken</script>', 'x', 'x')", projectId);
        jdbc.update("INSERT INTO knowledge_pages (id, project_id, path, page_type, title, frontmatter, body, content_hash) VALUES ('old-pg', ?, 'o.md', 'note', 'Old page', '{}', 'pangolin text', 'h')", projectId);
        // Stale: indexed through the app, then changed by raw SQL with a newer updated_at.
        var stale = docService.createDoc(projectId, null, "Stale", "before", ProjectActor.of(user));
        em.flush();
        jdbc.update("UPDATE project_docs SET content = 'axolotl now', updated_at = now() + interval '1 minute' WHERE id = ?", stale.getId());
        // Orphan: deleted by raw SQL, index row left behind.
        var gone = docService.createDoc(projectId, null, "Gone", "bandicoot", ProjectActor.of(user));
        em.flush();
        jdbc.update("DELETE FROM project_docs WHERE id = ?", gone.getId());
        // Tombstone: wiki page marked deleted by raw SQL.
        pageService.batchWrite(projectId, java.util.List.of(new com.conductor.knowledge.page.PageWrite("t.md",
                "---\ntype: note\ntitle: Tomb\n---\n\nquokkafish", null, false)), java.util.List.of(), null);
        em.flush();
        jdbc.update("UPDATE knowledge_pages SET deleted = true, updated_at = now() + interval '1 minute' WHERE path = 't.md' AND project_id = ?", projectId);
        String tombId = jdbc.queryForObject("SELECT id FROM knowledge_pages WHERE path = 't.md' AND project_id = ?", String.class, projectId);

        assertThat(docService.searchDocs(projectId, "aardvark", 10)).isEmpty();
        assertThat(docService.searchDocs(projectId, "axolotl", 10)).isEmpty();
        assertThat(docService.searchDocs(projectId, "bandicoot", 10)).isEmpty();

        reconcileUntilIdle();

        assertThat(docService.searchDocs(projectId, "aardvark", 10)).hasSize(1);
        assertThat(docService.searchDocs(projectId, "secretToken", 10)).isEmpty();
        assertThat(wikiSearch.search(projectId, "pangolin", null, null, null)).hasSize(1);
        assertThat(docService.searchDocs(projectId, "axolotl", 10)).hasSize(1);
        assertThat(docService.searchDocs(projectId, "before", 10)).isEmpty();
        assertThat(count("project_doc", gone.getId())).isZero();
        assertThat(count("wiki_page", tombId)).isZero();
        assertThat(wikiSearch.search(projectId, "quokkafish", null, null, null)).isEmpty();
    }

    @Test
    void aWikiPageWithNoRowCopyKeepsItsIndexedBodyInsteadOfBeingReindexedWithoutIt() {
        jdbc.update("INSERT INTO knowledge_pages (id, project_id, path, page_type, title, content_hash, storage_path) "
                + "VALUES ('cold-pg', ?, 'cold.md', 'note', 'Cold', 'h', 'p/knowledge/cold-pg/h')", projectId);
        writer.upsert(SearchIndexWriter.KIND_WIKI_PAGE, "cold-pg", projectId, "Cold", null, "narwhalsentinel text",
                java.time.OffsetDateTime.now());
        jdbc.update("UPDATE knowledge_pages SET updated_at = now() + interval '1 minute' WHERE id = 'cold-pg'");

        reconcileUntilIdle();

        assertThat(wikiSearch.search(projectId, "narwhalsentinel", null, null, null)).hasSize(1);
    }

    @Test
    void aRowIndexedRawByTheV220BackfillIsReExtractedEvenThoughItsUpdatedAtMatchesTheSource() {
        String content = "<p>hedgehog ![pic](conductor-image:projects/p1/docs/d1/images/a.png)</p><script>scriptsecret</script>";
        jdbc.update("INSERT INTO project_docs (id, project_id, title, content, created_by_label, updated_by_label) "
                + "VALUES ('raw-doc', ?, 'Raw', ?, 'x', 'x')", projectId, content);
        // As V220 copied it: stored text as-is, the source's own updated_at, extractor_version left at its default.
        jdbc.update("INSERT INTO document_search_index (kind, document_id, project_id, title, plain_text, updated_at) "
                + "SELECT 'project_doc', id, project_id, title, content, updated_at FROM project_docs WHERE id = 'raw-doc'");
        assertThat(plainText("raw-doc")).contains("scriptsecret").contains("conductor-image:");

        reconcileUntilIdle();

        assertThat(plainText("raw-doc")).contains("hedgehog").doesNotContain("scriptsecret")
                .doesNotContain("conductor-image:");
        assertThat(jdbc.queryForObject("SELECT extractor_version FROM document_search_index WHERE document_id = 'raw-doc'",
                Integer.class)).isEqualTo(SearchIndexWriter.EXTRACTOR_VERSION);
    }

    private String plainText(String id) {
        return jdbc.queryForObject("SELECT plain_text FROM document_search_index WHERE document_id = ?", String.class, id);
    }

    @Test
    void aSecondRunChangesNothingForRowsAlreadyCurrent() {
        docService.createDoc(projectId, null, "Current", "kakapo", ProjectActor.of(user));
        reconcileUntilIdle();
        Integer before = jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE project_id = ?", Integer.class, projectId);
        reconciler.run();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE project_id = ?", Integer.class, projectId))
                .isEqualTo(before);
        assertThat(docService.searchDocs(projectId, "kakapo", 10)).hasSize(1);
    }

    @Test
    void anIndexWriteThePostgresTsvectorLimitRejectsNeverFailsTheSaveAndFallsBackToAShorterText() {
        // Written straight to the writer: today's project_docs.search_vector column (kept for rollback)
        // rejects such a doc on its own, so only the index path can be exercised here.
        StringBuilder sb = new StringBuilder("needleword ");
        for (int i = 0; sb.length() < 1_000_000; i++) {
            sb.append("tok").append(Integer.toString(i, 36)).append("x ");
        }

        writer.upsert(SearchIndexWriter.KIND_PROJECT_DOC, "huge-doc", projectId, "Huge", null, sb.toString(),
                java.time.OffsetDateTime.now());

        assertThat(jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE document_id = 'huge-doc' "
                + "AND search_vector @@ websearch_to_tsquery('english','needleword')", Integer.class)).isEqualTo(1);
        // The surrounding transaction is still usable: the savepoint absorbed the rejected statement.
        assertThat(docService.createDoc(projectId, null, "After", "still works", ProjectActor.of(user))).isNotNull();
    }

    private int count(String kind, String id) {
        return jdbc.queryForObject("SELECT count(*) FROM document_search_index WHERE kind = ? AND document_id = ?",
                Integer.class, kind, id);
    }
}
