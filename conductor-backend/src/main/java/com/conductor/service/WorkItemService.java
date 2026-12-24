package com.conductor.service;

import com.conductor.notification.ChannelGroup;
import com.conductor.entity.Asset;
import com.conductor.entity.WorkItem;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ConflictException;
import com.conductor.exception.ForbiddenException;
import com.conductor.exception.UnprocessableEntityException;
import com.fasterxml.jackson.databind.JsonNode;
import com.conductor.repository.AssetRepository;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.publish.PublishFinding;
import com.conductor.service.publish.PublishPlatformRegistry;
import com.conductor.service.publish.tasks.PublishTaskArmer;
import com.conductor.service.publish.PublishingWorkflow;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.signal.SafeSignalPublish;
import com.conductor.signal.Signal;
import com.conductor.signal.SignalBus;
import com.conductor.signal.SignalOrigin;
import com.conductor.signal.SignalTypes;
import com.conductor.workflow.lifecycle.Statechart;
import com.conductor.workflow.lifecycle.StatechartTransition;
import jakarta.persistence.EntityNotFoundException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.Locale;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

@Service
public class WorkItemService {

    private static final Logger log = LoggerFactory.getLogger(WorkItemService.class);

    // COND-18: the status state machine and the legal status/type vocabulary live in the bound Workflow
    // definition (statechart), not in this class or a DB enum; transitions and types are validated by
    // WorkItemWorkflowService against the resolved Statechart.

    private final WorkItemRepository workItemRepository;
    private final AssetRepository assetRepository;
    private final ProjectRepository projectRepository;
    private final ProjectSecurityService projectSecurityService;
    private final SignalBus signalBus;
    private final CommentRepository commentRepository;
    private final UserRepository userRepository;
    private final WorkItemWorkflowService workItemWorkflowService;
    private final AssetService assetService;
    private final NativeHandoffService nativeHandoffService;
    private final PublishTaskArmer publishTaskArmer;
    private final PublishBundleGuard publishBundleGuard;
    private final PublishTargetService publishTargetService;
    private final PublishPlatformRegistry platformRegistry;
    private final PostScheduleValidator postScheduleValidator;
    private final WorkItemHierarchyService hierarchyService;
    private final MilestoneService milestoneService;
    private final ApplicationEventPublisher eventPublisher;

    private final StorageService storageService;

    /** With {@link #searchIndex}: removes the search rows of the Work Item's documents; both null in plain unit tests. */
    private com.conductor.repository.DocumentRepository documentRepository;
    private com.conductor.search.SearchIndexWriter searchIndex;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setDocumentSearchCleanup(com.conductor.repository.DocumentRepository documentRepository,
                                  com.conductor.search.SearchIndexWriter searchIndex) {
        this.documentRepository = documentRepository;
        this.searchIndex = searchIndex;
    }

    public WorkItemService(
            WorkItemRepository workItemRepository,
            ProjectRepository projectRepository,
            ProjectSecurityService projectSecurityService,
            SignalBus signalBus,
            CommentRepository commentRepository,
            UserRepository userRepository,
            WorkItemWorkflowService workItemWorkflowService,
            AssetService assetService,
            NativeHandoffService nativeHandoffService,
            PublishTaskArmer publishTaskArmer,
            PublishBundleGuard publishBundleGuard,
            PublishTargetService publishTargetService,
            AssetRepository assetRepository,
            PublishPlatformRegistry platformRegistry,
            PostScheduleValidator postScheduleValidator,
            WorkItemHierarchyService hierarchyService,
            MilestoneService milestoneService,
            ApplicationEventPublisher eventPublisher,
            StorageService storageService) {
        this.storageService = storageService;
        this.eventPublisher = eventPublisher;
        this.hierarchyService = hierarchyService;
        this.milestoneService = milestoneService;
        this.platformRegistry = platformRegistry;
        this.postScheduleValidator = postScheduleValidator;
        this.assetRepository = assetRepository;
        this.workItemRepository = workItemRepository;
        this.projectRepository = projectRepository;
        this.projectSecurityService = projectSecurityService;
        this.signalBus = signalBus;
        this.commentRepository = commentRepository;
        this.userRepository = userRepository;
        this.workItemWorkflowService = workItemWorkflowService;
        this.assetService = assetService;
        this.nativeHandoffService = nativeHandoffService;
        this.publishTaskArmer = publishTaskArmer;
        this.publishBundleGuard = publishBundleGuard;
        this.publishTargetService = publishTargetService;
    }

