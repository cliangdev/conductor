package com.conductor.search;

import com.conductor.entity.Project;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.User;
import com.conductor.knowledge.page.KnowledgeSearchService;
import com.conductor.knowledge.page.PageWrite;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.service.ProjectActor;
import com.conductor.service.ProjectDocService;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@Transactional
class SearchIndexProjectDocTest extends AbstractNoneWebIntegrationTest {

    @Autowired private ProjectDocService docService;
    @Autowired private KnowledgePageService pageService;
    @Autowired private KnowledgeSearchService wikiSearch;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private jakarta.persistence.EntityManager em;

    private User user;
    private String projectId;

    @BeforeEach
    void setUp() {
        user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("t-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);
        projectId = newProject();
    }

    private String newProject() {
        Project project = new Project();
        project.setName("Search Index");
        project.setKey("SI" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        return projectRepository.save(project).getId();
    }

    @Test
    void docSavedWithZebraIsFoundRightAfterTheSaveWithASnippet() {
        ProjectDoc doc = docService.createDoc(projectId, null, "Safari notes",
                "Intro line.\n\nThe zebra crossed the road at dawn.", ProjectActor.of(user));

        List<ProjectDoc> hits = docService.searchDocs(projectId, "zebra", 10);

        assertThat(hits).extracting(ProjectDoc::getId).containsExactly(doc.getId());
        assertThat(ProjectDocService.extractSnippet(hits.get(0).getContent(), "zebra")).containsIgnoringCase("zebra");
    }

    @Test
    void editRenameAndDeleteKeepTheIndexInStep() {
        ProjectDoc doc = docService.createDoc(projectId, null, "Plain", "nothing here", ProjectActor.of(user));
        em.flush();
        em.clear();
        docService.updateDoc(projectId, doc.getId(), "now there is a quokka", ProjectActor.of(user));
        assertThat(docService.searchDocs(projectId, "quokka", 10)).hasSize(1);

        docService.relocate(projectId, doc.getId(), "Wombat title", null, false);
        assertThat(docService.searchDocs(projectId, "wombat", 10)).hasSize(1);

        docService.updateDoc(projectId, doc.getId(), "quokka removed", ProjectActor.of(user));
        em.flush();
        em.clear();
        docService.deleteDoc(projectId, doc.getId(), ProjectActor.of(user));
        assertThat(docService.searchDocs(projectId, "quokka", 10)).isEmpty();
        assertThat(docService.searchDocs(projectId, "wombat", 10)).isEmpty();
    }

    @Test
    void aMemberOfAnotherWorkspaceGetsNoDocOrWikiResults() {
        docService.createDoc(projectId, null, "Private", "okapi migration plan", ProjectActor.of(user));
        pageService.batchWrite(projectId, List.of(new PageWrite("notes/okapi.md",
                "---\ntype: note\ntitle: Okapi\n---\n\nokapi wiki text", null, false)), List.of(), null);
        String other = newProject();

        assertThat(docService.searchDocs(other, "okapi", 10)).isEmpty();
        assertThat(wikiSearch.search(other, "okapi", null, null, null)).isEmpty();
        assertThat(docService.searchDocs(projectId, "okapi", 10)).hasSize(1);
        assertThat(wikiSearch.search(projectId, "okapi", null, null, null)).hasSize(1);
    }

    @Test
    void htmlDocWithSecretTokenInAScriptIsNotReturned() {
        docService.createDoc(projectId, null, "PRD", "<html><body><p>Launch plan</p>"
                + "<script>var k='secretToken';</script></body></html>", ProjectActor.of(user));

        assertThat(docService.searchDocs(projectId, "secretToken", 10)).isEmpty();
        assertThat(docService.searchDocs(projectId, "launch", 10)).hasSize(1);
    }
}
