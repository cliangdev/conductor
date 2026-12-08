package com.conductor.notification;

public enum EventType {
    /**
     * A Work Item was created, in its Workflow's starting status (e.g. an Issue in Draft). Opt-in per channel:
     * creation is not a status change, so {@link #WORK_ITEM_STATUS_CHANGED} never fires for it.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code toStatus}
     * <p>Optional metadata keys: {@code noun}, {@code toStatusLabel}, {@code toCategory}, {@code createdBy},
     * {@code publishes}, {@code area}, {@code displayId}
     */
    WORK_ITEM_CREATED("Work Item created"),

    /**
     * A Work Item's status has changed from one value to another. This is the single, Workflow-agnostic
     * status event (the legacy per-status events were collapsed into it so any Workflow's statuses notify
     * uniformly). The notification provider formats it from the enriched metadata.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code fromStatus}, {@code toStatus}
     * <p>Optional metadata keys: {@code workflow}, {@code noun}, {@code toStatusLabel}, {@code toCategory},
     * {@code assigneeName}, {@code prUrl}
     */
    WORK_ITEM_STATUS_CHANGED("Work Item status changed"),

    /**
     * A reviewer has been assigned to a PRD.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code reviewerId}, {@code reviewerName}
     */
    REVIEWER_ASSIGNED("Reviewer assigned to a PRD"),

    /**
     * A review verdict has been submitted on a PRD.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code reviewerName}, {@code verdict}
     */
    REVIEW_SUBMITTED("Review verdict submitted"),

    /**
     * A comment has been added to a PRD.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code commentAuthor}
     * <p>Optional metadata keys: {@code excerpt}
     */
    COMMENT_ADDED("Comment added to a PRD"),

    /**
     * A reply has been added to a comment on a PRD.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code commentAuthor}
     * <p>Optional metadata keys: {@code excerpt}
     */
    COMMENT_REPLY("Reply added to a comment"),

    /**
     * A comment or reply on a project doc (not a Work Item document).
     *
     * <p>Required metadata keys: {@code docId}, {@code docTitle}, {@code commentAuthor}
     * <p>Optional metadata keys: {@code excerpt}, {@code link}
     */
    DOC_COMMENT_ADDED("Comment added to a doc"),

    /**
     * A reply to a comment on a project doc.
     *
     * <p>Required metadata keys: {@code docId}, {@code docTitle}, {@code commentAuthor}
     * <p>Optional metadata keys: {@code excerpt}, {@code link}
     */
    DOC_COMMENT_REPLY("Reply added to a comment on a doc"),

    /**
     * Someone (or an agent) was @mentioned in a comment or reply. Fires only for mentions that are new in
     * that write. Rendered with a deep link to the thread; nothing is pinged in the chat tool itself.
     *
     * <p>Required metadata keys: {@code commentAuthor}, {@code mentionedNames}, {@code documentTitle}
     * <p>Optional metadata keys: {@code excerpt}, {@code link}
     */
    COMMENT_MENTIONED("Someone was mentioned in a comment"),

    /**
     * A new member has joined the project.
     *
     * <p>Required metadata keys: {@code memberName}
     */
    MEMBER_JOINED("New member joined the project"),

    /**
     * A project member's role has been changed.
     *
     * <p>Required metadata keys: {@code memberName}, {@code role}
     */
    MEMBER_ROLE_CHANGED("Member role changed"),

    /**
     * A produced-output Asset has been recorded on a Work Item (COND-18).
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code assetType}
     */
    ASSET_ADDED("Asset added to a Work Item"),

    /**
     * A workflow was auto-disabled after its runs failed consecutively too many times (see
     * {@code WorkflowFailureCircuitBreaker}) -- no channel renders this with a bespoke template yet
     * (falls back to the generic description below), so wiring one is a pure additive change later.
     *
     * <p>Required metadata keys: {@code workflowId}, {@code workflowName}, {@code consecutiveFailures},
     * {@code runId} (the run that tripped it)
     */
    WORKFLOW_AUTO_PAUSED("Workflow auto-paused after repeated failures"),

    /**
     * A workflow run reached a terminal FAILED status -- fired once per run, from every path that can
     * settle a run to FAILED (the normal all-jobs-terminal path, the 24h stuck-run sweep, the legacy
     * whole-run daemon callback, a zero-jobs-enqueued dispatch, ...). Never fired for CANCELLED.
     *
     * <p>Required metadata keys: {@code runId}, {@code workflowId}, {@code workflowName}, {@code runUrl}
     * <p>Optional metadata keys (present when a specific failing step could be resolved): {@code jobId},
     * {@code stepId}, {@code errorReason}, {@code summary}, {@code remediation} (the latter two from
     * {@code StepFailureExplanations.explain(errorReason)})
     */
    WORKFLOW_RUN_FAILED("Workflow run failed"),

    /**
     * A publish destination on a Post has come due and publishes by hand — nothing automated will move it,
     * and it stays waiting until a person posts it and records the link.
     *
     * <p>The one publishing event that is not already a Work Item status change. A Post going to Approved
     * or Scheduled moves the item's own status and so rides {@link #WORK_ITEM_STATUS_CHANGED} like anything
     * else; a manual destination coming due changes only the <em>target's</em> state, so without this event
     * nothing would ever say so and the post would sit unpublished until somebody happened to open it.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code platform}
     * <p>Optional metadata keys: {@code noun}, {@code accountLabel}, {@code fireTime}
     */
    POST_AWAITING_MANUAL("A post is due to be published by hand"),

    /**
     * An approval landed but the item could not take the edge it would normally take on its own — its
     * publish gate refused it (a fire time that has crept inside the floor, media a destination will not
     * accept, a missing option). The review stands; a person has to fix the item and move it.
     *
     * <p>Required metadata keys: {@code workItemId}, {@code workItemTitle}, {@code fromStatus},
     * {@code toStatus}, {@code reason}
     * <p>Optional metadata keys: {@code noun}
     */
    AUTO_TRANSITION_BLOCKED("An approved item could not advance automatically"),

    /**
     * Marketing data needs a person: two sources disagree, a channel has gone stale, a stop rule has tripped, or
     * a target is off track on enough data. Also sent once when such a condition stops holding. Produced by
     * {@code MarketingAlertEvaluator} and sent with {@code NotificationDeliveryService#deliverAlert}, not through
     * the signal bus.
     *
     * <p>Required metadata keys: {@code alertKey}, {@code alertKind} (MISMATCH, STALE, STOP_RULE, OFF_TRACK),
     * {@code alertStatus} (NEW, CHANGED, RESOLVED), {@code title}, {@code text}
     */
    MARKETING_ALERT("A marketing alert: a mismatch, a stale channel, a stop rule or an off-track target"),

    /**
     * A GitHub pull request was opened, labeled, synchronized (new commits pushed), or reopened.
     * Explicitly excludes a merge (handled separately by the issue-completion path in {@code
     * GitHubConnector.handleEvent}) and a closed-without-merge PR (an abandoned PR shouldn't trigger
     * a review workflow).
     *
     * <p>Required metadata keys: {@code repoName}, {@code repoFullName}, {@code prNumber}, {@code prTitle},
     * {@code author}, {@code headRef}, {@code baseRef}, {@code htmlUrl}, {@code action}
     * <p>Optional metadata keys: {@code installationId}, {@code label} (present only when {@code action == "labeled"})
     */
    GITHUB_PULL_REQUEST("GitHub pull request activity");

    private final String description;

    EventType(String description) {
        this.description = description;
    }

    public String getDescription() {
        return description;
    }
}
