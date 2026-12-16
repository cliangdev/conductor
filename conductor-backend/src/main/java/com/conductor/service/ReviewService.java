package com.conductor.service;

import com.conductor.entity.WorkItem;
import com.conductor.entity.MemberRole;
import com.conductor.entity.Review;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ForbiddenException;
import com.conductor.repository.WorkItemRepository;
import com.conductor.repository.WorkItemReviewerRepository;
import com.conductor.repository.ReviewRepository;
import com.conductor.repository.UserRepository;
import com.conductor.service.view.ReviewWithUser;
import com.conductor.notification.ChannelGroup;
import com.conductor.service.publish.PublishingWorkflow;
import com.conductor.signal.Signal;
import com.conductor.signal.SignalBus;
import com.conductor.signal.SignalOrigin;
import com.conductor.signal.SignalTypes;
import com.conductor.workflow.lifecycle.Statechart;
import com.conductor.workflow.lifecycle.StatechartTransition;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

@Service
public class ReviewService {

    private static final Set<String> VALID_VERDICTS = Set.of("APPROVED", "CHANGES_REQUESTED", "COMMENTED");

    /** The verdict that routes a Work Item back to its Workflow's changes-requested lane. */
    private static final String CHANGES_REQUESTED_VERDICT = "CHANGES_REQUESTED";

    /** The verdict that satisfies a review gate, and the only one a publish-bundle hash is recorded for. */
    private static final String APPROVED_VERDICT = "APPROVED";

    /** The {@code reviewOutcomes} token a Workflow declares to opt its gated edge into that routing. */
    private static final String REQUEST_CHANGES_OUTCOME = "request_changes";

    /** Shown when an author tries to approve (or be assigned to review) their own item on an independent gate. */
    public static final String INDEPENDENT_REVIEWER_MESSAGE = "This Workflow needs a reviewer other than the author";

    private final LifecycleTriggerDispatcher lifecycleTriggerDispatcher;
    private final ReviewRepository reviewRepository;
    private final WorkItemReviewerRepository workItemReviewerRepository;
    private final ProjectSecurityService projectSecurityService;
    private final WorkItemRepository workItemRepository;
    private final UserRepository userRepository;
    private final SignalBus signalBus;
    private final WorkItemWorkflowService workItemWorkflowService;
    private final WorkItemService workItemService;
    private final PublishBundleHasher publishBundleHasher;
    private final PublishingWorkflow publishingWorkflow;
    private final ReviewDocumentSnapshots documentSnapshots;

    public ReviewService(
            ReviewRepository reviewRepository,
            WorkItemReviewerRepository workItemReviewerRepository,
            ProjectSecurityService projectSecurityService,
            WorkItemRepository workItemRepository,
            UserRepository userRepository,
            SignalBus signalBus,
            WorkItemWorkflowService workItemWorkflowService,
            WorkItemService workItemService,
            PublishBundleHasher publishBundleHasher,
            LifecycleTriggerDispatcher lifecycleTriggerDispatcher,
            PublishingWorkflow publishingWorkflow,
            ReviewDocumentSnapshots documentSnapshots) {
        this.lifecycleTriggerDispatcher = lifecycleTriggerDispatcher;
        this.reviewRepository = reviewRepository;
        this.workItemReviewerRepository = workItemReviewerRepository;
        this.projectSecurityService = projectSecurityService;
        this.workItemRepository = workItemRepository;
        this.userRepository = userRepository;
        this.signalBus = signalBus;
        this.workItemWorkflowService = workItemWorkflowService;
        this.workItemService = workItemService;
        this.publishBundleHasher = publishBundleHasher;
        this.publishingWorkflow = publishingWorkflow;
        this.documentSnapshots = documentSnapshots;
    }

    /**
     * A recorded verdict plus what it did to the item: the {@code review_approved} cascade's outcome when
     * the Workflow declares such edges, else empty.
     */
    public record ReviewSubmission(Review review, Optional<LifecycleTriggerDispatcher.AutoTransition> autoTransition) {}

