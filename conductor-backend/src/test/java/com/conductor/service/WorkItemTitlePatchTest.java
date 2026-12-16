package com.conductor.service;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.exception.BusinessException;
import com.conductor.repository.WorkItemRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.OffsetDateTime;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

/** COND-178 (TP-53): a blank or whitespace title is refused with 400 and the old title is kept. */
@ExtendWith(MockitoExtension.class)
class WorkItemTitlePatchTest {

    @Mock
    private WorkItemRepository workItemRepository;
    @Mock
    private ProjectSecurityService projectSecurityService;
    @Mock
    private PublishBundleGuard publishBundleGuard;
    @Mock
    private WorkItemWorkflowService workItemWorkflowService;

    @InjectMocks
    private WorkItemService workItemService;

    private User caller;
    private WorkItem item;

    @BeforeEach
    void setUp() {
        caller = new User();
        caller.setId("user-1");
        Project project = new Project();
        project.setId("proj-1");
        project.setKey("TEST");
        item = new WorkItem();
        item.setId("issue-1");
        item.setProject(project);
        item.setType("PRD");
        item.setTitle("Old title");
        item.setCurrentStatus("DRAFT");
        item.setSequenceNumber(1);
        item.setCreatedAt(OffsetDateTime.now());
        item.setUpdatedAt(OffsetDateTime.now());
        lenient().when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        lenient().when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(item));
        lenient().when(workItemRepository.save(org.mockito.ArgumentMatchers.any(WorkItem.class)))
                .thenAnswer(i -> i.getArgument(0));
    }

    @Test
    void blankTitleIsRefusedAndOldTitleKept() {
        for (String blank : new String[] {"", "   ", "\t\n"}) {
            assertThatThrownBy(() -> workItemService.patchWorkItem(
                    "proj-1", "issue-1", blank, null, null, null, null, null, caller))
                    .isInstanceOf(BusinessException.class)
                    .hasMessage("A title is required");
            assertThat(item.getTitle()).isEqualTo("Old title");
        }
    }

    @Test
    void nonBlankTitleIsTrimmedAndSaved() {
        workItemService.patchWorkItem("proj-1", "issue-1", "  New title  ", null, null, null, null, null, caller);
        assertThat(item.getTitle()).isEqualTo("New title");
    }
}
