package com.conductor.knowledge.page;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.knowledge.Actor;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.service.DocumentContentCorruptException;
import com.conductor.service.DocumentContentMissingException;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.conductor.support.InMemoryStorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * COND-146: wiki page text lives in cloud storage as hash-named objects; rows hold a pointer. Real Postgres, an
 * in-memory bucket swapped into the service for the test. Not transactional: each write really commits, so the
 * "no revision on a refused or failed save" cases observe committed state.
 */
class KnowledgePageStorageTest extends AbstractNoneWebIntegrationTest {

    @Autowired private KnowledgePageService pageService;
    @Autowired private KnowledgeSearchService searchService;
    @Autowired private KnowledgePageRepository pageRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private JdbcTemplate jdbc;

    private final InMemoryStorageService bucket = new InMemoryStorageService();
    private KnowledgePageService target;
    private Object realStorage;
    private Object realRowCopy;
    private String projectId;

    @BeforeEach
    void setUp() {
        target = AopTestUtils.getUltimateTargetObject(pageService);
        realStorage = ReflectionTestUtils.getField(target, "storageService");
        realRowCopy = ReflectionTestUtils.getField(target, "rowCopyEnabled");
        ReflectionTestUtils.setField(target, "storageService", bucket);

        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("kps-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Wiki storage");
        project.setKey("WS" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
    }

    @AfterEach
    void restore() {
        ReflectionTestUtils.setField(target, "storageService", realStorage);
        ReflectionTestUtils.setField(target, "rowCopyEnabled", realRowCopy);
    }

    private static String doc(String title, String body) {
        return "---\ntype: note\ntitle: " + title + "\n---\n\n" + body;
    }

    private void rowCopy(boolean on) {
        ReflectionTestUtils.setField(target, "rowCopyEnabled", on);
    }

    private PageWriteResult write(String path, String content, Integer baseVersion) {
        return pageService.batchWrite(projectId, List.of(new PageWrite(path, content, baseVersion, false)), List.of(),
                new Actor("librarian", "l1", null)).get(0);
    }

    private int revisionCount(String path) {
        return jdbc.queryForObject("SELECT count(*) FROM knowledge_page_revisions r JOIN knowledge_pages p "
                + "ON p.id = r.page_id WHERE p.project_id = ? AND p.path = ?", Integer.class, projectId, path);
    }

    // ---- TP-52 ----

    @Test
    void withRowCopyOffTheTextReadsBackFromStorageAndNoRowHoldsIt() {
        rowCopy(false);
        String content = doc("Cold", "Stored only in the bucket, with ünïcode.");
        PageWriteResult result = write("notes/cold.md", content, null);

        List<PageView> read = pageService.getPages(projectId, List.of("notes/cold.md"));
        assertThat(read).hasSize(1);
        assertThat(read.get(0).content()).contains("Stored only in the bucket, with ünïcode.");
        assertThat(read.get(0).version()).isEqualTo(1);

        KnowledgePage page = pageRepository.findByProjectIdAndPath(projectId, "notes/cold.md").orElseThrow();
        assertThat(page.getBody()).isNull();
        assertThat(page.getFrontmatter()).isNull();
        assertThat(page.getStoragePath()).isEqualTo(projectId + "/knowledge/" + page.getId() + "/" + result.contentHash());
        assertThat(bucket.objects.get(page.getStoragePath())).isEqualTo(read.get(0).content().getBytes(StandardCharsets.UTF_8));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM knowledge_page_revisions r JOIN knowledge_pages p ON p.id = r.page_id "
                + "WHERE p.id = ? AND (r.body IS NOT NULL OR r.frontmatter IS NOT NULL) ", Integer.class, page.getId())).isZero();
        assertThat(jdbc.queryForObject("SELECT storage_path FROM knowledge_page_revisions WHERE page_id = ?",
                String.class, page.getId())).isEqualTo(page.getStoragePath());
    }

    @Test
    void withRowCopyOnTheRowTextEqualsTheStoredObject() {
        rowCopy(true);
        String content = doc("Warm", "Copied into the row too.");
        write("notes/warm.md", content, null);

        KnowledgePage page = pageRepository.findByProjectIdAndPath(projectId, "notes/warm.md").orElseThrow();
        String object = new String(bucket.objects.get(page.getStoragePath()), StandardCharsets.UTF_8);
        assertThat(new FrontmatterParser().render(page.getFrontmatter(), page.getBody())).isEqualTo(object);
        String revisionBody = jdbc.queryForObject("SELECT body FROM knowledge_page_revisions WHERE page_id = ?",
                String.class, page.getId());
        assertThat(revisionBody).isEqualTo(page.getBody());
        assertThat(pageService.getPages(projectId, List.of("notes/warm.md")).get(0).content()).isEqualTo(object);
    }

    @Test
    void aPageWrittenBeforeStorageStaysReadableFromItsRow() {
        write("notes/legacy.md", doc("Legacy", "Row only."), null);
        jdbc.update("UPDATE knowledge_pages SET storage_path = NULL WHERE project_id = ? AND path = 'notes/legacy.md'", projectId);
        bucket.objects.clear();

        assertThat(pageService.getPages(projectId, List.of("notes/legacy.md")).get(0).content()).contains("Row only.");
    }

    @Test
    void searchStillFindsAPageWrittenWithRowCopyOff() {
        rowCopy(false);
        write("notes/findme.md", doc("Findable", "The zanzibarquokka sentinel lives here."), null);

        assertThat(searchService.search(projectId, "zanzibarquokka", null, null, null))
                .extracting(SearchHit::path).containsExactly("notes/findme.md");
    }

    @Test
    void aSecondWriteAndTheConflictViewReadThroughStorageToo() {
        rowCopy(false);
        write("notes/v.md", doc("V", "one"), null);
        write("notes/v.md", doc("V", "two"), 1);

        assertThatThrownBy(() -> write("notes/v.md", doc("V", "stale"), 1))
                .isInstanceOfSatisfying(KnowledgeConflictException.class, e ->
                        assertThat(e.conflicts().get(0).currentContent()).contains("two"));
        assertThat(revisionCount("notes/v.md")).isEqualTo(2);
    }

    // ---- TP-53 ----

    @Test
    void anIdenticalRewriteRecordsNothingAndKeepsTheVersion() {
        write("notes/same.md", doc("Same", "unchanged"), null);
        int objects = bucket.objects.size();

        PageWriteResult again = write("notes/same.md", doc("Same", "unchanged"), 1);

        assertThat(again.version()).isEqualTo(1);
        assertThat(revisionCount("notes/same.md")).isEqualTo(1);
        assertThat(pageRepository.findByProjectIdAndPath(projectId, "notes/same.md").orElseThrow().getVersion()).isEqualTo(1);
        assertThat(bucket.objects).hasSize(objects);
    }

    @Test
    void anIdenticalRewriteWithAStaleBaseVersionIsStillAConflict() {
        write("notes/s.md", doc("S", "a"), null);
        write("notes/s.md", doc("S", "b"), 1);

        assertThatThrownBy(() -> write("notes/s.md", doc("S", "b"), 1)).isInstanceOf(KnowledgeConflictException.class);
    }

    // ---- TP-54 ----

    @Test
    void aMissingObjectFailsTheReadAndReturnsNothing() {
        rowCopy(false);
        write("notes/gone.md", doc("Gone", "text"), null);
        bucket.objects.clear();

        assertThatThrownBy(() -> pageService.getPages(projectId, List.of("notes/gone.md")))
                .isInstanceOf(DocumentContentMissingException.class);
    }

    @Test
    void anObjectThatDoesNotMatchItsHashFailsTheRead() {
        rowCopy(false);
        write("notes/bad.md", doc("Bad", "text"), null);
        String path = pageRepository.findByProjectIdAndPath(projectId, "notes/bad.md").orElseThrow().getStoragePath();
        bucket.objects.put(path, doc("Bad", "tampered").getBytes(StandardCharsets.UTF_8));

        assertThatThrownBy(() -> pageService.getPages(projectId, List.of("notes/bad.md")))
                .isInstanceOf(DocumentContentCorruptException.class);
    }

    // ---- TP-87 ----

    @Test
    void aConflictingBatchAddsNoRevisionAndUploadsNothing() {
        write("notes/c.md", doc("C", "one"), null);
        int objects = bucket.objects.size();

        assertThatThrownBy(() -> write("notes/c.md", doc("C", "two"), 7)).isInstanceOf(KnowledgeConflictException.class);
        assertThatThrownBy(() -> write("notes/c.md", doc("C", "three"), null)).isInstanceOf(KnowledgeConflictException.class);

        assertThat(revisionCount("notes/c.md")).isEqualTo(1);
        assertThat(bucket.objects).hasSize(objects);
    }

    @Test
    void aSaveWhoseCommitFailsAddsNoRevisionAndLeavesNoPageRow() {
        String tooLongTitle = "T".repeat(300); // knowledge_pages.title is VARCHAR(255): the insert fails in the transaction

        assertThatThrownBy(() -> write("notes/fail.md", doc(tooLongTitle, "body"), null))
                .isInstanceOf(RuntimeException.class);

        assertThat(pageRepository.findByProjectIdAndPath(projectId, "notes/fail.md")).isEmpty();
        // COND-151: the object is left as an orphan rather than deleted (deleting raced identical writes).
        assertThat(jdbc.queryForList("SELECT storage_path FROM knowledge_pages WHERE project_id = ?", String.class, projectId))
                .isEmpty();
    }

    @Test
    void aPersonsDeleteIsRecordedAsTheirWebWriteNotAnAgents() {
        Actor person = new Actor("user", "u1", null);
        pageService.batchWrite(projectId, List.of(new PageWrite("notes/del.md", doc("D", "x"), null, false)), List.of(), person);
        pageService.batchWrite(projectId, List.of(new PageWrite("notes/del.md", null, 1, true)), List.of(), person);

        var row = jdbc.queryForMap("SELECT r.source, r.author_label FROM knowledge_page_revisions r JOIN knowledge_pages p "
                + "ON p.id = r.page_id WHERE p.project_id = ? AND r.change_kind = 'DELETE'", projectId);
        assertThat(row.get("source")).isEqualTo("web");
        assertThat(row.get("author_label")).isEqualTo("user");
    }
}