    @Transactional
    public Review submitReview(String projectId, String workItemId, String verdict, String body, User currentUser) {
        return submitReviewWithOutcome(projectId, workItemId, verdict, body, currentUser).review();
    }

    @Transactional
    public ReviewSubmission submitReviewWithOutcome(String projectId, String workItemId, String verdict, String body,
                                                    User currentUser) {
        if (!VALID_VERDICTS.contains(verdict)) {
            throw new BusinessException("Invalid verdict. Must be one of: APPROVED, CHANGES_REQUESTED, COMMENTED");
        }

        // One cached read answers both "is a member" and "may review".
        Set<MemberRole> callerRoles = projectSecurityService.effectiveRoles(projectId, currentUser.getId())
                .orElseThrow(() -> new ForbiddenException("You must be a project member to perform this action"));
        if (!callerRoles.contains(MemberRole.REVIEWER)) {
            throw new ForbiddenException("Only members with the Reviewer role (or Admins) can submit reviews");
        }

        boolean isAssignedReviewer = workItemReviewerRepository
                .findByWorkItemIdAndUserId(workItemId, currentUser.getId())
                .isPresent();

        if (!isAssignedReviewer) {
            throw new ForbiddenException("You are not an assigned reviewer");
        }

        // The path's project is what the role check above ran against, so the item must live in it.
        WorkItem workItem = workItemRepository.findById(workItemId)
                .filter(item -> item.getProject() != null && projectId.equals(item.getProject().getId()))
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));

        // A Workflow can ask for a reviewer other than the author: their approval would not count, so
        // refuse it outright instead of recording a verdict that silently does nothing.
        if (APPROVED_VERDICT.equals(verdict) && workItem.getCreatedBy() != null
                && currentUser.getId().equals(workItem.getCreatedBy().getId())
                && workItemWorkflowService.requiresIndependentReviewer(projectId, workItem)) {
            throw new BusinessException(INDEPENDENT_REVIEWER_MESSAGE);
        }

        Review review = reviewRepository.findByWorkItemIdAndReviewerId(workItemId, currentUser.getId())
                .orElseGet(() -> {
                    Review r = new Review();
                    r.setWorkItemId(workItemId);
                    r.setReviewerId(currentUser.getId());
                    return r;
                });

        review.setVerdict(verdict);
        review.setBody(body);
        review.setSubmittedAt(OffsetDateTime.now());
        bindToBundle(review, workItem, verdict);

        reviewRepository.save(review);
        // The documents as this verdict saw them, so a later edit can be reported (COND-174). Same transaction.
        documentSnapshots.record(review, workItemId);

        String workItemTitle = workItem != null ? workItem.getTitle() : workItemId;
        // A verdict on a Post belongs where its approval request went — see ReviewerService.assignReviewer.
        Map<String, Object> meta = new java.util.HashMap<>(Map.of(
                "workItemId", workItemId, "workItemTitle", workItemTitle, "verdict", verdict));
        meta.put(ChannelGroup.META_PUBLISHES, String.valueOf(publishingWorkflow.publishes(workItem)));
        workItemWorkflowService.stampRollupContext(meta, projectId, workItem);
        signalBus.publish(Signal.of(
                SignalTypes.CONDUCTOR_WORK_ITEM_REVIEW_SUBMITTED, projectId, workItemId, Instant.now(),
                meta, new SignalOrigin("work_item", workItemId)));

        Optional<LifecycleTriggerDispatcher.AutoTransition> autoTransition = routeOnVerdict(projectId, workItem, verdict);

        return new ReviewSubmission(review, autoTransition);
    }

    /**
     * Pin the verdict to what it was cast against (COND-23): the review round now open on the item, and — when
     * the item carries a publish bundle — the hash of that bundle. Both are re-stamped on every submission,
     * because the row is upserted per (work item, reviewer) and a reviewer changing their mind is a new verdict
     * about the bundle as it stands now.
     *
     * <p>Only an APPROVED verdict records a hash; anything else clears it, so a reviewer flipping an earlier
     * approval to CHANGES_REQUESTED cannot leave a hash behind that outlives the approval it belonged to.
     * An item with no publish targets records no hash at all and keeps gating on the review round alone.
     */
    private void bindToBundle(Review review, WorkItem workItem, String verdict) {
        if (workItem == null) {
            return;
        }
        review.setReviewRound(workItem.getCurrentReviewRound());
        boolean approvesABundle = APPROVED_VERDICT.equals(verdict) && publishBundleHasher.appliesTo(workItem);
        review.setBundleHash(approvesABundle ? publishBundleHasher.hash(workItem) : null);
    }

    /**
     * Move the Work Item onto the lane its bound Workflow declares for a {@code CHANGES_REQUESTED} verdict,
     * so a reviewer's rejection lands the item back with its author instead of leaving it parked in the
     * review status waiting for a human to move it by hand.
     *
     * <p>Entirely definition-driven — no status name is hardcoded here. A Workflow opts in by declaring both
     * halves of the contract:
     * <ol>
     *   <li>the review-gated edge out of the current status lists {@code request_changes} among its
     *       {@code reviewOutcomes} (i.e. the Workflow says this gate can be rejected, not just approved), and</li>
     *   <li>the Workflow declares an edge from the current status to a status whose id <em>is</em> the verdict
     *       ({@code CHANGES_REQUESTED}) — that edge, and the status it targets, are the definition's own
     *       statement of where a rejected item goes.</li>
     * </ol>
     * A Workflow declaring neither (ENGINEERING, whose gated {@code CODE_REVIEW -> DONE} edge has no
     * changes-requested lane) is untouched: reviews there stay advisory exactly as before.
     *
     * <p>An {@code APPROVED} verdict moves nothing by itself. Approval only <em>satisfies</em> the gate;
     * taking the now-unblocked edge stays with the doer — unless the Workflow says otherwise by declaring
     * {@code trigger: review_approved} on that edge, in which case the {@link LifecycleTriggerDispatcher}
     * runs the cascade the definition asks for (MARKETING: straight through Approved to Scheduled) and the
     * outcome comes back here for the reviewer to see. A Workflow declaring no such edge is untouched.
     */
    private Optional<LifecycleTriggerDispatcher.AutoTransition> routeOnVerdict(String projectId, WorkItem workItem,
                                                                                String verdict) {
        if (workItem == null) {
            return Optional.empty();
        }
        if (APPROVED_VERDICT.equals(verdict)) {
            Optional<LifecycleTriggerDispatcher.AutoTransition> outcome =
                    lifecycleTriggerDispatcher.onReviewApproved(projectId, workItem.getId());
            outcome.filter(LifecycleTriggerDispatcher.AutoTransition::blocked).ifPresent(blocked -> {
                WorkItem reloaded = workItemRepository.findById(workItem.getId()).orElse(workItem);
                Statechart statechart = workItemWorkflowService.resolveFor(projectId, reloaded);
                String next = statechart.triggeredTransitionFrom(blocked.toStatus(),
                                WorkItemWorkflowService.TRIGGER_REVIEW_APPROVED)
                        .map(StatechartTransition::to).orElse(blocked.toStatus());
                workItemService.publishAutoTransitionBlocked(projectId, reloaded, blocked.toStatus(), next,
                        blocked.blockedReason());
            });
            return outcome;
        }
        if (!CHANGES_REQUESTED_VERDICT.equals(verdict)) {
            return Optional.empty();
        }
        Statechart statechart = workItemWorkflowService.resolveFor(projectId, workItem);
        String fromStatus = workItem.getCurrentStatus();

        boolean gateAcceptsRejection = statechart.transitionsFrom(fromStatus).stream()
                .filter(StatechartTransition::requiresReview)
                .anyMatch(t -> t.reviewOutcomes().contains(REQUEST_CHANGES_OUTCOME));
        if (!gateAcceptsRejection) {
            return Optional.empty();
        }

        Optional<StatechartTransition> route = statechart.transition(fromStatus, verdict);
        if (route.isEmpty()) {
            return Optional.empty();
        }

        // The rejection closes the review round. Any approval already sitting on the item belongs to the round
        // just closed, so it can no longer satisfy the gate when the item is resubmitted — which is what stops
        // reviewer A's approval from clearing the gate after reviewer B sent the item back.
        workItem.setCurrentReviewRound(workItem.getCurrentReviewRound() + 1);
        workItem.setCurrentStatus(route.get().to());
        CycleTimestamps.stamp(statechart, workItem, fromStatus, route.get().to(), OffsetDateTime.now());
        workItemRepository.save(workItem);
        workItemService.publishStatusChanged(projectId, workItem, fromStatus, workItem.getCurrentStatus(), null);
        return Optional.empty();
    }

    @Transactional(readOnly = true)
    public List<ReviewWithUser> listReviews(String projectId, String workItemId, User currentUser) {
        if (!projectSecurityService.isProjectMember(projectId, currentUser.getId())) {
            throw new EntityNotFoundException("Project not found");
        }

        WorkItem workItem = workItemRepository.findById(workItemId)
                .filter(item -> item.getProject() != null && projectId.equals(item.getProject().getId()))
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
        List<Review> reviews = reviewRepository.findAllByWorkItemId(workItemId);
        // Hashed at most once for the whole listing, and keyed on whether the ITEM has a bundle — not on
        // whether some review already carries a hash. Keying on the reviews left a hole: an item approved
        // while it had no publish targets has only null-hash reviews, so the hash was never computed, so
        // "does this review still stand?" answered yes forever, even after targets, media and a rewritten
        // caption arrived. That is precisely the case the gate refuses, and the two must not disagree.
        String currentBundleHash = publishBundleHasher.appliesTo(workItem)
                ? publishBundleHasher.hash(workItem)
                : null;
        Map<String, List<ReviewWithUser.ChangedDocument>> changedByReview =
                documentSnapshots.changedSince(reviews, workItemId);
        // One user query for every reviewer, not one per review.
        Map<String, User> usersById = new java.util.HashMap<>();
        userRepository.findAllById(reviews.stream().map(Review::getReviewerId).distinct().toList())
                .forEach(u -> usersById.put(u.getId(), u));
        return reviews.stream()
                .map(review -> toReviewWithUser(review, workItem.getCurrentReviewRound(), currentBundleHash,
                        usersById.get(review.getReviewerId()),
                        changedByReview.getOrDefault(review.getId(), List.of())))
                .toList();
    }

    /**
     * Whether a review still stands, by the same two tests the review gate applies: it belongs to the open
     * review round, and — where it was bound to one — it was cast against the bundle the item currently
     * hashes to. A review predating V115 carries a null round and a null hash and skips both, exactly as it
     * does at the gate.
     *
     * <p>Duplicating the rule here rather than exposing it from {@code WorkItemWorkflowService} would be the
     * mistake it looks like, so if that rule ever changes, this must change with it. It is worth the risk
     * only because the alternative was worse: the detail panel counted approvals with no idea whether any
     * of them still applied, and would happily say "1 of 1 approved" beside a gate refusing to open.
     */
    private static boolean stillStands(Review review, int currentRound, String currentBundleHash) {
        if (review.getReviewRound() != null && review.getReviewRound() != currentRound) {
            return false;
        }
        if (review.getBundleHash() != null) {
            return review.getBundleHash().equals(currentBundleHash);
        }
        // No hash. Legacy (pre-V115, null round) is honoured; a modern review with no hash was given
        // when the item had no bundle to bind to, and cannot vouch for the one it has now.
        return review.getReviewRound() == null || currentBundleHash == null;
    }

    private ReviewWithUser toReviewWithUser(Review review, int currentRound, String currentBundleHash, User user,
                                          List<ReviewWithUser.ChangedDocument> changedDocuments) {
        return new ReviewWithUser(
                review.getReviewerId(),
                review.getVerdict(),
                review.getSubmittedAt(),
                review.getBody(),
                user != null ? user.getName() : null,
                user != null ? user.getAvatarUrl() : null,
                stillStands(review, currentRound, currentBundleHash),
                !changedDocuments.isEmpty(),
                changedDocuments);
    }
}
