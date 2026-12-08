package com.conductor.signal;

/**
 * String constants for {@link Signal#type()}. These are deliberately the same strings already
 * persisted in {@code workflow_runs.trigger_type}, so routing a signal through this bus requires
 * no data migration -- an existing trigger-type column value is a valid {@code Signal.type}
 * as-is.
 *
 * <p>{@code GITHUB_PULL_REQUEST_MERGED} is a flat, single-segment-suffix name -- NOT
 * {@code "github.pull_request.merged"} -- on purpose. A merged PR today deliberately does not
 * fire the same review-workflow path as an open/labeled/synchronized/reopened PR (see
 * {@code GitHubConnector.handleEvent}'s split between the two). If the merged type were a child
 * segment of {@code github.pull_request}, a subscriber that (incorrectly) prefix- or glob-matched
 * {@code "github.pull_request.*"} or {@code "github.pull_request**"} would silently start
 * receiving merge events too. Naming it as an unrelated flat string makes that class of mistake
 * structurally impossible: see {@link SignalGlobTest} for the pair this guards.
 */
public final class SignalTypes {

    /** A Work Item was created, in its Workflow's initial status. Not a status change: no transition fired. */
    public static final String CONDUCTOR_WORK_ITEM_CREATED = "conductor.work_item.created";
    public static final String CONDUCTOR_WORK_ITEM_STATUS_CHANGED = "conductor.work_item.status_changed";
    public static final String CONDUCTOR_WORK_ITEM_REVIEWER_ASSIGNED = "conductor.work_item.reviewer_assigned";
    public static final String CONDUCTOR_WORK_ITEM_REVIEW_SUBMITTED = "conductor.work_item.review_submitted";
    public static final String CONDUCTOR_WORK_ITEM_COMMENT_ADDED = "conductor.work_item.comment_added";
    public static final String CONDUCTOR_WORK_ITEM_COMMENT_REPLIED = "conductor.work_item.comment_replied";
    /** A comment or reply on a project doc (Work Item documents use the {@code work_item} pair above). */
    public static final String CONDUCTOR_PROJECT_DOC_COMMENT_ADDED = "conductor.project_doc.comment_added";
    public static final String CONDUCTOR_PROJECT_DOC_COMMENT_REPLIED = "conductor.project_doc.comment_replied";
    /**
     * A comment or reply named someone with a mention token (see {@code MentionParser}); published only for
     * mentions that are new in that write. Payload: {@code projectId, commentId, replyId?, workItemId?,
     * documentId?, projectDocId?, documentTitle, authorId?, authorName, authorKind, excerpt, link,
     * mentionedNames, userIds[], agentIds[]}.
     */
    public static final String CONDUCTOR_COMMENT_MENTIONED = "conductor.comment.mentioned";
    public static final String CONDUCTOR_WORK_ITEM_ASSET_ADDED = "conductor.work_item.asset_added";
    /** An approved Work Item could not advance automatically — its publish gate refused the next edge. */
    public static final String CONDUCTOR_WORK_ITEM_AUTO_TRANSITION_BLOCKED =
            "conductor.work_item.auto_transition_blocked";
    public static final String CONDUCTOR_WORK_ITEM_AWAITING_MANUAL_PUBLISH =
            "conductor.work_item.awaiting_manual_publish";

    /** A marketing alert (mismatch, stale channel, stop rule, off-track target); see {@code MarketingAlertEvaluator}. */
    public static final String CONDUCTOR_MARKETING_ALERT = "conductor.marketing.alert";

    public static final String CONDUCTOR_WORKFLOW_AUTO_PAUSED = "conductor.workflow.auto_paused";
    public static final String CONDUCTOR_WORKFLOW_RUN_FAILED = "conductor.workflow.run_failed";

    public static final String CONDUCTOR_PROJECT_MEMBER_JOINED = "conductor.project.member_joined";
    public static final String CONDUCTOR_PROJECT_MEMBER_ROLE_CHANGED = "conductor.project.member_role_changed";

    public static final String GITHUB_PULL_REQUEST = "github.pull_request";
    public static final String GITHUB_PULL_REQUEST_MERGED = "github.pull_request_merged";

    private SignalTypes() {
    }
}
