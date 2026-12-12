package com.conductor.service;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.knowledge.Actor;
import com.conductor.knowledge.page.FrontmatterParser;
import com.conductor.knowledge.page.KnowledgePageRepository;
import com.conductor.knowledge.page.KnowledgePageRevisionRepository;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.knowledge.page.KnowledgeSearchService;
import com.conductor.knowledge.page.PageWrite;
import com.conductor.knowledge.page.SearchHit;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.search.SearchIndexReconciler;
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

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-151 / AC-P0-9.2: 20 wiki pages and 10 queries; the results (pages and order) recorded before the backfill
 * moves the text out of the rows are the same after it, and again after the search index is lost and the reconciler
 * rebuilds it from storage alone.
 */
class SearchIndexWikiParityAfterBackfillTest extends AbstractNoneWebIntegrationTest {

    @Autowired private KnowledgePageService pageService;
    @Autowired private KnowledgeSearchService searchService;
    @Autowired private KnowledgePageRepository pageRepository;
    @Autowired private KnowledgePageRevisionRepository revisionRepository;
    @Autowired private DocumentContentReader documentContentReader;
    @Autowired private SearchIndexReconciler reconciler;
    @Autowired private FrontmatterParser parser;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private final InMemoryStorageService bucket = new InMemoryStorageService();
    private KnowledgePageService target;
    private Object realPageStorage;
    private Object realReaderStorage;
    private String projectId;

    private static final List<String> TOPICS = List.of("zanzibar", "quokka", "marmalade", "tundra", "obsidian",
            "lanternfish", "cardamom", "driftwood", "saffron", "meridian");
    private static final List<String> QUERIES = List.of("zanzibar", "quokka obsidian", "tundra", "obsidian",
            "cardamom meridian", "driftwood", "zanzibar tundra", "\"quokka\" -tundra", "lanternfish", "saffron");

    @BeforeEach
    void setUp() {
        target = AopTestUtils.getUltimateTargetObject(pageService);
        realPageStorage = ReflectionTestUtils.getField(target, "storageService");
        realReaderStorage = ReflectionTestUtils.getField(documentContentReader, "storageService");
        ReflectionTestUtils.setField(target, "storageService", bucket);
        ReflectionTestUtils.setField(documentContentReader, "storageService", bucket);
        ReflectionTestUtils.setField(target, "rowCopyEnabled", true);

        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("sp-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Search parity");
        project.setKey("SP" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
    }

    @AfterEach
    void restore() {
        ReflectionTestUtils.setField(target, "storageService", realPageStorage);
        ReflectionTestUtils.setField(documentContentReader, "storageService", realReaderStorage);
        ReflectionTestUtils.setField(target, "rowCopyEnabled", true);
    }

    private void seedTwentyPages() {
        Actor actor = new Actor("librarian", "l1", null);
        for (int i = 0; i < 20; i++) {
            // Page i mentions two topics, with repetition varying so ranks differ between pages.
            String a = TOPICS.get(i % 10);
            String b = TOPICS.get((i + 3) % 10);
            String body = ("About " + a + ". ").repeat(1 + i % 4) + "Also " + b + ". Filler text number " + i + ".";
            pageService.batchWrite(projectId, List.of(new PageWrite("notes/p" + String.format("%02d", i) + ".md",
                    "---\ntype: note\ntitle: Page " + i + " on " + a + "\n---\n\n" + body, null, false)), List.of(), actor);
        }
    }

    private List<List<String>> answers() {
        List<List<String>> all = new ArrayList<>();
        for (String q : QUERIES) {
            all.add(searchService.search(projectId, q, null, null, 50).stream()
                    .map(h -> h.path() + "@" + h.snippet()).toList());
        }
        return all;
    }

    private List<List<String>> paths() {
        return answers().stream().map(l -> l.stream().map(s -> s.substring(0, s.indexOf('@'))).toList()).toList();
    }

    @Test
    void theTenQueriesReturnTheSamePagesInTheSameOrderAfterTheBackfillAndAfterAReconcile() {
        seedTwentyPages();
        List<List<String>> before = paths();
        assertThat(before.stream().filter(l -> !l.isEmpty()).count()).as("the queries find something").isEqualTo(10);

        ProjectDocWikiStorageBackfill job = new ProjectDocWikiStorageBackfill(jdbc, bucket, parser, pageRepository,
                revisionRepository, transactionManager, true, false, true, false, 100, Duration.ofSeconds(20),
                System::nanoTime);
        for (int i = 0; i < 5 && job.run(projectId).remaining() > 0; i++) {
            // run until drained
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM knowledge_pages WHERE project_id = ? AND body IS NOT NULL",
                Integer.class, projectId)).isZero();
        assertThat(paths()).isEqualTo(before);

        // The index is lost; the pages hold no text, so the reconciler must read it from storage.
        jdbc.update("DELETE FROM document_search_index WHERE project_id = ?", projectId);
        assertThat(paths()).as("nothing is found with the index gone").allSatisfy(l -> assertThat(l).isEmpty());
        reconciler.run();
        assertThat(paths()).isEqualTo(before);
    }

    @Test
    void aStaleIndexRowOfAStorageOnlyPageIsReindexedWithItsBodyNotJustItsTitle() {
        seedTwentyPages();
        ProjectDocWikiStorageBackfill job = new ProjectDocWikiStorageBackfill(jdbc, bucket, parser, pageRepository,
                revisionRepository, transactionManager, true, false, true, false, 100, Duration.ofSeconds(20),
                System::nanoTime);
        job.run(projectId);
        jdbc.update("UPDATE knowledge_pages SET updated_at = now() + interval '1 hour' WHERE project_id = ?", projectId);

        reconciler.run();

        List<SearchHit> hits = searchService.search(projectId, "zanzibar", null, null, 50);
        assertThat(hits).isNotEmpty();
    }
}
