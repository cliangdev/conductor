package com.conductor.knowledge;

import com.conductor.agent.Agent;
import com.conductor.agent.AgentRepository;
import com.conductor.agent.DefaultAgentSlugs;
import com.conductor.knowledge.domain.KnowledgeDomainRepository;
import com.conductor.knowledge.page.KnowledgePageRepository;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.WorkflowDefinitionRepository;
import com.conductor.entity.Project;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Plain-Mockito unit test (no Spring context, no Testcontainers) for the seeded read-only {@code wiki}
 * agent: seeding, idempotency, additive tool/config backfill, and prompt refresh only while unmodified.
 * The provisioner is wired as its own {@code self} so the REQUIRES_NEW insert path runs without a proxy.
 */
class WikiAgentSeedTest {

    private static final String PROJECT = "p1";

    private final ObjectMapper mapper = new ObjectMapper();
    private AgentRepository agents;
    private KnowledgeWorkflowProvisioner provisioner;
    private Agent stored;

    @BeforeEach
    void setUp() {
        agents = mock(AgentRepository.class);
        ProjectRepository projects = mock(ProjectRepository.class);
        lenient().when(projects.findById(anyString())).thenReturn(Optional.of(new Project()));
        provisioner = new KnowledgeWorkflowProvisioner(mock(WorkflowDefinitionRepository.class), projects,
                mock(KnowledgePageRepository.class), mock(KnowledgePageService.class), agents,
                mock(KnowledgeDomainRepository.class), mapper);
        provisioner.self = provisioner;
        stored = null;
        when(agents.findByProjectIdAndSlug(anyString(), anyString())).thenAnswer(inv -> {
            String slug = inv.getArgument(1);
            return DefaultAgentSlugs.WIKI.equals(slug) ? Optional.ofNullable(stored) : Optional.empty();
        });
        when(agents.save(any(Agent.class))).thenAnswer(inv -> {
            Agent a = inv.getArgument(0);
            if (DefaultAgentSlugs.WIKI.equals(a.getSlug())) {
                stored = a;
            }
            return a;
        });
    }

    private void seed() {
        provisioner.insertWikiAgentInNewTx(PROJECT);
    }

    private static String sha(String s) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
    }

    private Map<String, Object> config() throws Exception {
        return mapper.readValue(stored.getConfigJson(), new TypeReference<>() { });
    }

    private List<String> tools() throws Exception {
        return mapper.readValue(stored.getToolIds(), new TypeReference<>() { });
    }

    /** Runs only the wiki seed path of provision() by seeding through the public insert/backfill flow. */
    private void reprovision() {
        try {
            var m = KnowledgeWorkflowProvisioner.class.getDeclaredMethod("seedWikiAgent", String.class);
            m.setAccessible(true);
            m.invoke(provisioner, PROJECT);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void seedsReadOnlyAddressableApiAgent() throws Exception {
        reprovision();

        assertThat(stored.getSlug()).isEqualTo("wiki");
        assertThat(stored.getName()).isEqualTo("Wiki");
        assertThat(stored.getProvider()).isEqualTo("claude");
        assertThat(stored.getState()).isEqualTo("ACTIVE");
        assertThat(tools()).containsExactlyInAnyOrder("knowledge:search_knowledge",
                "knowledge:read_knowledge_pages", "knowledge:list_knowledge_domains", "memory:search_memory");
        assertThat(config()).containsEntry("runtime", "api").containsEntry("maxToolTurns", 12)
                .containsEntry("addressable", true)
                .containsEntry("seededPromptHash", sha(stored.getSystemPrompt()));
        assertThat(DefaultAgentSlugs.isDefault("wiki")).isTrue();
    }

    @Test
    void reprovisioningIsIdempotent() {
        reprovision();
        reprovision();

        verify(agents, times(1)).save(any(Agent.class));
    }

    @Test
    void backfillsMissingToolsAndConfigKeepingCustomOnes() throws Exception {
        reprovision();
        stored.setToolIds(mapper.writeValueAsString(List.of("knowledge:search_knowledge", "custom:tool")));
        stored.setConfigJson(mapper.writeValueAsString(Map.of("maxToolTurns", 30,
                "seededPromptHash", sha(stored.getSystemPrompt()))));

        reprovision();

        assertThat(new ArrayList<>(tools())).contains("custom:tool", "memory:search_memory",
                "knowledge:read_knowledge_pages");
        assertThat(config()).containsEntry("runtime", "api").containsEntry("addressable", true)
                .containsEntry("maxToolTurns", 30);
    }

    @Test
    void refreshesPromptOnlyWhileItMatchesTheSeededHash() throws Exception {
        reprovision();
        String current = stored.getSystemPrompt();

        // A previously shipped prompt (matches the stamp) is refreshed to the current resource.
        String old = "old shipped prompt";
        stored.setSystemPrompt(old);
        stored.setConfigJson(mapper.writeValueAsString(Map.of("runtime", "api", "maxToolTurns", 12,
                "addressable", true, "seededPromptHash", sha(old))));
        reprovision();
        assertThat(stored.getSystemPrompt()).isEqualTo(current);
        assertThat(config()).containsEntry("seededPromptHash", sha(current));

        // An operator edit stays byte-identical.
        String edited = "Our own wiki prompt.";
        stored.setSystemPrompt(edited);
        reprovision();
        assertThat(stored.getSystemPrompt()).isEqualTo(edited);
    }

    @Test
    void leavesAUserCreatedWikiAgentUntouched() throws Exception {
        Agent mine = new Agent();
        mine.setProjectId(PROJECT);
        mine.setSlug("wiki");
        mine.setSystemPrompt("my prompt");
        mine.setToolIds(mapper.writeValueAsString(List.of("custom:tool")));
        mine.setConfigJson(mapper.writeValueAsString(Map.of("maxToolTurns", 3)));
        stored = mine;

        reprovision();

        assertThat(tools()).containsExactly("custom:tool");
        assertThat(config()).containsOnlyKeys("maxToolTurns");
        assertThat(stored.getSystemPrompt()).isEqualTo("my prompt");
        verify(agents, times(0)).save(any(Agent.class));
        assertThat(KnowledgeWorkflowProvisioner.isSeededWikiAgent(mine)).isFalse();
    }

    @Test
    void ensureWikiAgentInsertsWhenMissingAndSkipsWhenPresent() {
        provisioner.ensureWikiAgent(PROJECT);
        assertThat(stored).isNotNull();
        verify(agents, times(1)).save(any(Agent.class));

        provisioner.ensureWikiAgent(PROJECT);
        verify(agents, times(1)).save(any(Agent.class));
    }

    @Test
    void ensureWikiAgentIsFailSoft() {
        when(agents.save(any(Agent.class))).thenThrow(new IllegalStateException("db down"));
        provisioner.ensureWikiAgent(PROJECT); // must not throw
        assertThat(stored).isNull();
    }
}