    /**
     * Canonical create-Work-Item business logic for a human caller, returning the persisted entity. The
     * v2 controller maps the entity to its response DTO. Takes plain fields so the service stays
     * decoupled from any generated DTO. Delegates to the {@link ProjectActor} overload below so the two
     * callers (human REST, machine tool) never diverge.
     */
    @Transactional
    /** Pre-tags arity, kept so every existing caller reads as it did. Creates with no tags. */
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, User caller) {
        return createWorkItem(projectId, type, title, description, workflowSlug, ProjectActor.of(caller));
    }

    /**
     * Canonical create-Work-Item business logic for any {@link ProjectActor} -- a human user or a
     * machine actor (e.g. an addressable agent via {@code coordinator:create_work_item}). Creates with no
     * tags; delegates to the tagged overload below.
     */
    @Transactional
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, ProjectActor actor) {
        return createWorkItem(projectId, type, title, description, workflowSlug, null, actor);
    }

    /** Pre-actor arity, kept so every existing caller reads as it did. Attributes to a human caller. */
    @Transactional
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, Collection<String> tags, User caller) {
        return createWorkItem(projectId, type, title, description, workflowSlug, tags, ProjectActor.of(caller));
    }

    /**
     * Canonical create-Work-Item business logic, returning the persisted entity. The v2 controller maps the
     * entity to its response DTO. Takes plain fields so the service stays decoupled from any generated DTO.
     * Membership is a {@code project_members} row check, which only has meaning for a human: {@link
     * ProjectActor#isMachine()} skips {@link #verifyMembership} entirely for a machine actor rather than
     * failing it against a caller that could never be a project member. Attribution follows the V125
     * user-or-label pattern: {@code createdBy}/{@code createdByLabel} mirror {@code actor.user()}/{@code
     * actor.label()} exactly, mutually exclusive by construction (see {@link ProjectActor}).
     */
    @Transactional
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, Collection<String> tags, ProjectActor actor) {
        return createWorkItem(projectId, type, title, description, workflowSlug, tags, null, null, actor);
    }

    /** Pre-fields arity for a human caller, kept so existing callers read as they did. */
    @Transactional
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, Collection<String> tags, Map<String, Object> fields,
                                   LocalDate dueOn, User caller) {
        return createWorkItem(projectId, type, title, description, workflowSlug, tags, fields, dueOn,
                ProjectActor.of(caller));
    }

    /**
     * As above, plus the Workflow's typed {@code fields} (validated against the fields it declares; a
     * Workflow with none rejects any) and a {@code dueOn} date.
     */
    @Transactional
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, Collection<String> tags, Map<String, Object> fields,
                                   LocalDate dueOn, ProjectActor actor) {
        return createWorkItem(projectId, type, title, description, workflowSlug, tags, fields, dueOn,
                DeliveryInput.NONE, actor);
    }

    /**
     * The delivery attributes a Work Item can be created with. All optional: a null (or blank) member is
     * simply not set. {@code priority} is the stored 0..3 form; {@code appetite} is the raw text
     * {@link AppetiteParser} understands.
     */
    public record DeliveryInput(String parentWorkItemId, Integer priority, String milestoneId, String appetite) {
        public static final DeliveryInput NONE = new DeliveryInput(null, null, null, null);
    }

    /**
     * As above, plus the delivery attributes. With a {@code parentWorkItemId} the item is a child: the
     * Workflow defaults to {@code TASK} (and the type to {@code TASK}) when none is named, and the milestone
     * is inherited from the parent unless one is given.
     */
    @Transactional
    public WorkItem createWorkItem(String projectId, String type, String title, String description,
                                   String workflowSlug, Collection<String> tags, Map<String, Object> fields,
                                   LocalDate dueOn, DeliveryInput delivery, ProjectActor actor) {
        if (!actor.isMachine()) {
            verifyMembership(projectId, actor.user().getId());
            projectSecurityService.requireEditor(projectId, actor.user().getId());
        }

        Project project = projectRepository.findById(projectId)
                .orElseThrow(() -> new EntityNotFoundException("Project not found"));

        WorkItem parent = delivery.parentWorkItemId() == null || delivery.parentWorkItemId().isBlank() ? null
                : hierarchyService.validateParent(projectId, null, delivery.parentWorkItemId());

        // COND-18: bind the Work Item to its Workflow (defaults to the built-in ENGINEERING, or TASK for a
        // child) and validate its type + initial status against that Workflow's definition.
        boolean workflowGiven = workflowSlug != null && !workflowSlug.isBlank();
        String workflow = workflowGiven ? workflowSlug
                : parent != null ? WorkItemHierarchyService.TASK_WORKFLOW : WorkItemWorkflowService.DEFAULT_WORKFLOW;
        if ((type == null || type.isBlank()) && parent != null && !workflowGiven) {
            type = WorkItemHierarchyService.TASK_TYPE;
        }
        workItemWorkflowService.validateType(projectId, workflow, type);

        WorkItem workItem = new WorkItem();
        workItem.setProject(project);
        workItem.setType(type);
        workItem.setTitle(title);
        workItem.setDescription(description);
        workItem.setCreatedBy(actor.user());
        workItem.setCreatedByLabel(actor.label());
        workItem.setWorkflow(workflow);
        workItem.setWorkflowVersion(workItemWorkflowService.boundVersion(projectId, workflow));
        workItem.setCurrentStatus(workItemWorkflowService.initialStatus(projectId, workflow));
        workItem.setTags(normalizeTags(tags));
        workItem.setDueOn(dueOn);
        applyDeliveryOnCreate(projectId, workItem, parent, delivery);
        Statechart statechart = null;
        if (fields != null && !fields.isEmpty()) {
            statechart = workItemWorkflowService.statechartFor(projectId, workflow);
            workItem.setFields(WorkItemFields.merge(statechart, null, fields));
            WorkItemFields.requireFilled(statechart, workItem.getFields(), workItem.getCurrentStatus());
        }

        // Resolved here, before the sequence lock below, so the created-notification adds no query to the
        // locked section; reuses the one resolved for the fields above when there was one.
        if (statechart == null) {
            statechart = resolveStatechartOrNull(projectId, workItem);
        }

        // Serialise display-id allocation per project: without the row lock, concurrent creates read the
        // same maximum and the later one fails the unique index (seen with twelve Posts created at once).
        projectRepository.lockForSequence(projectId);
        Integer nextSeq = workItemRepository.findMaxSequenceNumberByProjectId(projectId) + 1;
        workItem.setSequenceNumber(nextSeq);

        workItemRepository.save(workItem);
        eventPublisher.publishEvent(new Created(workItem));
        publishCreated(projectId, workItem, actor, statechart);
        return workItem;
    }

    /**
     * Announce a new Work Item on the signal bus so channels that opted into {@link EventType#WORK_ITEM_CREATED}
     * hear about it. The metadata is built here from state already in memory (the statechart is resolved by
     * the caller before the sequence lock), and a failure building it never fails the create. The publish is
     * deferred to after commit and its errors are caught and logged by {@link SafeSignalPublish}: the signal
     * sink propagates failures, so an inline publish would let a notification hiccup roll the Work Item back.
     */
    private void publishCreated(String projectId, WorkItem workItem, ProjectActor actor, Statechart statechart) {
        Map<String, Object> meta = new HashMap<>();
        try {
            putIfPresent(meta, "workItemId", workItem.getId());
            putIfPresent(meta, "workItemTitle", workItem.getTitle());
            meta.put("projectId", projectId);
            if (workItem.getWorkflow() != null) {
                meta.put("workflow", workItem.getWorkflow());
            }
            putIfPresent(meta, "toStatus", workItem.getCurrentStatus());
            meta.put(ChannelGroup.META_PUBLISHES, "false");
            if (statechart != null) {
                workItemWorkflowService.stampItemContext(meta, projectId, workItem, statechart, false);
                meta.put(ChannelGroup.META_PUBLISHES, String.valueOf(declaresPublishTargets(statechart)));
                statechart.status(String.valueOf(workItem.getCurrentStatus())).ifPresent(s -> {
                    meta.put("toStatusLabel", s.displayLabel());
                    if (s.category() != null) {
                        meta.put("toCategory", s.category());
                    }
                });
            }
            String createdBy = actor.label() != null && !actor.label().isBlank() ? actor.label()
                    : actor.displayName();
            if (createdBy != null && !createdBy.isBlank()) {
                meta.put("createdBy", createdBy);
            }
        } catch (RuntimeException e) {
            log.warn("Could not fully enrich the created-notification for Work Item {}: {}", workItem.getId(),
                    e.getMessage());
        }
        SafeSignalPublish.afterCommit(signalBus, Signal.of(SignalTypes.CONDUCTOR_WORK_ITEM_CREATED, projectId,
                workItem.getId(), Instant.now(), meta, new SignalOrigin("work_item", workItem.getId())), log);
    }

    /** Signal payloads are immutable maps that reject nulls, so absent values are left out rather than put. */
    private static void putIfPresent(Map<String, Object> meta, String key, Object value) {
        if (value != null) {
            meta.put(key, value);
        }
    }

    /**
     * Published synchronously, inside the creating transaction, once a Work Item is saved: a listener joins that
     * transaction, so what it writes exists exactly when the Work Item does. (An after-commit listener would hold
     * a second pooled connection while the first is still bound.)
     */
    public record Created(WorkItem workItem) {}

    /**
     * Canonical patch-Work-Item business logic, returning the persisted entity. The v2 controller maps the
     * entity to its response DTO. Each nullable field follows PATCH semantics: {@code null} means "field
     * absent — leave unchanged"; for {@code assigneeId} a blank string unassigns. Takes plain fields so the
     * service stays decoupled from any generated DTO version.
     *
     * <p>{@code scheduledFor} and {@code scheduleTimezone} are the generic per-item scheduling fields (V111)
     * and follow the same PATCH semantics; a blank {@code scheduleTimezone} clears the stored zone (mirroring
     * how a blank {@code assigneeId} unassigns). {@code scheduleTimezone} must be a zone {@link ZoneId#of}
     * can resolve — an unknown zone is a {@link BusinessException} (400), raised before anything is written
     * so a rejected patch persists none of its other fields either.
     */
    @Transactional
    /** Pre-tags arity, kept so every existing caller reads as it did. Leaves tags alone. */
    public WorkItem patchWorkItem(String projectId, String workItemId, String title, String description,
                                  String status, String assigneeId, OffsetDateTime scheduledFor,
                                  String scheduleTimezone, User caller) {
        return patchWorkItem(projectId, workItemId, title, description, status, assigneeId, scheduledFor,
                scheduleTimezone, null, caller);
    }

    @Transactional
    public WorkItem patchWorkItem(String projectId, String workItemId, String title, String description,
                                  String status, String assigneeId, OffsetDateTime scheduledFor,
                                  String scheduleTimezone, Collection<String> tags, User caller) {
        return patchWorkItem(projectId, workItemId, title, description, status, assigneeId, scheduledFor,
                scheduleTimezone, tags, null, caller);
    }

    /** {@code publishOnApproval}: null leaves it unchanged; see {@link WorkItem#isPublishOnApproval()}. */
    @Transactional
    public WorkItem patchWorkItem(String projectId, String workItemId, String title, String description,
                                  String status, String assigneeId, OffsetDateTime scheduledFor,
                                  String scheduleTimezone, Collection<String> tags, Boolean publishOnApproval,
                                  User caller) {
        return patchWorkItem(projectId, workItemId, title, description, status, assigneeId, scheduledFor,
                scheduleTimezone, tags, publishOnApproval, null, null, caller);
    }

    /**
     * {@code fields}: merged key by key into the stored values (a key sent as null clears it; null leaves
     * all of them alone), validated against the bound Workflow. {@code dueOn}: null leaves the date
     * unchanged, a blank string clears it, otherwise an ISO {@code yyyy-MM-dd} date. Both are applied
     * before the status move, so one patch can fill the fields a transition requires and take it.
     */
    @Transactional
    public WorkItem patchWorkItem(String projectId, String workItemId, String title, String description,
                                  String status, String assigneeId, OffsetDateTime scheduledFor,
                                  String scheduleTimezone, Collection<String> tags, Boolean publishOnApproval,
                                  Map<String, Object> fields, String dueOn, User caller) {
        return patchWorkItem(projectId, workItemId, title, description, status, assigneeId, scheduledFor,
                scheduleTimezone, tags, publishOnApproval, fields, dueOn, null, null, null, null, caller);
    }

    /**
     * As above, plus the delivery attributes, which follow the {@code dueOn} convention: null leaves the
     * value unchanged, a blank string clears it. {@code parentWorkItemId} re-parents (see {@link
     * WorkItemHierarchyService#setParent}); {@code priority} is {@code P0}..{@code P3}; {@code milestoneId}
     * must be a milestone of this project; {@code appetite} is text such as {@code 2 weeks}. All are applied
     * before the status move, and a status move that finishes the last child of a TASK parent completes
     * that parent too.
     */
    @Transactional
    public WorkItem patchWorkItem(String projectId, String workItemId, String title, String description,
                                  String status, String assigneeId, OffsetDateTime scheduledFor,
                                  String scheduleTimezone, Collection<String> tags, Boolean publishOnApproval,
                                  Map<String, Object> fields, String dueOn, String parentWorkItemId,
                                  String priority, String milestoneId, String appetite, User caller) {
        verifyMembership(projectId, caller.getId());
        projectSecurityService.requireEditor(projectId, caller.getId());
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        if (title != null && title.isBlank()) {
            throw new BusinessException("A title is required");
        }

        String validatedTimezone = validateTimezone(scheduleTimezone);

        // COND-23 AC-P0-1.5, revised: an approval binds the caption, the media and the destinations — not
        // the time. Only a caption edit on an Approved-or-later Post revokes any native-lane hand-off,
        // reverts the Post to its review status and voids the standing approval; the schedule is handled
        // entirely separately below, in place, without touching the approval. Both run BEFORE the edit is
        // applied, in this transaction, so a failed revocation throws here and the patch never commits.
        // Frozen while somebody is reading it. An author who could still rewrite the caption or swap the
        // media out from under a reviewer would be handing them an approval for something else — so the
        // reviewer decides when the pen comes back, by sending it back. The schedule is exempt: it may
        // change freely while an item is frozen.
        publishBundleGuard.refuseEditWhileFrozen(projectId, workItem, description, tags);

        Optional<PublishBundleGuard.Revert> bundleRevert =
                publishBundleGuard.revertForCaptionEdit(projectId, workItem, description);

        // The schedule — scheduledFor, scheduleTimezone, publishOnApproval — is never a bundle field: it may
        // change while a Post is In Review, Approved or Scheduled without touching its approval. In every
        // status but the item's own scheduled one, the new values are simply applied below like any other
        // field. In the scheduled status itself the Post is already live on its destinations, so a genuine
        // schedule change re-times it in place: the new time is validated with the same gate a transition
        // into that status uses, the current hand-offs are revoked, and the status is re-entered so revoked
        // destinations revive, fire times restamp, hand-offs go out again and publish tasks re-arm.
        boolean scheduleChanges = schedulePatchChanges(workItem, scheduledFor, scheduleTimezone, publishOnApproval);
        boolean reTimedInPlace = false;
        if (scheduleChanges) {
            Statechart statechart = resolveStatechartOrNull(projectId, workItem);
            String currentStatus = workItem.getCurrentStatus();
            if (statechart != null && statechart.isTerminal(currentStatus)) {
                throw new BusinessException("This " + statechart.noun().toLowerCase(Locale.ROOT)
                        + " is already published; its time cannot change.");
            }
            if (scheduledStatusFor(projectId, workItem).equals(currentStatus)) {
                OffsetDateTime previousScheduledFor = workItem.getScheduledFor();
                String previousTimezone = workItem.getScheduleTimezone();
                boolean previousPublishOnApproval = workItem.isPublishOnApproval();
                applyScheduleFields(workItem, scheduledFor, scheduleTimezone, validatedTimezone, publishOnApproval);
                try {
                    // Validated with the same gate a transition into the scheduled status uses, so a new
                    // time that has crept inside a destination's floor is refused with that gate's own
                    // message rather than silently accepted.
                    enforceScheduleValidity(workItem);
                } catch (UnprocessableEntityException e) {
                    // Leave the entity exactly as it was found: nothing revoked, nothing persisted.
                    workItem.setScheduledFor(previousScheduledFor);
                    workItem.setScheduleTimezone(previousTimezone);
                    workItem.setPublishOnApproval(previousPublishOnApproval);
                    throw e;
                }
                // Revoke FIRST, inside this transaction. A failure throws here, so nothing below runs and
                // the whole patch rolls back with the fields it already set on this managed entity.
                nativeHandoffService.unschedule(workItem);
                reTimedInPlace = true;
            } else {
                applyScheduleFields(workItem, scheduledFor, scheduleTimezone, validatedTimezone, publishOnApproval);
            }
        }

        // Sent whole: the stored set becomes exactly what was sent, so omitting the field leaves tags
        // alone and an empty array clears them. A partial add/remove protocol would need its own verbs and
        // buy nothing — the set is small and a client always knows the whole of it.
        if (tags != null) {
            workItem.setTags(normalizeTags(tags));
        }

        if (fields != null) {
            workItem.setFields(WorkItemFields.merge(
                    workItemWorkflowService.resolveFor(projectId, workItem), workItem.getFields(), fields));
        }
        if (dueOn != null) {
            workItem.setDueOn(parseDueOn(dueOn));
        }
        if (parentWorkItemId != null) {
            hierarchyService.setParent(projectId, workItem, parentWorkItemId);
        }
        if (priority != null) {
            workItem.setPriority(PriorityScale.parse(priority));
        }
        if (milestoneId != null) {
            workItem.setMilestone(milestoneId.isBlank() ? null : milestoneService.resolve(projectId, milestoneId));
        }
        if (appetite != null) {
            applyAppetite(workItem, appetite);
        }

        if (title != null) {
            workItem.setTitle(title.trim());
        }
        if (description != null) {
            workItem.setDescription(description);
        }
        if (assigneeId != null) {
            if (assigneeId.isBlank()) {
                workItem.setAssignee(null);
            } else {
                User assignee = userRepository.findById(assigneeId)
                        .orElseThrow(() -> new BusinessException("Assignee user not found"));
                if (!projectSecurityService.isProjectMember(projectId, assigneeId)) {
                    throw new BusinessException("Assignee must be a project member");
                }
                workItem.setAssignee(assignee);
            }
        }
        String previousStatus = workItem.getCurrentStatus();
        boolean statusChanged = false;
        // The current status re-sent is a no-op, not an invalid transition: a file sync or a retried request
        // carries whatever status it last saw, and rejecting it with a 400 only makes clients queue and
        // replay it — which is how a stale DRAFT came to unschedule a Post.
        if (status != null && !status.equals(previousStatus)) {
            workItemWorkflowService.validateTransition(projectId, workItem, status);
            String scheduledStatus = scheduledStatusFor(projectId, workItem);
            // Leaving the scheduled status revokes any native-lane handoff FIRST, inside this transaction:
            // a Facebook/YouTube post already handed to the platform would otherwise still go live after an
            // unschedule, edit-revert or delete. A failed revocation throws, so the status change never
            // commits and we never strand a live scheduled post.
            if (scheduledStatus.equals(previousStatus) && !scheduledStatus.equals(status)) {
                nativeHandoffService.unschedule(workItem);
                clearDerivedFireTime(workItem);
            }
            workItem.setCurrentStatus(status);
            stampCycleTimestamps(projectId, workItem, previousStatus, status);
            statusChanged = true;
        }

        // Editing fields must not leave the item short of what its (possibly new) status requires: clearing
        // a required field in place is refused with the same error a transition gives.
        if (fields != null) {
            WorkItemFields.requireFilled(workItemWorkflowService.resolveFor(projectId, workItem),
                    workItem.getFields(), workItem.getCurrentStatus());
        }

        workItemRepository.save(workItem);

        bundleRevert.ifPresent(revert ->
                publishStatusChanged(projectId, workItem, revert.fromStatus(), revert.toStatus(), null));

        if (statusChanged) {
            applyScheduledEntry(projectId, workItem);
        } else if (reTimedInPlace) {
            // Not applyScheduledEntry: that revives and restamps in a REQUIRES_NEW transaction, which reads
            // only committed data and would never see the revoke this same transaction just made. See
            // reenterScheduledStatusInPlace.
            reenterScheduledStatusInPlace(projectId, workItem);
        }

        if (statusChanged) {
            // PR link (if any) lives in github_pr Assets now, not on the Work Item; surfaced on the merge event.
            // publishStatusChanged also rolls completion up to the parents.
            publishStatusChanged(projectId, workItem, previousStatus, workItem.getCurrentStatus(), null);
        }

        return workItem;
    }

    /** Sets the delivery attributes of a brand-new item; a child inherits its parent's milestone by default. */
    private void applyDeliveryOnCreate(String projectId, WorkItem workItem, WorkItem parent, DeliveryInput delivery) {
        if (parent != null) {
            workItem.setParentWorkItemId(parent.getId());
            workItem.setMilestone(parent.getMilestone());
        }
        if (delivery.milestoneId() != null && !delivery.milestoneId().isBlank()) {
            workItem.setMilestone(milestoneService.resolve(projectId, delivery.milestoneId()));
        }
        workItem.setPriority(delivery.priority());
        if (delivery.appetite() != null) {
            applyAppetite(workItem, delivery.appetite());
        }
    }

    private static void applyAppetite(WorkItem workItem, String raw) {
        AppetiteParser.Appetite parsed = AppetiteParser.parse(raw);
        workItem.setAppetite(parsed == null ? null : parsed.label());
        workItem.setAppetiteDays(parsed == null ? null : parsed.days());
    }

    /**
     * Stamps {@code started_at} / {@code completed_at} for a status move made here (see {@link
     * CycleTimestamps}). The other places a status changes are covered where they happen: a system
     * transition ({@code WorkItemWorkflowService#applySystemTransition}, which also serves the PR-merge
     * and {@code children_done} paths) stamps there.
     */
    private void stampCycleTimestamps(String projectId, WorkItem workItem, String from, String to) {
        CycleTimestamps.stamp(resolveStatechartOrNull(projectId, workItem), workItem, from, to,
                OffsetDateTime.now());
    }

    /**
     * After a child's status was saved: completes any TASK ancestors whose children are now all finished,
     * announcing each move like any other status change.
     */
    private void rollUpToParents(String projectId, WorkItem workItem) {
        if (workItem.getParentWorkItemId() == null) {
            return;
        }
        for (WorkItemHierarchyService.ParentTransition moved
                : hierarchyService.onChildStatusChanged(projectId, workItem)) {
            announceStatusChanged(projectId, moved.parent(), moved.fromStatus(), moved.toStatus(), null);
        }
    }

    /**
     * Read a single Work Item entity in a project, applying the standard membership/read-access check.
     * Used by the v2 controller, which maps the entity to its v2 response (so it can surface the bound
     * {@code workflow}).
     */
    @Transactional(readOnly = true)
    public WorkItem getWorkItemEntity(String projectId, String workItemId, User caller) {
        verifyReadAccess(projectId, caller.getId());
        return findWorkItemInProject(projectId, workItemId);
    }

    /** {@link #getWorkItemEntity(String, String, User)} for a caller that passed {@link ProjectSecurityService#requireProjectAccess}. */
    @Transactional(readOnly = true)
    public WorkItem getWorkItemEntity(String projectId, String workItemId) {
        return findWorkItemInProject(projectId, workItemId);
    }

    /**
     * List Work Item entities in a project with the standard optional type/status/workflow filters.
     * Used by the v2 controller.
     */
    @Transactional(readOnly = true)
    /** Pre-tags arity, kept so every existing caller reads as it did. No tag filter. */
    public List<WorkItem> listWorkItemEntities(String projectId, String type, String status, String workflow,
                                               User caller) {
        return listWorkItemEntities(projectId, type, status, workflow, null, caller);
    }

    @Transactional(readOnly = true)
    public List<WorkItem> listWorkItemEntities(String projectId, String type, String status, String workflow,
                                               String tag, User caller) {
        return listWorkItemEntities(projectId, type, status, workflow, tag, null, caller);
    }

    /**
     * As above, plus {@code dueBefore}: when given, only items that are still open (not in a terminal
     * status of their own Workflow) and due strictly before that date, soonest first. Terminal is a
     * Workflow's word, so it is judged here per item rather than in SQL.
     */
    @Transactional(readOnly = true)
    public List<WorkItem> listWorkItemEntities(String projectId, String type, String status, String workflow,
                                               String tag, LocalDate dueBefore, User caller) {
        return listWorkItemEntities(projectId,
                ListFilter.withoutHierarchy(type, status, workflow, tag, dueBefore), caller);
    }

    /**
     * Every filter {@code GET /work-items} understands. {@code parentId} is {@code none} (also null: top-level
     * items only), {@code any} (children included) or a Work Item id (that item's direct children);
     * {@code rootId} narrows to the whole subtree beneath that item and overrides {@code parentId}. {@code
     * priority} is the stored 0..3 form. {@code sort} is {@code updated|created|priority|dueOn|sequence}, or
     * null to leave the order alone. {@code q} keeps items whose display id or title contains it (case
     * insensitive); {@code limit} caps the result after filtering and ordering.
     */
    public record ListFilter(String type, String status, String workflow, String tag, LocalDate dueBefore,
                             String parentId, String rootId, String milestoneId, Integer priority,
                             String assigneeId, String sort, String q, Integer limit) {

        public static final String PARENT_NONE = "none";
        public static final String PARENT_ANY = "any";

        /** The pre-hierarchy list: children included, so a caller that predates them sees what it always did. */
        public static ListFilter withoutHierarchy(String type, String status, String workflow, String tag,
                                                  LocalDate dueBefore) {
            return new ListFilter(type, status, workflow, tag, dueBefore, PARENT_ANY, null, null, null, null, null, null,
                    null);
        }
    }

    /**
     * Lists a project's Work Items under {@link ListFilter}. {@code dueBefore} keeps only items still open
     * (terminal is a Workflow's word, so it is judged here per item rather than in SQL) and orders them
     * soonest first unless a {@code sort} says otherwise.
     */
    @Transactional(readOnly = true)
    public List<WorkItem> listWorkItemEntities(String projectId, ListFilter filter, User caller) {
        verifyReadAccess(projectId, caller.getId());
        return listWorkItemEntities(projectId, filter);
    }

    /**
     * {@link #listWorkItemEntities(String, ListFilter, User)} for a caller that has already passed {@link
     * ProjectSecurityService#requireProjectAccess}: a member, or a project-scoped machine credential of this project
     * (a project API key, or a workflow run's MCP token).
     */
    @Transactional(readOnly = true)
    public List<WorkItem> listWorkItemEntities(String projectId, ListFilter filter) {
        String parent = blankToNull(filter.parentId());
        String rootId = blankToNull(filter.rootId());
        Set<String> subtree = null;
        if (rootId != null) {
            WorkItem root = findWorkItemInProject(projectId, rootId);
            subtree = new LinkedHashSet<>(workItemRepository.findSubtreeIds(root.getId()));
            subtree.remove(root.getId());
            parent = ListFilter.PARENT_ANY;
        }
        boolean topLevelOnly = parent == null || ListFilter.PARENT_NONE.equals(parent);
        String parentFilter = topLevelOnly || ListFilter.PARENT_ANY.equals(parent) ? null : parent;

        // The tag is normalised the same way it is on write, or filtering by a tag someone typed with a
        // capital would silently match nothing.
        String q = blankToNull(filter.q() == null ? null : filter.q().trim());
        Integer limit = filter.limit() == null ? null : Math.max(1, Math.min(filter.limit(), MAX_LIST_LIMIT));
        List<WorkItem> items;
        if (q == null && limit == null) {
            items = workItemRepository.findByProjectFiltered(projectId, blankToNull(filter.type()),
                    blankToNull(filter.status()), blankToNull(filter.workflow()), normalizeTag(filter.tag()),
                    parentFilter, topLevelOnly, blankToNull(filter.milestoneId()), filter.priority(),
                    blankToNull(filter.assigneeId()));
        } else {
            // Search and page in SQL. The page is only safe when nothing narrows the rows afterwards in Java.
            boolean pageInSql = limit != null && subtree == null && filter.dueBefore() == null;
            items = workItemRepository.searchByProjectFiltered(projectId, blankToNull(filter.type()),
                    blankToNull(filter.status()), blankToNull(filter.workflow()), normalizeTag(filter.tag()),
                    parentFilter, topLevelOnly, blankToNull(filter.milestoneId()), filter.priority(),
                    blankToNull(filter.assigneeId()), q == null ? null : likePattern(q),
                    pageInSql ? PageRequest.of(0, limit) : Pageable.unpaged());
        }

        if (subtree != null) {
            Set<String> inSubtree = subtree;
            items = items.stream().filter(i -> inSubtree.contains(i.getId())).toList();
        }
        if (filter.dueBefore() != null) {
            StatechartCache charts = new StatechartCache(workItemWorkflowService, projectId);
            items = items.stream()
                    .filter(i -> i.getDueOn() != null && i.getDueOn().isBefore(filter.dueBefore()))
                    .filter(i -> !charts.isTerminal(i))
                    .sorted(Comparator.comparing(WorkItem::getDueOn))
                    .toList();
        }
        items = exactIdFirst(sorted(items, filter.sort()), q);
        return limit != null && items.size() > limit ? items.subList(0, limit) : items;
    }

    /** Largest page {@code limit} can ask for. */
    public static final int MAX_LIST_LIMIT = 100;

    /** A lower-cased contains-pattern for LIKE ... ESCAPE '\', with the user's {@code % _ \} taken literally. */
    public static String likePattern(String text) {
        String escaped = text.toLowerCase(Locale.ROOT).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
        return "%" + escaped + "%";
    }

    /** The item whose display id is exactly the search text, ahead of the rest in their own order. */
    private static List<WorkItem> exactIdFirst(List<WorkItem> items, String q) {
        if (q == null) {
            return items;
        }
        return items.stream()
                .sorted(Comparator.comparing(i -> !(i.getProject().getKey() + "-" + i.getSequenceNumber()).equalsIgnoreCase(q)))
                .toList();
    }

    /** Orders by {@code sort}; null or unknown leaves the order as it came. Items missing the key sort last. */
    private static List<WorkItem> sorted(List<WorkItem> items, String sort) {
        if (sort == null || sort.isBlank()) {
            return items;
        }
        Comparator<WorkItem> order = switch (sort) {
            case "updated" -> Comparator.comparing(WorkItem::getUpdatedAt, Comparator.reverseOrder());
            case "created" -> Comparator.comparing(WorkItem::getCreatedAt, Comparator.reverseOrder());
            case "priority" -> Comparator.comparing(WorkItem::getPriority,
                    Comparator.nullsLast(Comparator.<Integer>naturalOrder()));
            case "dueOn" -> Comparator.comparing(WorkItem::getDueOn,
                    Comparator.nullsLast(Comparator.<LocalDate>naturalOrder()));
            case "sequence" -> Comparator.comparing(WorkItem::getSequenceNumber);
            default -> throw new BusinessException(
                    "sort must be one of updated, created, priority, dueOn, sequence, got '" + sort + "'");
        };
        // Sequence number as the tiebreak keeps the order stable between calls.
        return items.stream().sorted(order.thenComparing(WorkItem::getSequenceNumber)).toList();
    }

    /** A blank {@code dueOn} clears the date; anything else must be an ISO {@code yyyy-MM-dd} date. */
    private static LocalDate parseDueOn(String dueOn) {
        if (dueOn.isBlank()) {
            return null;
        }
        try {
            return LocalDate.parse(dueOn.trim());
        } catch (DateTimeParseException e) {
            throw new BusinessException("dueOn must be a date (yyyy-MM-dd), or empty to clear it");
        }
    }

    /**
     * A tag as it is stored: trimmed, lower-cased, blank treated as absent.
     *
     * <p>Lower-casing is what stops "Autumn" and "autumn" becoming two tags that look identical in a
     * filter list and match different items. Applied on both write and filter so the two cannot disagree.
     */
    static String normalizeTag(String tag) {
        if (tag == null) {
            return null;
        }
        String trimmed = tag.trim().toLowerCase(Locale.ROOT);
        return trimmed.isEmpty() ? null : trimmed;
    }

    /** The stored form of a whole set, preserving the order they were given in. */
    static Set<String> normalizeTags(Collection<String> tags) {
        Set<String> normalized = new LinkedHashSet<>();
        if (tags != null) {
            for (String tag : tags) {
                String value = normalizeTag(tag);
                if (value != null) {
                    normalized.add(value);
                }
            }
        }
        return normalized;
    }

    /**
     * Resolve a Work Item by its human-readable display id (e.g. "COND-42"). The trailing integer after the
     * last {@code -} is the project-scoped sequence number; the project key prefix is informational. Applies
     * the same read-access check as {@link #getWorkItemEntity}. Throws {@link EntityNotFoundException} (→ 404)
     * when the display id is malformed, the sequence number does not exist, or it belongs to another project.
     */
    @Transactional(readOnly = true)
    public WorkItem resolveByDisplayId(String projectId, String displayId, User caller) {
        verifyReadAccess(projectId, caller.getId());
        return resolveByDisplayId(projectId, displayId);
    }

    /** {@link #resolveByDisplayId(String, String, User)} for a caller that passed {@link ProjectSecurityService#requireProjectAccess}. */
    @Transactional(readOnly = true)
    public WorkItem resolveByDisplayId(String projectId, String displayId) {
        Integer sequenceNumber = parseSequenceNumber(displayId);
        if (sequenceNumber == null) {
            throw new EntityNotFoundException("Work Item not found");
        }
        return workItemRepository.findByProjectIdAndSequenceNumber(projectId, sequenceNumber)
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
    }

    /**
     * Resolve a Work Item by either its raw id or its display id (e.g. "COND-42"), for any {@link
     * ProjectActor} -- a human caller or a machine actor (the coordinator's {@code get_work_item} tool).
     * Tries a raw-id lookup first (via {@link WorkItemRepository#findByIdWithProjectAndAssignee}, so the
     * caller gets the same eagerly-fetched project/assignee as a plain id lookup would), then falls back
     * to display-id sequence-number parsing on a miss -- mirrors {@link #resolveByDisplayId}'s malformed-
     * id tolerance rather than throwing on a ref that simply isn't a display id. Applies the same read-
     * access check as {@link #getWorkItemEntity} for a human caller; a machine actor skips it, matching
     * {@link #createWorkItem(String, String, String, String, String, ProjectActor)}'s machine
     * short-circuit -- coordination tools have no {@code project_members} row to check against.
     */
    @Transactional(readOnly = true)
    public WorkItem resolveByReference(String projectId, String ref, ProjectActor actor) {
        if (!actor.isMachine()) {
            verifyReadAccess(projectId, actor.user().getId());
        }
        WorkItem item = workItemRepository.findByIdWithProjectAndAssignee(ref)
                .filter(i -> projectId.equals(i.getProject().getId()))
                .orElse(null);
        if (item != null) {
            return item;
        }
        Integer sequenceNumber = parseSequenceNumber(ref);
        if (sequenceNumber == null) {
            throw new EntityNotFoundException("Work Item not found: " + ref);
        }
        return workItemRepository.findByProjectIdAndSequenceNumber(projectId, sequenceNumber)
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found: " + ref));
    }

    /**
     * List Work Items in a project with the same optional type/status/workflow filters as {@link
     * #listWorkItemEntities}, capped at the query level (see {@link
     * WorkItemRepository#findByProjectFilteredLimited}) rather than fetched-then-truncated -- backs the
     * coordinator's {@code list_work_items} tool. No read-access check: unlike {@link
     * #listWorkItemEntities}'s human caller, a coordination tool's machine caller has no {@code
     * project_members} row to check, matching {@link #resolveByReference}'s machine short-circuit.
     */
    @Transactional(readOnly = true)
    public List<WorkItem> listWorkItemsForAgent(String projectId, String type, String status, String workflow,
                                                int limit) {
        String typeFilter = (type != null && !type.isBlank()) ? type : null;
        String statusFilter = (status != null && !status.isBlank()) ? status : null;
        String workflowFilter = (workflow != null && !workflow.isBlank()) ? workflow : null;
        return workItemRepository.findByProjectFilteredLimited(projectId, typeFilter, statusFilter, workflowFilter, limit);
    }

    private static Integer parseSequenceNumber(String displayId) {
        if (displayId == null) {
            return null;
        }
        int dash = displayId.lastIndexOf('-');
        String tail = dash >= 0 ? displayId.substring(dash + 1) : displayId;
        try {
            return Integer.valueOf(tail.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** Unresolved comment count for a single Work Item (optional enrichment for v2 responses). */
    @Transactional(readOnly = true)
    public long unresolvedCommentCount(String workItemId) {
        return commentRepository.countUnresolvedByWorkItemId(workItemId);
    }

    /** Unresolved comment counts keyed by Work Item id, for a batch (optional enrichment for v2 lists). */
    @Transactional(readOnly = true)
    public Map<String, Long> unresolvedCommentCounts(List<String> workItemIds) {
        Map<String, Long> counts = new HashMap<>();
        if (workItemIds != null && !workItemIds.isEmpty()) {
            commentRepository.countUnresolvedByWorkItemIds(workItemIds).forEach(row ->
                    counts.put((String) row[0], (Long) row[1]));
        }
        return counts;
    }

    /**
     * Where these Work Items ended up outside Conductor, keyed by Work Item id — their link Assets, oldest
     * first.
     *
     * <p>Deliberately says nothing about publishing. It is the item's own recorded links, whatever they
     * are: a Post's live posts, an Issue's pull request. That keeps the Work Item list and calendar free of
     * any one area's vocabulary while still answering the question a human actually has in front of them —
     * "it says published; where *is* it?" — without opening the item.
     *
     * <p>One query for the whole batch. The alternative walks each item's assets in turn, which on a list
     * surface is an N+1 that grows with the backlog.
     */
    @Transactional(readOnly = true)
    public Map<String, List<Asset>> externalLinks(List<String> workItemIds) {
        if (workItemIds == null || workItemIds.isEmpty()) {
            return Map.of();
        }
        Map<String, List<Asset>> byItem = new HashMap<>();
        for (Asset asset : assetRepository.findLinkAssetsByWorkItemIds(workItemIds)) {
            if (asset.getWorkItem() == null) {
                continue;
            }
            byItem.computeIfAbsent(asset.getWorkItem().getId(), id -> new ArrayList<>()).add(asset);
        }
        return byItem;
    }

    /**
     * System-initiated transition when a Work Item's linked pull request merges (GitHub webhook automation).
     * There is intentionally NO {@code User caller} and NO caller-role / Review-gate check: this is an
     * automated system action and the merge is the authority.
     *
     * <p><b>Transition policy:</b> the merge advances the Work Item through the Workflow edge declared with
     * {@code trigger: pr_merged} from its current status (for ENGINEERING that is {@code CODE_REVIEW → DONE}).
     * If the bound Workflow declares no such edge from the current status (e.g. the Work Item is already terminal,
     * or skipped the review status), the PR is recorded as an Asset and the status is left unchanged. This is
     * the statechart-driven generalization of the former "force DONE from any state".
     *
     * @param projectId      the project the connection belongs to (cross-project guard already applied by caller)
     * @param projectKey     the Work Item's project key (from the PR body "closes conductor/KEY-N")
     * @param sequenceNumber the Work Item sequence number
     * @param pullRequestUrl the merged PR's html_url (may be null/blank → not stored)
     */
    @Transactional
    public void completeFromPullRequest(String projectId, String projectKey, int sequenceNumber,
                                        String pullRequestUrl) {
        WorkItem workItem = workItemRepository.findByProjectKeyAndSequenceNumber(projectKey, sequenceNumber)
                .orElseThrow(() -> new EntityNotFoundException(
                        "No Work Item found for " + projectKey + "-" + sequenceNumber));
        if (!workItem.getProject().getId().equals(projectId)) {
            throw new EntityNotFoundException(
                    projectKey + "-" + sequenceNumber + " does not belong to project " + projectId);
        }

        String previousStatus = workItem.getCurrentStatus();
        Optional<StatechartTransition> applied;
        String blockedReason = null;
        try {
            applied = workItemWorkflowService.applySystemTransition(
                    projectId, workItem, WorkItemWorkflowService.TRIGGER_PR_MERGED);
        } catch (UnprocessableEntityException refused) {
            // The edge exists but a gate (required fields, publish gate) refused it. The status was never
            // set; a webhook must not fail or roll back over that, so the PR is still recorded below and
            // the blocked move is announced like any other blocked automatic transition.
            applied = Optional.empty();
            blockedReason = refused.getMessage();
        }
        workItemRepository.save(workItem);

        // COND-18 E5: record the merged PR as a github_pr Asset. Idempotent on (workItem, type, ref).
        // Must run BEFORE publishStatusChanged below: KnowledgeSignalSink's terminal-status ingestion
        // snapshots the Work Item synchronously off this same transaction, and it's the pending Hibernate
        // session's auto-flush of this insert that puts the merged-PR Asset into that snapshot. Reorder
        // these two calls and a PR-merge-to-terminal transition would file without its own PR asset.
        assetService.recordAsset(workItem, "github_pr", pullRequestUrl, "Pull Request", "link");

        if (applied.isPresent()) {
            publishStatusChanged(projectId, workItem, previousStatus, workItem.getCurrentStatus(), pullRequestUrl);
        } else if (blockedReason != null) {
            log.warn("PR merge for {}-{}: auto-transition from {} blocked: {}",
                    projectKey, sequenceNumber, previousStatus, blockedReason);
            String target = workItemWorkflowService.resolveFor(projectId, workItem)
                    .triggeredTransitionFrom(previousStatus, WorkItemWorkflowService.TRIGGER_PR_MERGED)
                    .map(StatechartTransition::to).orElse(previousStatus);
            publishAutoTransitionBlocked(projectId, workItem, previousStatus, target, blockedReason);
        } else {
            log.info("PR merge for {}-{}: workflow {} declares no '{}' transition from status {}; "
                            + "recorded PR asset only, status unchanged",
                    projectKey, sequenceNumber, workItem.getWorkflow(),
                    WorkItemWorkflowService.TRIGGER_PR_MERGED, previousStatus);
        }
    }

    /**
     * Fire the single, Workflow-agnostic {@link EventType#WORK_ITEM_STATUS_CHANGED} event, enriched with the
     * Workflow's {@code noun} and the target status's display label/category so the notification provider can
     * format it for any Workflow without hardcoded status names. Public so the {@code LifecycleTriggerDispatcher}
     * publishes an identically-enriched event per cascade hop rather than duplicating the enrichment.
     */
    /**
     * The status this item's Workflow publishes from, by its own definition — the legacy {@code SCHEDULED}
     * when the definition cannot be resolved, so a status change is never refused over a lookup failure.
     */
    private String scheduledStatusFor(String projectId, WorkItem workItem) {
        Statechart statechart = resolveStatechartOrNull(projectId, workItem);
        return statechart == null ? PublishingWorkflow.LEGACY_SCHEDULED_STATUS
                : PublishingWorkflow.scheduledStatus(statechart).orElse(PublishingWorkflow.LEGACY_SCHEDULED_STATUS);
    }

    /** The item's own bound statechart, or null when it cannot be resolved (an unseeded project's Workflow). */
    private Statechart resolveStatechartOrNull(String projectId, WorkItem workItem) {
        try {
            return workItemWorkflowService.resolveFor(projectId, workItem);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * Whether a patch carrying these values would actually change the Post's schedule — the same rules
     * {@link PublishBundleGuard} used to use to decide whether to revert an edit, now used only to decide
     * whether a re-time is needed at all. The fire time is compared as an instant, so re-sending the same
     * moment in a different offset is not a change; a blank timezone clears a zone that was set.
     */
    private static boolean schedulePatchChanges(WorkItem post, OffsetDateTime fireTime, String scheduleTimezone,
                                                Boolean publishOnApproval) {
        if (fireTime != null && !sameInstant(fireTime, post.getScheduledFor())) {
            return true;
        }
        if (scheduleTimezone != null
                && !Objects.equals(blankToNull(scheduleTimezone), blankToNull(post.getScheduleTimezone()))) {
            return true;
        }
        return publishOnApproval != null && publishOnApproval != post.isPublishOnApproval();
    }

    private static boolean sameInstant(OffsetDateTime left, OffsetDateTime right) {
        return left != null && right != null && left.toInstant().equals(right.toInstant());
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    /** Applies PATCH semantics to the schedule fields alone: {@code null} means "field absent — unchanged". */
    private static void applyScheduleFields(WorkItem workItem, OffsetDateTime scheduledFor,
                                            String rawScheduleTimezone, String validatedTimezone,
                                            Boolean publishOnApproval) {
        if (scheduledFor != null) {
            workItem.setScheduledFor(scheduledFor);
        }
        if (rawScheduleTimezone != null) {
            workItem.setScheduleTimezone(validatedTimezone);
        }
        if (publishOnApproval != null) {
            workItem.setPublishOnApproval(publishOnApproval);
        }
    }

    /**
     * Validates a re-time of an already-scheduled Post with the same {@link PostScheduleValidator} the
     * approval gate uses, so a new fire time that has crept inside a destination's floor — or any other
     * schedule problem — is refused with the gate's own plain-language message rather than silently
     * accepted. Reads the Work Item's own (already-mutated) schedule fields.
     *
     * @throws UnprocessableEntityException naming every schedule problem found, mirroring the 422 a refused
     *                                      transition throws
     */
    private void enforceScheduleValidity(WorkItem workItem) {
        List<String> problems = postScheduleValidator.inspect(workItem).stream()
                .filter(PublishFinding::blocks)
                .map(PublishFinding::message)
                .toList();
        if (!problems.isEmpty()) {
            throw new UnprocessableEntityException(
                    "Cannot reschedule this post: " + String.join(" ", problems));
        }
    }

    /**
     * What leaving the scheduled status does, beyond the status itself: any native-lane hand-off is revoked,
     * so a Facebook or YouTube post already handed to the platform does not still go live after an
     * unschedule, an edit-revert or a delete. A failed revocation throws, and the caller must not commit
     * the status change. Public so a system-triggered move gets the same treatment a human's does.
     *
     * @param fromStatus the status the item is leaving; the item's own status is already the new one
     */
    public void applyScheduledExit(String projectId, WorkItem workItem, String fromStatus) {
        String scheduledStatus = scheduledStatusFor(projectId, workItem);
        if (scheduledStatus.equals(fromStatus) && !scheduledStatus.equals(workItem.getCurrentStatus())) {
            nativeHandoffService.unschedule(workItem);
            clearDerivedFireTime(workItem);
        }
    }

    /** A publish-on-approval fire time was derived at scheduling; leaving that status forgets it. */
    private static void clearDerivedFireTime(WorkItem workItem) {
        if (workItem.isPublishOnApproval()) {
            workItem.setScheduledFor(null);
        }
    }

    /**
     * Tells the project that an approval landed but the item could not take the edge it would have taken
     * on its own. Enriched the same way a status change is (noun, area, display id, the publishing flag
     * notification routing reads), so it lands in the Publishing channel beside the status changes it
     * failed to produce.
     */
    public void publishAutoTransitionBlocked(String projectId, WorkItem workItem, String fromStatus,
                                             String toStatus, String reason) {
        Statechart statechart = workItemWorkflowService.resolveFor(projectId, workItem);
        Map<String, Object> meta = new HashMap<>();
        meta.put("workItemId", workItem.getId());
        meta.put("workItemTitle", workItem.getTitle());
        workItemWorkflowService.stampItemContext(meta, projectId, workItem, statechart, false);
        meta.put(ChannelGroup.META_PUBLISHES, String.valueOf(declaresPublishTargets(statechart)));
        meta.put("fromStatus", fromStatus);
        meta.put("toStatus", toStatus);
        meta.put("reason", reason == null ? "" : reason);
        signalBus.publish(Signal.of(SignalTypes.CONDUCTOR_WORK_ITEM_AUTO_TRANSITION_BLOCKED, projectId,
                workItem.getId(), Instant.now(), meta, new SignalOrigin("work_item", workItem.getId())));
    }

    /**
     * What entering the scheduled status does, beyond the status itself. A target's fireTime is copied from
     * the Post when the target is selected, so a Post rescheduled after its targets were chosen would
     * otherwise fire at the old time — the schedulers read fireTime off the row, never off the Work Item —
     * so it is re-stamped before any hand-off reads it. Then native-lane targets whose fire time is inside
     * the platform window are handed off; far-future ones stay PENDING for the deferred sweep.
     *
     * <p>Public and separate from {@link #patchWorkItem} so a system-triggered transition into the
     * scheduled status ({@code LifecycleTriggerDispatcher}) gets exactly the same side effects a human
     * "Schedule" click does.
     */
    public void applyScheduledEntry(String projectId, WorkItem workItem) {
        if (!scheduledStatusFor(projectId, workItem).equals(workItem.getCurrentStatus())) {
            return;
        }
        // Publish-on-approval: this moment is the schedule. The earliest every destination accepts, so the
        // re-stamp and hand-off below carry a time no platform will refuse.
        if (workItem.isPublishOnApproval()) {
            workItem.setScheduledFor(publishTargetService.earliestFireTime(workItem));
            workItemRepository.save(workItem);
        }
        // A destination revoked on the way out of the scheduled status comes back first, so the re-stamp
        // and the hand-off below see it as the fresh PENDING row it now is.
        publishTargetService.reviveRevokedTargets(workItem);
        publishTargetService.restampFireTimes(workItem);
        nativeHandoffService.handoffForPost(workItem);
        // Each target now gets a timed request for its next step (dispatch, hand-off, or confirmation) so it
        // fires on the minute even on a Cloud Run instance that is asleep; the pollers remain as a sweep.
        publishTaskArmer.armPost(workItem);
    }

    /**
     * As {@link #applyScheduledEntry}, but for a schedule change made <b>in the same transaction</b> as the
     * revoke that preceded it — a re-time in place on a Post that is already in its scheduled status.
     *
     * <p>Not a call to {@link #applyScheduledEntry}: that method revives and restamps through {@link
     * PublishTargetService#reviveRevokedTargets} / {@link PublishTargetService#restampFireTimes}, both
     * {@code REQUIRES_NEW}. A fresh transaction reads only committed data, so it would never see the revoke
     * this same transaction just made — the row would stay {@code REVOKED} forever, invisible to every
     * poller. This uses the same-transaction variants instead, so the revival is part of this commit.
     *
     * <p>{@link NativeHandoffService#handoffForPost} is still called for symmetry with a fresh entry, but is
     * best-effort here: its own claim runs in its own fresh transaction (it is, by design, meant to run
     * standalone as a poller/task handler) and so cannot see this transaction's uncommitted revival either —
     * it safely finds nothing to do. What actually delivers the hand-off is {@link PublishTaskArmer#armPost},
     * which re-reads the row through this same persistence context and schedules its task for <em>after</em>
     * this transaction commits, when the new {@code PENDING} row and fire time are visible to everyone.
     */
    private void reenterScheduledStatusInPlace(String projectId, WorkItem workItem) {
        if (workItem.isPublishOnApproval()) {
            workItem.setScheduledFor(publishTargetService.earliestFireTime(workItem));
            workItemRepository.save(workItem);
        }
        publishTargetService.reviveRevokedTargetsInSameTransaction(workItem);
        publishTargetService.restampFireTimesInSameTransaction(workItem);
        nativeHandoffService.handoffForPost(workItem);
        publishTaskArmer.armPost(workItem);
    }

    /**
     * Whether this Workflow treats publishing as a concept, by the one rule the whole pipeline uses: it
     * declares an asset type named for a publishable platform ({@link PublishPlatformRegistry#declaresPublishing}).
     * The validators gate on the same call, and notification routing reads this, so the two agree about
     * what a publishing Workflow is by construction.
     */
    private boolean declaresPublishTargets(Statechart statechart) {
        return platformRegistry.declaresPublishing(statechart);
    }

    /**
     * Announces a status change and rolls completion up to the item's parents. Every status write in the
     * product ends here (the patch, a PR merge, a lifecycle cascade, a review verdict, a publish outcome), so
     * this is the one place the parent roll-up is hooked: a TASK parent whose children are all finished takes
     * its {@code children_done} edge (see {@link WorkItemHierarchyService#onChildStatusChanged}). Call it after
     * the new status has been saved.
     */
    public void publishStatusChanged(String projectId, WorkItem workItem, String fromStatus, String toStatus,
                                     String prUrl) {
        announceStatusChanged(projectId, workItem, fromStatus, toStatus, prUrl);
        rollUpToParents(projectId, workItem);
    }

    /** The announcement alone; the parents moved by a roll-up use this so they do not roll up again. */
    private void announceStatusChanged(String projectId, WorkItem workItem, String fromStatus, String toStatus,
                                       String prUrl) {
        Statechart statechart = workItemWorkflowService.resolveFor(projectId, workItem);
        Map<String, Object> meta = new HashMap<>();
        meta.put("workItemId", workItem.getId());
        meta.put("workItemTitle", workItem.getTitle());
        meta.put("projectId", projectId);
        if (workItem.getWorkflow() != null) {
            meta.put("workflow", workItem.getWorkflow());
        }
        // noun, area and displayId: without the area and display id a card about a Post pointed at
        // /issues/{uuid}. The shared helper, with the statechart already resolved above.
        workItemWorkflowService.stampItemContext(meta, projectId, workItem, statechart, false);
        // Lets notification routing prefer a Publishing channel without knowing any Workflow's area name:
        // the same asset_types rule the publishing validators use, decided here where the statechart is.
        meta.put(ChannelGroup.META_PUBLISHES, String.valueOf(declaresPublishTargets(statechart)));
        meta.put("fromStatus", fromStatus);
        meta.put("toStatus", toStatus);
        statechart.status(toStatus).ifPresent(s -> {
            meta.put("toStatusLabel", s.displayLabel());
            if (s.category() != null) {
                meta.put("toCategory", s.category());
            }
            // Stamped alongside (not instead of) toCategory: WorkflowSeeder writes workflow_definitions
            // directly, bypassing WorkflowDefinitionValidator, so a seeded-but-category-less Workflow can
            // reach a terminal status with toCategory absent. KnowledgeSignalSink's terminal gate falls
            // back to this explicit boolean so that gap doesn't silently file nothing forever.
            meta.put("toTerminal", s.terminal());
        });
        if (workItem.getAssignee() != null) {
            User a = workItem.getAssignee();
            meta.put("assigneeName", a.getName() != null ? a.getName() : a.getEmail());
        }
        if (prUrl != null && !prUrl.isBlank()) {
            meta.put("prUrl", prUrl);
        }
        signalBus.publish(Signal.of(SignalTypes.CONDUCTOR_WORK_ITEM_STATUS_CHANGED, projectId, workItem.getId(),
                Instant.now(), meta, new SignalOrigin("work_item", workItem.getId())));
    }

    @Transactional
    public void saveWorkItemTasks(String projectId, String workItemId, JsonNode tasks) {
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        // Identical means equal as parsed JSON (the column is jsonb: key order and whitespace are not stored).
        // An identical save writes nothing, so updated_at stays put. Stated here rather than left to Hibernate's
        // dirty check, which is what keeps it from writing today.
        if (tasks != null && tasks.equals(workItem.getWorkItemTasks())) {
            return;
        }
        workItem.setWorkItemTasks(tasks);
        workItemRepository.save(workItem);
    }

    @Transactional(readOnly = true)
    public JsonNode getWorkItemTasks(String projectId, String workItemId) {
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        JsonNode tasks = workItem.getWorkItemTasks();
        if (tasks == null) {
            throw new EntityNotFoundException("No tasks found for Work Item " + workItemId);
        }
        return tasks;
    }

    /**
     * Resolve a caller-supplied schedule timezone to the value to store: {@code null} for absent or blank
     * (blank clears), otherwise the zone id itself once {@link ZoneId#of} confirms it resolves. Unknown
     * zones surface as a {@link BusinessException} so {@code GlobalExceptionHandler} renders an RFC 7807
     * 400 rather than letting a bad zone reach the column.
     */
    private static String validateTimezone(String scheduleTimezone) {
        if (scheduleTimezone == null || scheduleTimezone.isBlank()) {
            return null;
        }
        try {
            ZoneId.of(scheduleTimezone);
        } catch (DateTimeException e) {
            throw new BusinessException("Unknown time zone: '" + scheduleTimezone
                    + "'. Expected an IANA zone id such as America/New_York.");
        }
        return scheduleTimezone;
    }

    private void verifyMembership(String projectId, String userId) {
        if (!projectSecurityService.isProjectMember(projectId, userId)) {
            throw new ForbiddenException("You must be a project member to perform this action");
        }
    }

    private void verifyReadAccess(String projectId, String userId) {
        if (!projectRepository.existsById(projectId)) {
            throw new EntityNotFoundException("Project not found");
        }
        if (!projectSecurityService.isProjectMember(projectId, userId)) {
            throw new ForbiddenException("You do not have access to this project");
        }
    }

    /** Deletes a Work Item; refuses one that is live on a platform (use the overload with {@code confirmLive}). */
    @Transactional
    public void deleteWorkItem(String projectId, String workItemId, User caller) {
        deleteWorkItem(projectId, workItemId, caller, false);
    }

    /**
     * Deletes a Work Item. A Post with a destination that is PUBLISHED is live on a platform; deleting it only
     * removes it from Conductor and leaves the live post behind, so it is refused (409) unless the caller
     * states that it knows ({@code confirmLive}). A bulk or automated caller never passes it.
     */
    @Transactional
    public void deleteWorkItem(String projectId, String workItemId, User caller, boolean confirmLive) {
        deleteWorkItem(projectId, workItemId, caller, confirmLive, false);
    }

    /**
     * As above. A Work Item with children is refused (409, naming how many) unless {@code cascade}: then
     * its whole subtree goes with it, deepest first, each item through the same checks as a lone delete --
     * so a live Post anywhere beneath still needs {@code confirmLive}. Without the cascade the children
     * would be silently orphaned to the top level by the {@code ON DELETE SET NULL} foreign key.
     */
    @Transactional
    public void deleteWorkItem(String projectId, String workItemId, User caller, boolean confirmLive,
                               boolean cascade) {
        verifyMembership(projectId, caller.getId());
        projectSecurityService.requireEditor(projectId, caller.getId());
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        List<String> subtree = workItemRepository.findSubtreeIds(workItem.getId());
        if (subtree.size() > 1) {
            if (!cascade) {
                throw new ConflictException("This Work Item has " + (subtree.size() - 1) + " sub-items. "
                        + "Delete them with it (cascade=true), or move or delete them first.");
            }
            // Refuse for a live item anywhere beneath BEFORE revoking or deleting anything, so a refusal
            // cannot leave some of the subtree already unscheduled on its platform.
            if (!confirmLive && subtree.stream().skip(1).anyMatch(publishTargetService::hasPublishedTarget)) {
                throw new ConflictException("A sub-item is live on a platform. Deleting it only removes it from "
                        + "Conductor and leaves the live post behind; confirm to delete it anyway.");
            }
            // Parents come before children in the subtree order, so walk it backwards.
            for (int i = subtree.size() - 1; i > 0; i--) {
                workItemRepository.findById(subtree.get(i)).ifPresent(child -> deleteOne(child, confirmLive));
            }
        }
        deleteOne(workItem, confirmLive);
    }

    private void deleteOne(WorkItem workItem, boolean confirmLive) {
        if (!confirmLive && publishTargetService.hasPublishedTarget(workItem.getId())) {
            throw new ConflictException("This post is live on a platform. Deleting it only removes it from "
                    + "Conductor and leaves the live post behind; confirm to delete it anyway.");
        }
        // Deleting a scheduled Post must not leave a live post behind on the platform.
        nativeHandoffService.unschedule(workItem);
        // Then its destinations, before the Post: the revoke loaded them, and Hibernate refuses to flush
        // managed rows whose Work Item was removed underneath them.
        publishTargetService.deleteAllForWorkItem(workItem.getId());
        // The document rows go with the Work Item (ON DELETE CASCADE); every version of every document goes once
        // that has committed. The folder is built from server ids only and ends in '/'.
        // Trashed documents go with it too (COND-162): the cascade takes every row, the folder every object.
        String documentsFolder = workItem.getProject().getId() + "/issues/" + workItem.getId() + "/";
        List<String> documentIds = documentRepository != null && searchIndex != null
                ? documentRepository.findAllIdsByWorkItemId(workItem.getId()) : List.of();
        workItemRepository.delete(workItem);
        if (!documentIds.isEmpty()) {
            // After the document rows are gone (the cascade runs at the flush), the order a save also takes: the
            // document row, then its index row.
            workItemRepository.flush();
            documentIds.forEach(id ->
                    searchIndex.remove(com.conductor.search.SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, id));
        }
        com.conductor.creative.AfterCommitStorageCleanup.deletePrefixesAfterCommit(storageService,
                List.of(documentsFolder), org.slf4j.LoggerFactory.getLogger(WorkItemService.class));
    }

    private WorkItem findWorkItemInProject(String projectId, String workItemId) {
        WorkItem workItem = workItemRepository.findById(workItemId)
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
        if (!workItem.getProject().getId().equals(projectId)) {
            throw new EntityNotFoundException("Work Item not found");
        }
        return workItem;
    }
}
