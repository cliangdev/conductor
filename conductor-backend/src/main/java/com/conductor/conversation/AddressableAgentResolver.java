package com.conductor.conversation;

import com.conductor.agent.Agent;
import com.conductor.agent.AgentRepository;
import com.conductor.agent.DefaultAgentSlugs;
import com.conductor.exception.ConflictException;
import com.conductor.knowledge.KnowledgeWorkflowProvisioner;
import com.conductor.service.ProjectSettingsService;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Optional;

/**
 * Resolves a human-typed agent reference (a Discord {@code @mention} target, an API {@code agent}
 * field, or nothing at all) to exactly one addressable {@link Agent} in a project. "Addressable" means
 * {@code state = ACTIVE} AND {@link Agent#isAddressable()} -- an agent must opt in via
 * {@code configJson.addressable} before a human can talk to it directly; a workflow-only agent stays
 * unreachable here even if ACTIVE.
 */
@Component
public class AddressableAgentResolver {

    /** 409 detail when the {@code wiki} agent is asked for in a workspace without Knowledge enabled. */
    public static final String KNOWLEDGE_NOT_SET_UP = "Knowledge is not set up for this workspace";

    private final AgentRepository agentRepository;
    private final CoordinatorProvisioner coordinatorProvisioner;
    private final KnowledgeWorkflowProvisioner knowledgeProvisioner;
    private final ProjectSettingsService projectSettingsService;

    public AddressableAgentResolver(AgentRepository agentRepository,
                                    CoordinatorProvisioner coordinatorProvisioner,
                                    KnowledgeWorkflowProvisioner knowledgeProvisioner,
                                    ProjectSettingsService projectSettingsService) {
        this.agentRepository = agentRepository;
        this.coordinatorProvisioner = coordinatorProvisioner;
        this.knowledgeProvisioner = knowledgeProvisioner;
        this.projectSettingsService = projectSettingsService;
    }

    /**
     * @param nameOrNull a slug, a display name, or blank/null for the default -- the
     *                    {@value DefaultAgentSlugs#CEO} slug. Every conversation flow resolves before it
     *                    creates anything, so this is the chokepoint that self-heals the default CEO
     *                    agent -- a fresh (or CEO-deleted) project resolves successfully on its very
     *                    first request instead of 404ing until something else happens to provision.
     *                    Matching is case-insensitive, slug first (unique per project, so at most one
     *                    match), then display name. A name matching several agents resolves to whichever
     *                    one's slug exactly equals the attempted name; if none does, it's ambiguous.
     */
    public Agent resolve(String projectId, String nameOrNull) {
        coordinatorProvisioner.ensureProvisioned(projectId);
        String attempted = (nameOrNull == null || nameOrNull.isBlank())
                ? DefaultAgentSlugs.CEO : nameOrNull.trim();
        // The read-only wiki agent is seeded by the knowledge provisioner; self-heal it here for a
        // workspace that enabled Knowledge before it existed (or deleted it).
        if (DefaultAgentSlugs.WIKI.equalsIgnoreCase(attempted)) {
            if (!projectSettingsService.isKnowledgeEnabled(projectId)) {
                throw new ConflictException(KNOWLEDGE_NOT_SET_UP);
            }
            knowledgeProvisioner.ensureWikiAgent(projectId);
        }

        List<Agent> addressable = agentRepository.findByProjectId(projectId).stream()
                .filter(a -> "ACTIVE".equals(a.getState()) && a.isAddressable())
                .toList();

        Optional<Agent> slugMatch = addressable.stream()
                .filter(a -> a.getSlug().equalsIgnoreCase(attempted))
                .findFirst();
        if (slugMatch.isPresent()) {
            return slugMatch.get();
        }

        List<Agent> nameMatches = addressable.stream()
                .filter(a -> a.getName() != null && a.getName().equalsIgnoreCase(attempted))
                .toList();
        if (nameMatches.isEmpty()) {
            throw AgentNotAddressableException.notFound(attempted);
        }
        if (nameMatches.size() == 1) {
            return nameMatches.get(0);
        }
        return nameMatches.stream()
                .filter(a -> a.getSlug().equals(attempted))
                .findFirst()
                .orElseThrow(() -> AgentNotAddressableException.ambiguous(
                        attempted, nameMatches.stream().map(Agent::getSlug).toList()));
    }
}
