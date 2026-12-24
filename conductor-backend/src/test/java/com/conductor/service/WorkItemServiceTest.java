package com.conductor.service;

import com.conductor.service.publish.PublishPlatformRegistry;
import com.conductor.service.publish.tasks.PublishTaskArmer;
import com.conductor.entity.WorkItem;
import com.conductor.entity.MemberRole;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectMember;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ForbiddenException;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.signal.Signal;
import com.conductor.signal.SignalBus;
import com.conductor.signal.SignalTypes;
import com.conductor.workflow.lifecycle.Statechart;
import com.conductor.workflow.lifecycle.StatechartTransition;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Spy;
import org.mockito.Mock;
import org.mockito.Mockito;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import java.io.InputStream;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class WorkItemServiceTest {

    @Mock
    private WorkItemRepository workItemRepository;

    @Mock
    private ProjectRepository projectRepository;

    @Mock
    private ProjectSecurityService projectSecurityService;


    @Mock
    private SignalBus signalBus;

    @Mock
    private CommentRepository commentRepository;

    @Mock
    private UserRepository userRepository;

    @Mock
    private WorkItemWorkflowService workItemWorkflowService;

    @Mock
    private AssetService assetService;

    @Mock
    private NativeHandoffService nativeHandoffService;

    @Mock
    private PublishBundleGuard publishBundleGuard;

    @Mock
    private PublishTargetService publishTargetService;

    /** Real, not mocked: the registry is static data, and a mock would answer "not publishing" for every Workflow. */
    @Spy
    private PublishPlatformRegistry platformRegistry = new PublishPlatformRegistry();

    @Mock
    private PublishTaskArmer publishTaskArmer;

    @Mock
    private PostScheduleValidator postScheduleValidator;

    @Mock
    private WorkItemHierarchyService hierarchyService;

    @Mock
    private MilestoneService milestoneService;

    @Mock
    private ApplicationEventPublisher eventPublisher;

    @Mock
    private StorageService storageService;

    @InjectMocks
    private WorkItemService workItemService;

    private User caller;
    private Project project;
    private WorkItem testIssue;

    @BeforeEach
    void setUp() {
        caller = new User();
        caller.setId("user-1");
        caller.setEmail("user@example.com");

        project = new Project();
        project.setId("proj-1");
        project.setName("Test Project");
        project.setKey("TEST");
        project.setCreatedBy(caller);
        project.setCreatedAt(OffsetDateTime.now());
        project.setUpdatedAt(OffsetDateTime.now());

        testIssue = new WorkItem();
        testIssue.setId("issue-1");
        testIssue.setProject(project);
        testIssue.setType("PRD");
        testIssue.setTitle("Test Issue");
        testIssue.setWorkflow("ENGINEERING");
        testIssue.setWorkflowVersion(1);
        testIssue.setCurrentStatus("DRAFT");
        testIssue.setSequenceNumber(1);
        testIssue.setCreatedBy(caller);
        testIssue.setCreatedAt(OffsetDateTime.now());
        testIssue.setUpdatedAt(OffsetDateTime.now());

        // A status change resolves the bound Workflow to enrich the notification; back it with the seeded
        // ENGINEERING statechart. Lenient because read-only / create tests never reach that path.
        lenient().when(workItemWorkflowService.resolveFor(any(), any())).thenReturn(engineeringStatechart());
        lenient().when(workItemWorkflowService.resolveFor(any(), any(), any())).thenReturn(engineeringStatechart());
    }

    private static Statechart engineeringStatechart() {
        try (InputStream in =
                     WorkItemServiceTest.class.getResourceAsStream("/schema/examples/engineering.workflow.json")) {
            return Statechart.parse(new ObjectMapper().readTree(in));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * Re-sending the current status is a no-op, not an invalid transition. A file sync or a retried request
     * carries whatever status it last saw; a 400 here made the daemon queue and replay it, and a replayed
     * "DRAFT" against a Post that had since been scheduled was accepted as an Unschedule.
     */
    @Test
    void patchingTheCurrentStatusIsANoOp() {
        testIssue.setCurrentStatus("SCHEDULED");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        WorkItem result = workItemService.patchWorkItem(
                "proj-1", "issue-1", "New title", null, "SCHEDULED", null, null, null, caller);

        assertThat(result.getCurrentStatus()).isEqualTo("SCHEDULED");
        assertThat(result.getTitle()).isEqualTo("New title");
        verify(workItemWorkflowService, never()).validateTransition(any(), any(), any());
        verify(nativeHandoffService, never()).unschedule(any());
        verify(nativeHandoffService, never()).handoffForPost(any());
    }

    // --- native-lane handoff wiring (T4.5) ---

    /**
     * Entering the scheduled status must hand off native-lane targets, so a Facebook/YouTube post whose fire
     * time is inside the platform window is actually given to the platform.
     */
    @Test
    void enteringScheduledHandsOffNativeTargets() {
        testIssue.setCurrentStatus("APPROVED");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, "SCHEDULED", null, null, null, caller);

        // Revoked rows come back before the re-stamp and the hand-off, so both see them as PENDING.
        org.mockito.InOrder inOrder = org.mockito.Mockito.inOrder(publishTargetService, nativeHandoffService);
        inOrder.verify(publishTargetService).reviveRevokedTargets(testIssue);
        inOrder.verify(publishTargetService).restampFireTimes(testIssue);
        inOrder.verify(nativeHandoffService).handoffForPost(testIssue);
        verify(nativeHandoffService, never()).unschedule(any());
    }

    /** Publish-on-approval: entering the scheduled status is what sets the time, and leaving it forgets it. */
    @Test
    void publishOnApprovalStampsTheEarliestFireTimeOnEnteringScheduled_andClearsItOnLeaving() {
        testIssue.setCurrentStatus("APPROVED");
        testIssue.setPublishOnApproval(true);
        testIssue.setScheduledFor(null);
        OffsetDateTime earliest = OffsetDateTime.parse("2026-09-10T10:11:00Z");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(publishTargetService.earliestFireTime(testIssue)).thenReturn(earliest);

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, "SCHEDULED", null, null, null, caller);
        assertThat(testIssue.getScheduledFor()).isEqualTo(earliest);
        org.mockito.InOrder inOrder = org.mockito.Mockito.inOrder(publishTargetService, nativeHandoffService);
        inOrder.verify(publishTargetService).earliestFireTime(testIssue);
        inOrder.verify(publishTargetService).restampFireTimes(testIssue);
        inOrder.verify(nativeHandoffService).handoffForPost(testIssue);

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, "APPROVED", null, null, null, caller);
        assertThat(testIssue.getScheduledFor()).isNull();
    }

    /**
     * Leaving the scheduled status must revoke first. A handed-off post already exists on the platform, so an
     * unschedule/edit-revert that skipped revocation would still go live.
     */
    @Test
    void leavingScheduledRevokesBeforeTheStatusChange() {
        testIssue.setCurrentStatus("SCHEDULED");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, "APPROVED", null, null, null, caller);

        InOrder inOrder = Mockito.inOrder(nativeHandoffService, workItemRepository);
        inOrder.verify(nativeHandoffService).unschedule(testIssue);
        inOrder.verify(workItemRepository).save(testIssue);
        verify(nativeHandoffService, never()).handoffForPost(any());
    }

    // --- the schedule is editable through review, approval and scheduling itself (re-timing) -----

    /** (a) A terminal Post's time cannot change at all — its publish record is done and immutable. */
    @Test
    void reschedulingATerminalPostIsRefused() {
        testIssue.setCurrentStatus("DONE");
        OffsetDateTime original = OffsetDateTime.parse("2026-09-01T10:00:00Z");
        testIssue.setScheduledFor(original);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        assertThatThrownBy(() -> workItemService.patchWorkItem("proj-1", "issue-1", null, null, null, null,
                OffsetDateTime.parse("2026-09-02T10:00:00Z"), null, caller))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("already published")
                .hasMessageContaining("its time cannot change");

        assertThat(testIssue.getScheduledFor()).isEqualTo(original);
        verifyNoInteractions(nativeHandoffService, publishTargetService, postScheduleValidator);
        verify(workItemRepository, never()).save(any());
    }

    /** (b) A valid re-time of a Scheduled Post revokes its hand-offs, then re-enters the status. */
    @Test
    void reschedulingAScheduledPostRevokesAndReenters() {
        testIssue.setCurrentStatus("SCHEDULED");
        testIssue.setScheduledFor(OffsetDateTime.parse("2026-09-01T10:00:00Z"));
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(postScheduleValidator.inspect(testIssue)).thenReturn(List.of());
        OffsetDateTime moved = OffsetDateTime.parse("2026-09-05T10:00:00Z");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, null, null, moved, null, caller);

        assertThat(testIssue.getScheduledFor()).isEqualTo(moved);
        InOrder inOrder = Mockito.inOrder(postScheduleValidator, nativeHandoffService, publishTargetService);
        inOrder.verify(postScheduleValidator).inspect(testIssue);
        inOrder.verify(nativeHandoffService).unschedule(testIssue);
        // The same-transaction variants, not the REQUIRES_NEW ones: the revoke just above is still
        // uncommitted in this same transaction, and a REQUIRES_NEW read would never see it.
        inOrder.verify(publishTargetService).reviveRevokedTargetsInSameTransaction(testIssue);
        inOrder.verify(publishTargetService).restampFireTimesInSameTransaction(testIssue);
        inOrder.verify(nativeHandoffService).handoffForPost(testIssue);
        verify(publishTargetService, never()).reviveRevokedTargets(any());
        verify(publishTargetService, never()).restampFireTimes(any());
    }

    /** (b) An invalid re-time is refused with the gate's own message; nothing is revoked or changed. */
    @Test
    void reschedulingAScheduledPostToAnInvalidTimeIsRefusedAndChangesNothing() {
        testIssue.setCurrentStatus("SCHEDULED");
        OffsetDateTime original = OffsetDateTime.parse("2026-09-01T10:00:00Z");
        testIssue.setScheduledFor(original);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(postScheduleValidator.inspect(testIssue)).thenReturn(
                List.of(com.conductor.service.publish.PublishFinding.blocker(
                        PostScheduleValidator.FIRE_TIME_TOO_SOON, "That time is too soon.")));
        OffsetDateTime tooSoon = OffsetDateTime.parse("2026-09-01T10:05:00Z");

        assertThatThrownBy(() -> workItemService.patchWorkItem("proj-1", "issue-1", null, null, null, null,
                tooSoon, null, caller))
                .isInstanceOf(com.conductor.exception.UnprocessableEntityException.class)
                .hasMessageContaining("That time is too soon.");

        assertThat(testIssue.getScheduledFor()).isEqualTo(original);
        verify(nativeHandoffService, never()).unschedule(any());
        verify(workItemRepository, never()).save(any());
    }

    /** (c) In every other status a schedule change just applies — no gate, no revert. */
    @Test
    void reschedulingAnApprovedPostJustAppliesTheNewTime() {
        testIssue.setCurrentStatus("APPROVED");
        testIssue.setScheduledFor(OffsetDateTime.parse("2026-09-01T10:00:00Z"));
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        OffsetDateTime moved = OffsetDateTime.parse("2026-09-08T10:00:00Z");

        WorkItem result = workItemService.patchWorkItem("proj-1", "issue-1", null, null, null, null,
                moved, null, caller);

        assertThat(result.getCurrentStatus()).isEqualTo("APPROVED");
        assertThat(result.getScheduledFor()).isEqualTo(moved);
        verifyNoInteractions(nativeHandoffService, postScheduleValidator);
    }

    /** Deleting a scheduled Post must not leave a live post behind on the platform. */
    @Test
    void deletingAWorkItemRevokesAnyNativeHandoff() {
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        workItemService.deleteWorkItem("proj-1", "issue-1", caller);

        InOrder inOrder = Mockito.inOrder(nativeHandoffService, publishTargetService, workItemRepository);
        inOrder.verify(nativeHandoffService).unschedule(testIssue);
        // Destinations go before the Post, or Hibernate refuses the flush for a Post still in flight.
        inOrder.verify(publishTargetService).deleteAllForWorkItem("issue-1");
        inOrder.verify(workItemRepository).delete(testIssue);
    }

    private ProjectMember memberAs(MemberRole role) {
        ProjectMember member = new ProjectMember();
        member.setProject(project);
        member.setUser(caller);
        member.setRole(role);
        return member;
    }

    @Test
    void createIssueSetsInitialStatusFromWorkflow() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(projectRepository.findById("proj-1")).thenReturn(Optional.of(project));
        when(workItemRepository.findMaxSequenceNumberByProjectId("proj-1")).thenReturn(0);
        when(workItemWorkflowService.initialStatus("proj-1", "ENGINEERING")).thenReturn("DRAFT");
        when(workItemRepository.save(any(WorkItem.class))).thenAnswer(invocation -> {
            WorkItem i = invocation.getArgument(0);
            if (i.getId() == null) i.setId("new-issue-id");
            if (i.getCreatedAt() == null) i.setCreatedAt(OffsetDateTime.now());
            if (i.getUpdatedAt() == null) i.setUpdatedAt(OffsetDateTime.now());
            if (i.getSequenceNumber() == null) i.setSequenceNumber(1);
            return i;
        });

        WorkItem response = workItemService.createWorkItem("proj-1", "PRD", "My PRD", null, null, caller);

        ArgumentCaptor<WorkItem> captor = ArgumentCaptor.forClass(WorkItem.class);
        verify(workItemRepository).save(captor.capture());
        WorkItem saved = captor.getValue();

        // The project row is locked before the sequence is read, so concurrent creates cannot both take
        // MAX+1 and collide on uq_work_items_project_sequence.
        verify(projectRepository).lockForSequence("proj-1");
        assertThat(saved.getCurrentStatus()).isEqualTo("DRAFT");
        assertThat(saved.getType()).isEqualTo("PRD");
        assertThat(saved.getTitle()).isEqualTo("My PRD");
        assertThat(saved.getWorkflow()).isEqualTo("ENGINEERING");
        assertThat(response.getCurrentStatus()).isEqualTo("DRAFT");
        // type is validated against the bound Workflow at creation
        verify(workItemWorkflowService).validateType("proj-1", "ENGINEERING", "PRD");
    }

    @Test
    void createIssueThrowsForbiddenForNonMember() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(false);

        assertThatThrownBy(() -> workItemService.createWorkItem("proj-1", "PRD", "title", null, null, caller))
                .isInstanceOf(ForbiddenException.class);
    }

    // --- ProjectActor overload (V125: machine-attributed Work Items, e.g. coordinator:create_work_item) ---

    @Test
    void createWorkItemPublishesExactlyOneCreatedSignal() {
        when(projectRepository.findById("proj-1")).thenReturn(Optional.of(project));
        when(workItemRepository.findMaxSequenceNumberByProjectId("proj-1")).thenReturn(0);
        when(workItemWorkflowService.initialStatus("proj-1", "ENGINEERING")).thenReturn("DRAFT");
        when(workItemRepository.save(any(WorkItem.class))).thenAnswer(inv -> {
            WorkItem i = inv.getArgument(0);
            i.setId("new-id");
            return i;
        });

        workItemService.createWorkItem("proj-1", "PRD", "Brand new", null, null, ProjectActor.agent("Agent (ceo)"));

        ArgumentCaptor<Signal> captor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus, times(1)).publish(captor.capture());
        Signal signal = captor.getValue();
        assertThat(signal.type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_CREATED);
        assertThat(signal.payload()).containsEntry("workItemId", "new-id");
        assertThat(signal.payload()).containsEntry("workItemTitle", "Brand new");
        assertThat(signal.payload()).containsEntry("toStatus", "DRAFT");
        assertThat(signal.payload()).containsEntry("toStatusLabel", "Draft");
        assertThat(signal.payload()).containsEntry("createdBy", "Agent (ceo)");
    }

    @Test
    void aFailingSignalBusNeverFailsTheCreate() {
        when(projectRepository.findById("proj-1")).thenReturn(Optional.of(project));
        when(workItemRepository.findMaxSequenceNumberByProjectId("proj-1")).thenReturn(0);
        when(workItemWorkflowService.initialStatus("proj-1", "ENGINEERING")).thenReturn("DRAFT");
        when(workItemRepository.save(any(WorkItem.class))).thenAnswer(inv -> inv.getArgument(0));
        doThrow(new IllegalStateException("config lookup down")).when(signalBus).publish(any());

        WorkItem created = workItemService.createWorkItem("proj-1", "PRD", "t", null, null, ProjectActor.agent("A"));

        assertThat(created.getTitle()).isEqualTo("t");
        verify(signalBus).publish(any());
    }

    @Test
    void createWorkItemStillPublishesCreatedSignalWhenTheWorkflowCannotBeResolved() {
        when(projectRepository.findById("proj-1")).thenReturn(Optional.of(project));
        when(workItemRepository.findMaxSequenceNumberByProjectId("proj-1")).thenReturn(0);
        when(workItemWorkflowService.initialStatus("proj-1", "ENGINEERING")).thenReturn("DRAFT");
        when(workItemRepository.save(any(WorkItem.class))).thenAnswer(inv -> {
            WorkItem i = inv.getArgument(0);
            i.setId("new-id");
            return i;
        });
        when(workItemWorkflowService.resolveFor(any(), any())).thenThrow(new IllegalStateException("no workflow"));

        workItemService.createWorkItem("proj-1", "PRD", "Brand new", null, null, ProjectActor.agent("Agent"));

        ArgumentCaptor<Signal> captor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(captor.capture());
        assertThat(captor.getValue().payload()).containsEntry("toStatus", "DRAFT")
                .containsEntry("publishes", "false").doesNotContainKey("toStatusLabel");
    }

    @Test
    void createWorkItemWithMachineActorSkipsMembershipCheckAndPersistsLabelAttribution() {
        when(projectRepository.findById("proj-1")).thenReturn(Optional.of(project));
        when(workItemRepository.findMaxSequenceNumberByProjectId("proj-1")).thenReturn(0);
        when(workItemWorkflowService.initialStatus("proj-1", "ENGINEERING")).thenReturn("DRAFT");
        when(workItemRepository.save(any(WorkItem.class))).thenAnswer(inv -> inv.getArgument(0));

        ProjectActor actor = ProjectActor.agent("Agent (ceo)");
        WorkItem created = workItemService.createWorkItem("proj-1", "PRD", "Agent-made PRD", null, null, actor);

        assertThat(created.getCreatedBy()).isNull();
        assertThat(created.getCreatedByLabel()).isEqualTo("Agent (ceo)");
        // A machine actor is never a project_members row -- verifying it never asks is the point.
        verify(projectSecurityService, never()).isProjectMember(any(), any());
    }

    @Test
    void createWorkItemWithHumanActorOverloadStillEnforcesMembership() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(false);

        ProjectActor actor = ProjectActor.of(caller);

        assertThatThrownBy(() -> workItemService.createWorkItem("proj-1", "PRD", "title", null, null, actor))
                .isInstanceOf(ForbiddenException.class);
    }

    @Test
    void createWorkItemWithHumanActorOverloadPersistsUserAttributionNotLabel() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(projectRepository.findById("proj-1")).thenReturn(Optional.of(project));
        when(workItemRepository.findMaxSequenceNumberByProjectId("proj-1")).thenReturn(0);
        when(workItemWorkflowService.initialStatus("proj-1", "ENGINEERING")).thenReturn("DRAFT");
        when(workItemRepository.save(any(WorkItem.class))).thenAnswer(inv -> inv.getArgument(0));

        WorkItem created = workItemService.createWorkItem("proj-1", "PRD", "Human PRD", null, null, ProjectActor.of(caller));

        assertThat(created.getCreatedBy()).isEqualTo(caller);
        assertThat(created.getCreatedByLabel()).isNull();
    }

    @Test
    void listIssuesFiltersByType() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findByProjectFiltered("proj-1", "PRD", null, null, null, null, false, null, null, null))
                .thenReturn(List.of(testIssue));

        List<WorkItem> results = workItemService.listWorkItemEntities("proj-1", "PRD", null, null, caller);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).getType()).isEqualTo("PRD");
    }

    @Test
    void listSearchesInSqlWithAnEscapedPatternAndAClampedPage() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.searchByProjectFiltered(any(), any(), any(), any(), any(), any(), anyBoolean(),
                any(), any(), any(), any(), any())).thenReturn(List.of(testIssue));

        List<WorkItem> found = workItemService.listWorkItemEntities("proj-1",
                new WorkItemService.ListFilter(null, null, null, null, null, "any", null, null, null, null, null,
                        "50%_Off\\", 5000), caller);

        assertThat(found).containsExactly(testIssue);
        org.mockito.ArgumentCaptor<org.springframework.data.domain.Pageable> page =
                org.mockito.ArgumentCaptor.forClass(org.springframework.data.domain.Pageable.class);
        verify(workItemRepository).searchByProjectFiltered(eq("proj-1"), any(), any(), any(), any(), any(),
                eq(false), any(), any(), any(), eq("%50\\%\\_off\\\\%"), page.capture());
        assertThat(page.getValue().getPageSize()).isEqualTo(100);
        verify(workItemRepository, never()).findByProjectFiltered(any(), any(), any(), any(), any(), any(),
                anyBoolean(), any(), any(), any());
    }

    @Test
    void aSearchByExactIdPutsThatItemFirstEvenWhenSortedByUpdated() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        com.conductor.entity.Project project = new com.conductor.entity.Project();
        project.setId("proj-1");
        project.setKey("COND");
        WorkItem exact = numbered(project, 1, 9);
        WorkItem newer = numbered(project, 10, 1);
        WorkItem newest = numbered(project, 11, 0);
        when(workItemRepository.searchByProjectFiltered(any(), any(), any(), any(), any(), any(), anyBoolean(),
                any(), any(), any(), any(), any())).thenReturn(List.of(exact, newest, newer));

        List<WorkItem> found = workItemService.listWorkItemEntities("proj-1",
                new WorkItemService.ListFilter(null, null, null, null, null, "any", null, null, null, null, "updated",
                        "cond-1", 20), caller);

        assertThat(found).containsExactly(exact, newest, newer);
    }

    private static WorkItem numbered(com.conductor.entity.Project project, int number, int daysOld) {
        WorkItem item = new WorkItem();
        item.setProject(project);
        item.setSequenceNumber(number);
        item.setUpdatedAt(java.time.OffsetDateTime.now().minusDays(daysOld));
        return item;
    }

    @Test
    void listWithoutSearchOrLimitKeepsUsingTheUnpagedQuery() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findByProjectFiltered("proj-1", null, null, null, null, null, false, null, null, null))
                .thenReturn(List.of(testIssue));

        assertThat(workItemService.listWorkItemEntities("proj-1", null, null, null, caller)).hasSize(1);
        verify(workItemRepository, never()).searchByProjectFiltered(any(), any(), any(), any(), any(), any(),
                anyBoolean(), any(), any(), any(), any(), any());
    }

    @Test
    void listIssuesFiltersByStatus() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findByProjectFiltered("proj-1", null, "DRAFT", null, null, null, false, null, null, null))
                .thenReturn(List.of(testIssue));

        List<WorkItem> results = workItemService.listWorkItemEntities("proj-1", null, "DRAFT", null, caller);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).getCurrentStatus()).isEqualTo("DRAFT");
    }

    @Test
    void listIssuesFiltersByTypeAndStatus() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findByProjectFiltered("proj-1", "PRD", "DRAFT", null, null, null, false, null, null, null))
                .thenReturn(List.of(testIssue));

        List<WorkItem> results = workItemService.listWorkItemEntities("proj-1", "PRD", "DRAFT", null, caller);

        assertThat(results).hasSize(1);
    }

    @Test
    void listIssuesFiltersByWorkflow() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findByProjectFiltered("proj-1", null, null, "ENGINEERING", null, null, false, null, null, null))
                .thenReturn(List.of(testIssue));

        List<WorkItem> results = workItemService.listWorkItemEntities("proj-1", null, null, "ENGINEERING", caller);

        assertThat(results).hasSize(1);
    }

    @Test
    void patchIssueValidTransitionDraftToInReviewSucceeds() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("IN_REVIEW");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        assertThat(testIssue.getCurrentStatus()).isEqualTo("IN_REVIEW");
        verify(workItemWorkflowService).validateTransition("proj-1", testIssue, "IN_REVIEW");
    }

    @Test
    void patchIssueInvalidTransitionDraftToReadyForDevelopmentThrows400() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        doThrow(new BusinessException("Invalid status transition from DRAFT to READY_FOR_DEVELOPMENT"))
                .when(workItemWorkflowService).validateTransition(any(), any(), any());

        String requestStatus = ("READY_FOR_DEVELOPMENT");

        assertThatThrownBy(() -> workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Invalid status transition from DRAFT to READY_FOR_DEVELOPMENT");
    }

    @Test
    void patchIssueInvalidTransitionReadyForDevelopmentToDraftThrows400() {
        testIssue.setCurrentStatus("READY_FOR_DEVELOPMENT");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        doThrow(new BusinessException("Invalid status transition from READY_FOR_DEVELOPMENT to DRAFT"))
                .when(workItemWorkflowService).validateTransition(any(), any(), any());

        String requestStatus = ("DRAFT");

        assertThatThrownBy(() -> workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Invalid status transition from READY_FOR_DEVELOPMENT to DRAFT");
    }

    @Test
    void patchIssueValidTransitionInReviewToReadyForDevelopment() {
        testIssue.setCurrentStatus("IN_REVIEW");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("READY_FOR_DEVELOPMENT");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        assertThat(testIssue.getCurrentStatus()).isEqualTo("READY_FOR_DEVELOPMENT");
    }

    @Test
    void patchIssueDraftToInReviewSucceeds() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        ProjectMember adminMember = new ProjectMember();
        adminMember.setRole(MemberRole.ADMIN);

        String requestStatus = ("IN_REVIEW");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        assertThat(testIssue.getCurrentStatus()).isEqualTo("IN_REVIEW");
    }

    @Test
    void patchIssueStatusChangeFiresSingleStatusChangedEvent() {
        testIssue.setCurrentStatus("IN_PROGRESS");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("CODE_REVIEW");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        ArgumentCaptor<Signal> signalCaptor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(signalCaptor.capture());

        Signal signal = signalCaptor.getValue();
        assertThat(signal.type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_STATUS_CHANGED);
        assertThat(signal.payload()).containsEntry("fromStatus", "IN_PROGRESS");
        assertThat(signal.payload()).containsEntry("toStatus", "CODE_REVIEW");
        assertThat(signal.payload()).containsEntry("toStatusLabel", "Code Review");
        assertThat(signal.payload()).containsEntry("toCategory", "in_progress");
    }

    @Test
    void aStatusChangeStampsItsContextThroughTheSharedHelperWithTheStatechartAlreadyResolved() {
        testIssue.setCurrentStatus("IN_PROGRESS");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, "CODE_REVIEW", null, null, null, caller);

        verify(workItemWorkflowService).stampItemContext(any(), org.mockito.ArgumentMatchers.eq("proj-1"),
                org.mockito.ArgumentMatchers.eq(testIssue), any(Statechart.class),
                org.mockito.ArgumentMatchers.eq(false));
    }

    @Test
    void patchIssueStatusChangeOmitsPrUrlFromMetadata() {
        // PR links live in github_pr Assets now; a human status change carries no prUrl.
        testIssue.setCurrentStatus("IN_PROGRESS");
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("CODE_REVIEW");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        ArgumentCaptor<Signal> signalCaptor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(signalCaptor.capture());

        assertThat(signalCaptor.getValue().payload()).doesNotContainKey("prUrl");
    }

    @Test
    void patchWorkItemByAMemberWhoCannotEditThrows403() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        org.mockito.Mockito.doThrow(new ForbiddenException("Requires the Editor role (or Admin)"))
                .when(projectSecurityService).requireEditor("proj-1", "user-1");

        assertThatThrownBy(() -> workItemService.patchWorkItem("proj-1", "issue-1", "new title", null, null, null,
                null, null, caller))
                .isInstanceOf(ForbiddenException.class)
                .hasMessageContaining("Editor role");
        verify(workItemRepository, never()).save(any());
    }

    @Test
    void createWorkItemByAMemberWhoCannotEditThrows403() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        org.mockito.Mockito.doThrow(new ForbiddenException("Requires the Editor role (or Admin)"))
                .when(projectSecurityService).requireEditor("proj-1", "user-1");

        assertThatThrownBy(() -> workItemService.createWorkItem("proj-1", "TASK", "t", null, null, null, caller))
                .isInstanceOf(ForbiddenException.class);
        verify(workItemRepository, never()).save(any());
    }

    @Test
    void deleteWorkItemByAMemberWhoCannotEditThrows403() {
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        org.mockito.Mockito.doThrow(new ForbiddenException("Requires the Editor role (or Admin)"))
                .when(projectSecurityService).requireEditor("proj-1", "user-1");

        assertThatThrownBy(() -> workItemService.deleteWorkItem("proj-1", "issue-1", caller))
                .isInstanceOf(ForbiddenException.class);
        verify(workItemRepository, never()).delete(any());
    }

    @Test
    void aMachineActorCreatesWithoutAnEditorCheck() {
        // Machine credentials are issued per project and act on its behalf: no member row to check.
        try {
            workItemService.createWorkItem("proj-1", "TASK", "t", null, null, null, ProjectActor.agent("Agent"));
        } catch (ForbiddenException e) {
            throw e; // would mean a machine was role-checked
        } catch (RuntimeException ignored) {
            // downstream collaborators are mocks; only the absence of the role check matters here
        }
        verify(projectSecurityService, never()).requireEditor(any(), any());
    }

    @Test
    void patchIssueToInProgressWithAssigneeIncludesAssigneeNameInMetadata() {
        testIssue.setCurrentStatus("READY_FOR_DEVELOPMENT");

        User assignee = new User();
        assignee.setId("assignee-1");
        assignee.setName("Alice Smith");
        assignee.setEmail("alice@example.com");
        testIssue.setAssignee(assignee);

        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("IN_PROGRESS");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        ArgumentCaptor<Signal> signalCaptor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(signalCaptor.capture());

        Signal signal = signalCaptor.getValue();
        assertThat(signal.type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_STATUS_CHANGED);
        assertThat(signal.payload()).containsEntry("assigneeName", "Alice Smith");
    }

    @Test
    void patchIssueToInProgressWithAssigneeAndNoNameFallsBackToEmail() {
        testIssue.setCurrentStatus("READY_FOR_DEVELOPMENT");

        User assignee = new User();
        assignee.setId("assignee-2");
        assignee.setName(null);
        assignee.setEmail("bob@example.com");
        testIssue.setAssignee(assignee);

        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("IN_PROGRESS");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        ArgumentCaptor<Signal> signalCaptor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(signalCaptor.capture());

        assertThat(signalCaptor.getValue().payload()).containsEntry("assigneeName", "bob@example.com");
    }

    @Test
    void patchIssueToInProgressWithoutAssigneeExcludesAssigneeNameFromMetadata() {
        testIssue.setCurrentStatus("READY_FOR_DEVELOPMENT");
        testIssue.setAssignee(null);

        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        String requestStatus = ("IN_PROGRESS");

        workItemService.patchWorkItem("proj-1", "issue-1", null, null, requestStatus, null, null, null, caller);

        ArgumentCaptor<Signal> signalCaptor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(signalCaptor.capture());

        assertThat(signalCaptor.getValue().payload()).doesNotContainKey("assigneeName");
    }

    // --- completeFromPullRequest (system-initiated transition on a merged PR; statechart-driven) ---

    @Test
    void completeFromPullRequestAdvancesViaPrMergedAndNotifies() {
        // ENGINEERING declares the pr_merged edge CODE_REVIEW -> DONE.
        testIssue.setCurrentStatus("CODE_REVIEW");
        when(workItemRepository.findByProjectKeyAndSequenceNumber("TEST", 1)).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        StatechartTransition merged = new StatechartTransition(
                "CODE_REVIEW", "DONE", "Merge", true, List.of("approve"), "REVIEWER", "pr_merged", List.of());
        when(workItemWorkflowService.applySystemTransition(
                eq("proj-1"), eq(testIssue), eq(WorkItemWorkflowService.TRIGGER_PR_MERGED)))
                .thenAnswer(inv -> {
                    testIssue.setCurrentStatus("DONE");
                    return Optional.of(merged);
                });

        workItemService.completeFromPullRequest("proj-1", "TEST", 1, "https://github.com/x/y/pull/9");

        assertThat(testIssue.getCurrentStatus()).isEqualTo("DONE");
        verify(workItemRepository).save(testIssue);
        verify(assetService).recordAsset(testIssue, "github_pr", "https://github.com/x/y/pull/9", "Pull Request", "link");

        ArgumentCaptor<Signal> captor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(captor.capture());
        Signal signal = captor.getValue();
        assertThat(signal.type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_STATUS_CHANGED);
        assertThat(signal.payload()).containsEntry("toStatus", "DONE");
        assertThat(signal.payload()).containsEntry("prUrl", "https://github.com/x/y/pull/9");
    }

    @Test
    void completeFromPullRequestThrowsForIssueInAnotherProject() {
        // Cross-project guard: issue belongs to proj-1 but the webhook came in for another project.
        when(workItemRepository.findByProjectKeyAndSequenceNumber("TEST", 1)).thenReturn(Optional.of(testIssue));

        assertThatThrownBy(() ->
                workItemService.completeFromPullRequest("other-proj", "TEST", 1, "https://github.com/x/y/pull/9"))
                .isInstanceOf(EntityNotFoundException.class);

        verify(workItemRepository, never()).save(any());
        verify(signalBus, never()).publish(any());
    }

    @Test
    void completeFromPullRequestThrowsWhenIssueMissing() {
        when(workItemRepository.findByProjectKeyAndSequenceNumber("TEST", 7)).thenReturn(Optional.empty());

        assertThatThrownBy(() ->
                workItemService.completeFromPullRequest("proj-1", "TEST", 7, "https://github.com/x/y/pull/9"))
                .isInstanceOf(EntityNotFoundException.class);
    }

    @Test
    void completeFromPullRequestRecordsAssetButLeavesStatusWhenNoPrMergedEdge() {
        // Already terminal: ENGINEERING has no pr_merged edge from DONE → record the PR asset, status unchanged.
        testIssue.setCurrentStatus("DONE");
        when(workItemRepository.findByProjectKeyAndSequenceNumber("TEST", 1)).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        workItemService.completeFromPullRequest("proj-1", "TEST", 1, "https://github.com/x/y/pull/9");

        assertThat(testIssue.getCurrentStatus()).isEqualTo("DONE");
        verify(assetService).recordAsset(testIssue, "github_pr", "https://github.com/x/y/pull/9", "Pull Request", "link");
        verify(signalBus, never()).publish(any());
    }

    @Test
    void completeFromPullRequestDoesNotReopenClosedIssue() {
        testIssue.setCurrentStatus("CLOSED");
        when(workItemRepository.findByProjectKeyAndSequenceNumber("TEST", 1)).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);

        workItemService.completeFromPullRequest("proj-1", "TEST", 1, "https://github.com/x/y/pull/9");

        assertThat(testIssue.getCurrentStatus()).isEqualTo("CLOSED");
        verify(signalBus, never()).publish(any());
    }

    @Test
    void completeFromPullRequestBlockedByRequiredFieldsRecordsPrAndAnnouncesInsteadOfThrowing() {
        // The pr_merged edge exists but its target needs fields that are empty: applySystemTransition refuses.
        // The webhook must not fail or roll back; the PR is still recorded and the blocked move announced.
        testIssue.setCurrentStatus("CODE_REVIEW");
        when(workItemRepository.findByProjectKeyAndSequenceNumber("TEST", 1)).thenReturn(Optional.of(testIssue));
        when(workItemRepository.save(any(WorkItem.class))).thenReturn(testIssue);
        when(workItemWorkflowService.applySystemTransition(
                eq("proj-1"), eq(testIssue), eq(WorkItemWorkflowService.TRIGGER_PR_MERGED)))
                .thenThrow(new com.conductor.exception.UnprocessableEntityException(
                        "Cannot move to DONE until these fields are filled in: summary"));

        workItemService.completeFromPullRequest("proj-1", "TEST", 1, "https://github.com/x/y/pull/9");

        assertThat(testIssue.getCurrentStatus()).isEqualTo("CODE_REVIEW");
        verify(assetService).recordAsset(testIssue, "github_pr", "https://github.com/x/y/pull/9", "Pull Request", "link");
        ArgumentCaptor<Signal> captor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(captor.capture());
        assertThat(captor.getValue().type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_AUTO_TRANSITION_BLOCKED);
        assertThat(captor.getValue().payload()).containsEntry("fromStatus", "CODE_REVIEW");
        assertThat(captor.getValue().payload().get("reason").toString()).contains("summary");
    }

    @Test
    void patchWithoutTagsOrFieldsKeepsStoredTagsAndSkipsRequiredFieldsCheck() {
        testIssue.setTags(new java.util.LinkedHashSet<>(java.util.List.of("keep")));
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        WorkItem result = workItemService.patchWorkItem("proj-1", "issue-1", "Renamed", null, null, null, null,
                null, null, null, null, null, caller);

        assertThat(result.getTitle()).isEqualTo("Renamed");
        assertThat(result.getTags()).containsExactly("keep");
    }

    @Test
    void patchWithEmptyTagsClearsThem() {
        testIssue.setTags(new java.util.LinkedHashSet<>(java.util.List.of("keep")));
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(true);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        WorkItem result = workItemService.patchWorkItem("proj-1", "issue-1", null, null, null, null, null,
                null, java.util.List.of(), null, null, null, caller);

        assertThat(result.getTags()).isEmpty();
    }

    // --- resolveByReference (id-or-displayId lookup for a human or machine caller, e.g.
    // coordinator:get_work_item) ---

    @Test
    void resolveByReferenceFindsByRawId() {
        when(workItemRepository.findByIdWithProjectAndAssignee("issue-1")).thenReturn(Optional.of(testIssue));

        WorkItem result = workItemService.resolveByReference("proj-1", "issue-1", ProjectActor.agent("agent:a1"));

        assertThat(result).isEqualTo(testIssue);
        // A machine actor has no project_members row to check.
        verify(projectSecurityService, never()).isProjectMember(any(), any());
    }

    @Test
    void resolveByReferenceFallsBackToDisplayIdSequenceLookupOnRawIdMiss() {
        when(workItemRepository.findByIdWithProjectAndAssignee("TEST-1")).thenReturn(Optional.empty());
        when(workItemRepository.findByProjectIdAndSequenceNumber("proj-1", 1)).thenReturn(Optional.of(testIssue));

        WorkItem result = workItemService.resolveByReference("proj-1", "TEST-1", ProjectActor.agent("agent:a1"));

        assertThat(result).isEqualTo(testIssue);
    }

    @Test
    void resolveByReferenceThrowsWhenRefIsNeitherARawIdNorAParsableDisplayId() {
        when(workItemRepository.findByIdWithProjectAndAssignee("nope")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> workItemService.resolveByReference("proj-1", "nope", ProjectActor.agent("agent:a1")))
                .isInstanceOf(EntityNotFoundException.class);
    }

    @Test
    void resolveByReferenceTreatsAnotherProjectsItemAsNotFound() {
        Project other = new Project();
        other.setId("other-proj");
        other.setKey("OTH");
        WorkItem otherProjectItem = new WorkItem();
        otherProjectItem.setId("issue-1");
        otherProjectItem.setProject(other);
        when(workItemRepository.findByIdWithProjectAndAssignee("issue-1")).thenReturn(Optional.of(otherProjectItem));
        when(workItemRepository.findByProjectIdAndSequenceNumber(any(), any())).thenReturn(Optional.empty());

        assertThatThrownBy(() ->
                workItemService.resolveByReference("proj-1", "issue-1", ProjectActor.agent("agent:a1")))
                .isInstanceOf(EntityNotFoundException.class);
    }

    @Test
    void resolveByReferenceWithHumanActorEnforcesReadAccess() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(projectSecurityService.isProjectMember("proj-1", "user-1")).thenReturn(false);

        assertThatThrownBy(() ->
                workItemService.resolveByReference("proj-1", "issue-1", ProjectActor.of(caller)))
                .isInstanceOf(ForbiddenException.class);
    }

    // --- listWorkItemsForAgent (query-level-capped list for a machine caller, e.g.
    // coordinator:list_work_items) ---

    @Test
    void listWorkItemsForAgentDelegatesToTheLimitedQuery() {
        when(workItemRepository.findByProjectFilteredLimited("proj-1", "PRD", "DRAFT", "ENGINEERING", 10))
                .thenReturn(List.of(testIssue));

        List<WorkItem> results = workItemService.listWorkItemsForAgent(
                "proj-1", "PRD", "DRAFT", "ENGINEERING", 10);

        assertThat(results).containsExactly(testIssue);
        // No membership check for a machine caller -- same as resolveByReference's short-circuit.
        verify(projectSecurityService, never()).isProjectMember(any(), any());
    }

    @Test
    void listWorkItemsForAgentTreatsBlankFiltersAsAbsent() {
        when(workItemRepository.findByProjectFilteredLimited("proj-1", null, null, null, 50))
                .thenReturn(List.of(testIssue));

        List<WorkItem> results = workItemService.listWorkItemsForAgent("proj-1", "", "  ", "", 50);

        assertThat(results).containsExactly(testIssue);
    }

    // --- task list: an identical save writes nothing (COND-120) ---

    @Test
    void savingAnIdenticalTaskListDoesNotSave() throws Exception {
        var stored = new ObjectMapper().readTree("{\"schema\":3,\"tasks\":[{\"id\":\"T1\"}]}");
        var sameWithOtherKeyOrder = new ObjectMapper().readTree("{\"tasks\":[{\"id\":\"T1\"}],\"schema\":3}");
        testIssue.setWorkItemTasks(stored);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        workItemService.saveWorkItemTasks("proj-1", "issue-1", sameWithOtherKeyOrder);

        verify(workItemRepository, never()).save(any());
    }

    @Test
    void savingADifferentTaskListSavesIt() throws Exception {
        testIssue.setWorkItemTasks(new ObjectMapper().readTree("{\"schema\":3}"));
        var changed = new ObjectMapper().readTree("{\"schema\":3,\"status\":\"COMPLETED\"}");
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(testIssue));

        workItemService.saveWorkItemTasks("proj-1", "issue-1", changed);

        verify(workItemRepository).save(testIssue);
        assertThat(testIssue.getWorkItemTasks()).isEqualTo(changed);
    }
}
