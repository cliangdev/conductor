package com.conductor.search;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.knowledge.page.KnowledgeSearchService;
import com.conductor.knowledge.page.PageWrite;
import com.conductor.knowledge.page.SearchHit;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** 20 pages, 10 queries: the old query (on knowledge_pages.search_vector, still in place) is the baseline. */
@Transactional
class SearchIndexWikiParityTest extends AbstractNoneWebIntegrationTest {

    private static final List<String> QUERIES = List.of("deploy", "rollback", "database migration", "alpha",
            "\"incident review\"", "billing -refund", "kubernetes OR docker", "onboarding checklist", "latency", "zzzmissing");

    private static final String[] WORDS = {"deploy", "rollback", "database", "migration", "alpha", "incident",
            "review", "billing", "refund", "kubernetes", "docker", "onboarding", "checklist", "latency"};

    @Autowired private KnowledgePageService pageService;
    @Autowired private KnowledgeSearchService searchService;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private EntityManager em;

    @Test
    void sameQueriesReturnTheSamePagesInTheSameOrderAsTheOldVector() {
        User user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("t-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Parity");
        project.setKey("PA" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        String projectId = projectRepository.save(project).getId();

        List<PageWrite> writes = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            String w1 = WORDS[i % WORDS.length];
            String w2 = WORDS[(i * 3 + 1) % WORDS.length];
            String body = ("Page " + i + " covers " + w1 + " and " + w2 + ". ").repeat(1 + i % 4)
                    + "Further notes on " + WORDS[(i * 5 + 2) % WORDS.length] + ".";
            writes.add(new PageWrite("notes/p" + i + ".md", "---\ntype: note\ntitle: " + w1 + " page " + i
                    + "\ndescription: about " + w2 + "\n---\n\n" + body, null, false));
        }
        pageService.batchWrite(projectId, writes, List.of(), null);
        em.flush();

        List<List<String>> baseline = new ArrayList<>();
        for (String q : QUERIES) {
            baseline.add(oldQueryPaths(projectId, q));
        }
        assertThat(baseline.stream().filter(l -> !l.isEmpty()).count()).isGreaterThanOrEqualTo(7);

        for (int i = 0; i < QUERIES.size(); i++) {
            List<String> after = searchService.search(projectId, QUERIES.get(i), null, null, 20).stream()
                    .map(SearchHit::path).toList();
            assertThat(after).as(QUERIES.get(i)).isEqualTo(baseline.get(i));
        }
    }

    @SuppressWarnings("unchecked")
    private List<String> oldQueryPaths(String projectId, String q) {
        return em.createNativeQuery("""
                SELECT path FROM knowledge_pages
                WHERE project_id = :p AND deleted = false
                  AND search_vector @@ websearch_to_tsquery('english', :q)
                ORDER BY ts_rank(search_vector, websearch_to_tsquery('english', :q)) DESC, path
                LIMIT 20
                """).setParameter("p", projectId).setParameter("q", q).getResultList();
    }
}
