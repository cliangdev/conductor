package com.conductor.service;

import com.conductor.generated.model.WorkflowFieldView;
import com.conductor.generated.model.WorkflowTransitionView;
import com.conductor.generated.model.WorkflowView;
import com.conductor.repository.WorkItemRepository;
import com.conductor.repository.WorkflowDefinitionRepository;
import com.conductor.repository.WorkflowDefinitionVersionRepository;
import com.conductor.workflow.lifecycle.Statechart;
import com.conductor.workflow.lifecycle.WorkflowDefinitionResolver;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.io.InputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** The view a page loads must carry everything the review bar needs; a missing field there is a missing button. */
class WorkflowViewServiceTest {

    @Test
    void theViewCarriesEachGatedEdgesReviewOutcomes() throws Exception {
        WorkflowDefinitionResolver resolver = mock(WorkflowDefinitionResolver.class);
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        when(security.isProjectMember(eq("p1"), eq("u1"))).thenReturn(true);
        try (InputStream in = getClass().getResourceAsStream("/schema/examples/marketing.workflow.json")) {
            when(resolver.resolveRequired(eq("p1"), eq("MARKETING"), any()))
                    .thenReturn(Statechart.parse(new ObjectMapper().readTree(in)));
        }
        WorkflowViewService service = new WorkflowViewService(resolver, security,
                mock(WorkflowDefinitionRepository.class), mock(WorkflowDefinitionVersionRepository.class),
                mock(WorkItemRepository.class));

        WorkflowView view = service.getView("p1", "MARKETING", null, "u1");

        WorkflowTransitionView approve = view.getTransitions().stream()
                .filter(t -> "IN_REVIEW".equals(t.getFrom()) && "APPROVED".equals(t.getTo()))
                .findFirst().orElseThrow();
        assertThat(approve.getRequiresReview()).isTrue();
        // Without these the review bar offers no verdict at all and renders nothing.
        assertThat(approve.getReviewOutcomes()).containsExactly("approve", "request_changes");
        WorkflowTransitionView submit = view.getTransitions().stream()
                .filter(t -> "DRAFT".equals(t.getFrom())).findFirst().orElseThrow();
        assertThat(submit.getReviewOutcomes()).isNullOrEmpty();
    }

    @Test
    void theViewCarriesDeclaredFieldsAndTheDueLabel() throws Exception {
        WorkflowViewService service = serviceFor("marketing-changes", "MARKETING_CHANGES");

        WorkflowView view = service.getView("p1", "MARKETING_CHANGES", null, "u1");

        assertThat(view.getDueLabel()).isEqualTo("Review on");
        assertThat(view.getFields()).extracting("key").startsWith("hypothesis", "baseline");
        WorkflowFieldView verdict = view.getFields().stream()
                .filter(f -> "verdict".equals(f.getKey())).findFirst().orElseThrow();
        assertThat(verdict.getType()).isEqualTo("enum");
        assertThat(verdict.getOptions()).containsExactly("worked", "did_not_work", "no_effect", "expected", "inconclusive");
        assertThat(verdict.getRequiredIn()).containsExactly("REVIEWED");
    }

    @Test
    void aWorkflowWithoutFieldsOmitsThem() throws Exception {
        WorkflowView view = serviceFor("marketing", "MARKETING").getView("p1", "MARKETING", null, "u1");

        assertThat(view.getFields()).isNullOrEmpty();
        assertThat(view.getDueLabel()).isNull();
    }

    @Test
    void theViewCarriesDeclaredPropertiesPreservingEmptyVersusAbsent() throws Exception {
        assertThat(serviceFor("task", "TASK").getView("p1", "TASK", null, "u1").getProperties())
                .extracting(Object::toString).containsExactly("priority", "milestone", "parent", "dependencies");
        assertThat(serviceFor("creators", "CREATORS").getView("p1", "CREATORS", null, "u1").getProperties()).isEmpty();
    }

    @Test
    void anUnknownDeclaredPropertyIsSkippedNotFatal() throws Exception {
        WorkflowDefinitionResolver resolver = mock(WorkflowDefinitionResolver.class);
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        when(security.isProjectMember(eq("p1"), eq("u1"))).thenReturn(true);
        com.fasterxml.jackson.databind.node.ObjectNode json;
        try (InputStream in = getClass().getResourceAsStream("/schema/examples/task.workflow.json")) {
            json = (com.fasterxml.jackson.databind.node.ObjectNode) new ObjectMapper().readTree(in);
        }
        json.putArray("properties").add("priority").add("bogus").add("parent");
        when(resolver.resolveRequired(eq("p1"), eq("TASK"), any())).thenReturn(Statechart.parse(json));
        WorkflowViewService service = new WorkflowViewService(resolver, security,
                mock(WorkflowDefinitionRepository.class), mock(WorkflowDefinitionVersionRepository.class),
                mock(WorkItemRepository.class));

        WorkflowView view = service.getView("p1", "TASK", null, "u1");

        assertThat(view.getProperties()).extracting(Object::toString).containsExactly("priority", "parent");
    }

    @Test
    void aListWithOnlyUnknownPropertiesIsNullSoTheUiInfers() throws Exception {
        WorkflowDefinitionResolver resolver = mock(WorkflowDefinitionResolver.class);
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        when(security.isProjectMember(eq("p1"), eq("u1"))).thenReturn(true);
        com.fasterxml.jackson.databind.node.ObjectNode json;
        try (InputStream in = getClass().getResourceAsStream("/schema/examples/task.workflow.json")) {
            json = (com.fasterxml.jackson.databind.node.ObjectNode) new ObjectMapper().readTree(in);
        }
        json.putArray("properties").add("bogus");
        when(resolver.resolveRequired(eq("p1"), eq("TASK"), any())).thenReturn(Statechart.parse(json));
        WorkflowViewService service = new WorkflowViewService(resolver, security,
                mock(WorkflowDefinitionRepository.class), mock(WorkflowDefinitionVersionRepository.class),
                mock(WorkItemRepository.class));

        assertThat(service.getView("p1", "TASK", null, "u1").getProperties()).isNull();
    }

    private WorkflowViewService serviceFor(String example, String slug) throws Exception {
        WorkflowDefinitionResolver resolver = mock(WorkflowDefinitionResolver.class);
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        when(security.isProjectMember(eq("p1"), eq("u1"))).thenReturn(true);
        try (InputStream in = getClass().getResourceAsStream("/schema/examples/" + example + ".workflow.json")) {
            when(resolver.resolveRequired(eq("p1"), eq(slug), any()))
                    .thenReturn(Statechart.parse(new ObjectMapper().readTree(in)));
        }
        return new WorkflowViewService(resolver, security,
                mock(WorkflowDefinitionRepository.class), mock(WorkflowDefinitionVersionRepository.class),
                mock(WorkItemRepository.class));
    }
}
