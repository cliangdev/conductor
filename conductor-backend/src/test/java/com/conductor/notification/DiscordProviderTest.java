package com.conductor.notification;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.RestTemplate;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatNoException;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DiscordProviderTest {

    @Mock
    private RestTemplate restTemplate;

    @Mock
    private RestTemplate rollupTemplate;

    private DiscordProvider discordProvider;

    private static final String FRONTEND_URL = "http://localhost:3000";
    private static final String WEBHOOK_URL = "https://discord.com/api/webhooks/123/token";
    private static final String PROJECT_ID = "proj-1";
    private static final String ISSUE_ID = "issue-1";
    private static final String ISSUE_TITLE = "My Feature PRD";

    @BeforeEach
    void setUp() {
        discordProvider = new DiscordProvider(restTemplate, rollupTemplate, FRONTEND_URL);
    }

    /**
     * Build the enriched metadata WorkItemService now sends on a status change. Pass an explicit status label and
     * category to mimic a resolved {@code Statechart} status; assignee/prUrl are optional.
     */
    private Map<String, String> statusChangedMeta(String noun, String toStatus, String toStatusLabel,
                                                  String toCategory) {
        Map<String, String> meta = new HashMap<>();
        meta.put("workItemId", ISSUE_ID);
        meta.put("workItemTitle", ISSUE_TITLE);
        meta.put("projectId", PROJECT_ID);
        meta.put("workflow", "ENGINEERING");
        if (noun != null) meta.put("noun", noun);
        meta.put("fromStatus", "DRAFT");
        meta.put("toStatus", toStatus);
        if (toStatusLabel != null) meta.put("toStatusLabel", toStatusLabel);
        if (toCategory != null) meta.put("toCategory", toCategory);
        return meta;
    }

    // --- WORK_ITEM_STATUS_CHANGED: the single, Workflow-agnostic status event ---

    @Test
    void workItemCreatedFormatsTitleStatusAndCreator() {
        Map<String, String> meta = statusChangedMeta("Issue", "DRAFT", "Draft", "draft");
        meta.put("createdBy", "Alice");
        String result = discordProvider.format(NotificationMessage.of(EventType.WORK_ITEM_CREATED, PROJECT_ID, meta));

        assertThat(result).contains("\"title\":\"Issue created\"");
        assertThat(result).contains(ISSUE_TITLE).contains("Draft").contains("by Alice");
    }

    @Test
    void workItemCreatedDefaultsNounAndHumanizesStatusWithoutCreator() {
        String result = discordProvider.format(NotificationMessage.of(EventType.WORK_ITEM_CREATED, PROJECT_ID,
                statusChangedMeta(null, "DRAFT", null, null)));

        assertThat(result).contains("Work Item created").contains("Draft").doesNotContain("by ");
    }

    @Test
    void statusChangedTitleUsesNounAndToStatusLabel() {
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "IN_REVIEW", "In Review", "in_progress"));

        String result = discordProvider.format(event);

        assertThat(result).contains("embeds");
        assertThat(result).contains("Issue moved to In Review");
        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).contains(PROJECT_ID);
        assertThat(result).contains(ISSUE_ID);
        assertThat(result).contains("timestamp");
    }

    @Test
    void statusChangedHumanizesToStatusWhenNoLabel() {
        // No toStatusLabel in metadata → the provider humanizes the UPPER_SNAKE status id.
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "CODE_REVIEW", null, "in_progress"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Issue moved to Code review");
    }

    @Test
    void statusChangedDefaultsNounToWorkItem() {
        // No noun in metadata → defaults to the generic "Work Item".
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta(null, "DONE", "Done", "terminal"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Work Item moved to Done");
    }

    @Test
    void statusChangedWithAssigneeIncludesAssigneeInDescription() {
        Map<String, String> meta = statusChangedMeta("Issue", "IN_PROGRESS", "In Progress", "in_progress");
        meta.put("assigneeName", "Alice");
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID, meta);

        String result = discordProvider.format(event);

        assertThat(result).contains("Issue moved to In Progress");
        assertThat(result).contains("Assigned to Alice");
        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).contains("Assigned to Alice — " + ISSUE_TITLE);
    }

    @Test
    void statusChangedWithoutAssigneeUsesIssueTitle() {
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "IN_PROGRESS", "In Progress", "in_progress"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Issue moved to In Progress");
        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).doesNotContain("Assigned to");
    }

    @Test
    void statusChangedWithPrUrlContainsFieldsWithPrLink() {
        String prUrl = "https://github.com/org/repo/pull/42";
        Map<String, String> meta = statusChangedMeta("Issue", "DONE", "Done", "terminal");
        meta.put("prUrl", prUrl);
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID, meta);

        String result = discordProvider.format(event);

        assertThat(result).contains("\"fields\"");
        assertThat(result).contains("Pull Request");
        assertThat(result).contains(prUrl);
    }

    @Test
    void statusChangedWithoutPrUrlDoesNotContainFields() {
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "CODE_REVIEW", "Code Review", "in_progress"));

        String result = discordProvider.format(event);

        assertThat(result).doesNotContain("\"fields\"");
    }

    // --- WORK_ITEM_STATUS_CHANGED color is derived from the target status category (Workflow-agnostic) ---

    @Test
    void colorForTerminalCategoryIsGreen() {
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "DONE", "Done", "terminal"));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":" + 0x57F287); // green 5763719
    }

    @Test
    void colorForInProgressCategoryIsBlue() {
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "CODE_REVIEW", "Code Review", "in_progress"));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":" + 0x5865F2); // blue 5793266
    }

    @Test
    void colorForOpenCategoryIsGrey() {
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "DRAFT", "Draft", "open"));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":" + 0x99AAB5); // grey
    }

    @Test
    void colorForMissingCategoryIsDefaultBlue() {
        // No toCategory → the provider falls back to its default blue.
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "BACKLOG", "Backlog", null));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":" + 0x58B9FF); // default blue 5814783
    }

    // --- Non-status events (unchanged by the COND-18 collapse) ---

    @Test
    void formatReviewerAssignedContainsReviewerName() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEWER_ASSIGNED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "reviewerName", "Alice"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Reviewer Assigned");
        assertThat(result).contains("Alice");
        assertThat(result).contains(ISSUE_TITLE);
    }

    @Test
    void formatReviewSubmittedApprovedUsesGreenColorAndTitle() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "verdict", "APPROVED",
                        "reviewerName", "Alice"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Review Approved");
        assertThat(result).contains(String.valueOf(0x57F287));
        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).contains("Alice");
    }

    @Test
    void formatReviewSubmittedChangesRequestedUsesRedColorAndTitle() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "verdict", "CHANGES_REQUESTED",
                        "reviewerName", "Bob"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Changes Requested");
        assertThat(result).contains(String.valueOf(0xED4245));
        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).contains("Bob");
    }

    @Test
    void formatReviewSubmittedCommentedUsesYellowColorAndTitle() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "verdict", "COMMENTED",
                        "reviewerName", "Carol"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Comment Review");
        assertThat(result).contains(String.valueOf(0xFEE75C));
        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).contains("Carol");
    }

    @Test
    void formatReviewSubmittedUnknownVerdictUsesDefaultBlueAndTitle() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE));

        String result = discordProvider.format(event);

        assertThat(result).contains("Review Submitted");
        assertThat(result).contains("5814783");
        assertThat(result).contains(ISSUE_TITLE);
    }

    @Test
    void formatReviewSubmittedReviewerNameAppearsInDescription() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "verdict", "APPROVED",
                        "reviewerName", "Dave"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Dave on: " + ISSUE_TITLE);
    }

    @Test
    void formatReviewSubmittedNoReviewerNameFallsBackToIssueTitle() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "verdict", "APPROVED"));

        String result = discordProvider.format(event);

        assertThat(result).contains(ISSUE_TITLE);
        assertThat(result).doesNotContain(" on: " + ISSUE_TITLE);
    }

    @Test
    void formatCommentAddedContainsAuthor() {
        NotificationMessage event = NotificationMessage.of(
                EventType.COMMENT_ADDED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "commentAuthor", "Bob"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Comment Added");
        assertThat(result).contains("Bob");
    }

    @Test
    void formatCommentReplyContainsAuthor() {
        NotificationMessage event = NotificationMessage.of(
                EventType.COMMENT_REPLY, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "commentAuthor", "Carol"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Comment Reply");
        assertThat(result).contains("Carol");
    }

    @Test
    void formatMemberJoinedContainsMemberName() {
        NotificationMessage event = NotificationMessage.of(
                EventType.MEMBER_JOINED, PROJECT_ID,
                Map.of("memberName", "Dave"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Member Joined");
        assertThat(result).contains("Dave");
    }

    @Test
    void formatMemberRoleChangedContainsRoleAndName() {
        NotificationMessage event = NotificationMessage.of(
                EventType.MEMBER_ROLE_CHANGED, PROJECT_ID,
                Map.of("memberName", "Eve", "role", "ADMIN"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Member Role Changed");
        assertThat(result).contains("Eve");
        assertThat(result).contains("ADMIN");
    }

    // --- WORKFLOW_RUN_FAILED ---

    @Test
    void formatWorkflowRunFailedContainsWorkflowNameStepAndErrorReason() {
        NotificationMessage event = NotificationMessage.of(
                EventType.WORKFLOW_RUN_FAILED, PROJECT_ID,
                Map.of("runId", "run-1", "workflowId", "wf-1", "workflowName", "Nightly Sync",
                        "stepId", "push_image", "errorReason", "CLAUDE_TIMEOUT",
                        "summary", "The step exceeded its timeout_minutes.",
                        "remediation", "Increase timeout_minutes.",
                        "runUrl", "http://localhost:3000/app/projects/proj-1/workflows/wf-1/runs/run-1"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Nightly Sync run failed");
        assertThat(result).contains("push_image");
        assertThat(result).contains("CLAUDE_TIMEOUT");
        assertThat(result).contains("The step exceeded its timeout_minutes.");
        assertThat(result).contains("Increase timeout_minutes.");
        assertThat(result).contains("http://localhost:3000/app/projects/proj-1/workflows/wf-1/runs/run-1");
    }

    @Test
    void formatWorkflowRunFailedUsesRedColor() {
        NotificationMessage event = NotificationMessage.of(
                EventType.WORKFLOW_RUN_FAILED, PROJECT_ID,
                Map.of("runId", "run-1", "workflowId", "wf-1", "workflowName", "Nightly Sync"));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":" + 0xED4245);
    }

    @Test
    void formatWorkflowRunFailedWithoutAResolvableStepUsesGenericFallbackMessage() {
        // The 24h stuck-run sweep and the zero-jobs-enqueued path have no single failing step to
        // point at -- the embed must still render sensibly rather than an empty description.
        NotificationMessage event = NotificationMessage.of(
                EventType.WORKFLOW_RUN_FAILED, PROJECT_ID,
                Map.of("runId", "run-1", "workflowId", "wf-1", "workflowName", "Nightly Sync"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Nightly Sync run failed");
        assertThat(result).contains("The run did not complete successfully.");
    }

    @Test
    void formatWorkflowRunFailedLinksToTheRunUrlFromMetadata_notTheIssuesLink() {
        NotificationMessage event = NotificationMessage.of(
                EventType.WORKFLOW_RUN_FAILED, PROJECT_ID,
                Map.of("runId", "run-1", "workflowId", "wf-1", "workflowName", "Nightly Sync",
                        "runUrl", "http://localhost:3000/app/projects/proj-1/workflows/wf-1/runs/run-1"));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"url\":\"http://localhost:3000/app/projects/proj-1/workflows/wf-1/runs/run-1\"");
        assertThat(result).doesNotContain("/issues/");
    }

    // --- Embed envelope / escaping / transport ---

    @Test
    void formatContainsValidEmbedStructure() {
        NotificationMessage event = NotificationMessage.of(
                EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID,
                statusChangedMeta("Issue", "IN_REVIEW", "In Review", "in_progress"));

        String result = discordProvider.format(event);

        assertThat(result).startsWith("{\"embeds\":[{");
        assertThat(result).contains("\"title\":");
        assertThat(result).contains("\"description\":");
        assertThat(result).contains("\"url\":");
        assertThat(result).contains("\"color\":");
        assertThat(result).contains("\"timestamp\":");
    }

    @Test
    void formatEscapesSpecialCharacters() {
        Map<String, String> meta = statusChangedMeta("Issue", "IN_REVIEW", "In Review", "in_progress");
        meta.put("workItemTitle", "Title with \"quotes\" and\nnewline");
        NotificationMessage event = NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, PROJECT_ID, meta);

        String result = discordProvider.format(event);

        assertThat(result).contains("\\\"quotes\\\"");
        assertThat(result).contains("\\n");
    }

    @Test
    void sendAcceptsCanaryAndPtbWebhooksAndRefusesLookalikes() {
        String canary = "https://canary.discord.com/api/webhooks/1/t";
        when(restTemplate.postForEntity(eq(canary), any(HttpEntity.class), eq(String.class)))
                .thenReturn(ResponseEntity.noContent().build());
        discordProvider.send(canary, "{}");
        verify(restTemplate).postForEntity(eq(canary), any(HttpEntity.class), eq(String.class));

        discordProvider.send("https://canary.discord.com.evil.com/api/webhooks/1/t", "{}");
        discordProvider.send("https://evil-discord.com/api/webhooks/1/t", "{}");
        verify(restTemplate, org.mockito.Mockito.times(1)).postForEntity(anyString(), any(HttpEntity.class), eq(String.class));
    }

    @Test
    void sendRefusesAStoredWebhookThatIsNotADiscordUrl() {
        String metadata = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
        discordProvider.send(metadata, "{}");
        discordProvider.send("https://10.0.0.5/api/webhooks/1/t", "{}");
        assertThat(discordProvider.postReturningId(metadata, "{}").outcome())
                .isEqualTo(DiscordProvider.PostOutcome.DEFINITE_FAILURE);
        assertThat(discordProvider.editMessage(metadata, "1", "{}")).isEqualTo(DiscordProvider.EditOutcome.FAILED);
        verifyNoInteractions(restTemplate, rollupTemplate);
    }

    @Test
    void sendCallsRestTemplateWithCorrectPayload() {
        when(restTemplate.postForEntity(eq(WEBHOOK_URL), any(HttpEntity.class), eq(String.class)))
                .thenReturn(ResponseEntity.noContent().build());

        String payload = "{\"embeds\":[{\"title\":\"Test\"}]}";
        discordProvider.send(WEBHOOK_URL, payload);

        ArgumentCaptor<HttpEntity> entityCaptor = ArgumentCaptor.forClass(HttpEntity.class);
        verify(restTemplate).postForEntity(eq(WEBHOOK_URL), entityCaptor.capture(), eq(String.class));

        String body = entityCaptor.getValue().getBody().toString();
        assertThat(body).isEqualTo(payload);
        assertThat(entityCaptor.getValue().getHeaders().getContentType().toString())
                .contains("application/json");
    }

    @Test
    void formatCommentAddedWithExcerptIncludesExcerptInDescription() {
        NotificationMessage event = NotificationMessage.of(
                EventType.COMMENT_ADDED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE,
                        "commentAuthor", "Bob", "excerpt", "This is a selected excerpt"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Comment Added");
        assertThat(result).contains("Bob");
        assertThat(result).contains("> This is a selected excerpt");
    }

    @Test
    void formatCommentAddedWithoutExcerptRendersWithoutError() {
        NotificationMessage event = NotificationMessage.of(
                EventType.COMMENT_ADDED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "commentAuthor", "Bob"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Comment Added");
        assertThat(result).contains("Bob commented on: " + ISSUE_TITLE);
        assertThat(result).doesNotContain("> ");
    }

    @Test
    void formatCommentReplyWithExcerptIncludesExcerptInDescription() {
        NotificationMessage event = NotificationMessage.of(
                EventType.COMMENT_REPLY, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE,
                        "commentAuthor", "Carol", "excerpt", "Quoted reply text"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Comment Reply");
        assertThat(result).contains("Carol");
        assertThat(result).contains("> Quoted reply text");
    }

    @Test
    void sendDoesNotThrowOnRestClientException() {
        when(restTemplate.postForEntity(eq(WEBHOOK_URL), any(HttpEntity.class), eq(String.class)))
                .thenThrow(new HttpClientErrorException(HttpStatus.BAD_REQUEST, "Bad Request"));

        assertThatNoException().isThrownBy(() -> discordProvider.send(WEBHOOK_URL, "{\"embeds\":[]}"));
    }

    @Test
    void sendLogsWarnOnNon2xxResponse() {
        when(restTemplate.postForEntity(eq(WEBHOOK_URL), any(HttpEntity.class), eq(String.class)))
                .thenReturn(ResponseEntity.badRequest().body("error"));

        assertThatNoException().isThrownBy(() -> discordProvider.send(WEBHOOK_URL, "{\"embeds\":[]}"));
    }

    @Test
    void colorForReviewSubmittedWithUnknownVerdictIsDefaultBlue() {
        NotificationMessage event = NotificationMessage.of(
                EventType.REVIEW_SUBMITTED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":5814783"); // 0x58B9FF default blue
    }

    @Test
    void colorForCommentAddedIsDefaultBlue() {
        NotificationMessage event = NotificationMessage.of(
                EventType.COMMENT_ADDED, PROJECT_ID,
                Map.of("workItemId", ISSUE_ID, "workItemTitle", ISSUE_TITLE, "commentAuthor", "Bob"));

        String result = discordProvider.format(event);

        assertThat(result).contains("\"color\":5814783"); // 0x58B9FF default blue
    }

    // ── The card has to be clickable ───────────────────────────────────────────────────────────

    @Test
    void aCardLinksToTheWorkflowScopedDetailRoute() {
        // The detail route is /{area}/{nouns}/{displayId}. The old /issues/{uuid} shape only ever resolved
        // for engineering, so a card about a Post pointed at a page that does not exist.
        String json = discordProvider.format(NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, "proj-1",
                Map.of("workItemId", "wi-1", "workItemTitle", "Launch teaser", "toStatus", "PUBLISHED",
                        "noun", "Post", "area", "MARKETING", "displayId", "CLT-1")));

        assertThat(json).contains("/app/projects/proj-1/marketing/posts/CLT-1");
        assertThat(json).doesNotContain("/issues/wi-1");
    }

    @Test
    void aCardFallsBackToTheLegacyLinkWhenTheEventCarriesNoRouting() {
        // An emitter that has not been enriched still produces a link rather than a broken half of one.
        String json = discordProvider.format(NotificationMessage.of(EventType.WORK_ITEM_STATUS_CHANGED, "proj-1",
                Map.of("workItemId", "wi-1", "workItemTitle", "An issue", "toStatus", "DONE")));

        assertThat(json).contains("/app/projects/proj-1/issues/wi-1");
    }

    @Test
    void aManualPublishAlertSaysWhatToDoAndWhere() {
        String json = discordProvider.format(NotificationMessage.of(EventType.POST_AWAITING_MANUAL, "proj-1",
                Map.of("workItemId", "wi-1", "workItemTitle", "Launch teaser", "platform", "tiktok",
                        "accountLabel", "TikTok (manual)", "noun", "Post",
                        "area", "MARKETING", "displayId", "CLT-1")));

        assertThat(json).contains("due to be published by hand");
        assertThat(json).contains("Launch teaser");
        assertThat(json).contains("tiktok");
        assertThat(json).contains("/app/projects/proj-1/marketing/posts/CLT-1");
    }


    // --- Rolling message ---

    private static RollupLine rl(String id, long seq, String status, String label, String category, String note) {
        return new RollupLine(id, "RE-" + id, "Title " + id, "Post", status, label, category,
                "http://x/" + id, note, seq);
    }

    @Test
    void rollupPayloadGroupsByStatusInCategoryThenFirstSeenOrder() {
        String payload = discordProvider.buildRollupPayload(java.util.List.of(
                rl("1", 0, "PUBLISHED", "Published", "terminal", null),
                rl("2", 1, "IN_REVIEW", "In Review", "in_progress", "approved by Bryan"),
                rl("3", 2, "DRAFT", "Draft", "open", null),
                rl("4", 3, "IN_REVIEW", "In Review", "in_progress", null)));

        assertThat(payload).contains("4 Posts updated");
        int draft = payload.indexOf("**Draft**");
        int review = payload.indexOf("**In Review**");
        int published = payload.indexOf("**Published**");
        assertThat(draft).isLessThan(review);
        assertThat(review).isLessThan(published);
        assertThat(payload).contains("[RE-2](http://x/2) Title 2 \u00b7 approved by Bryan");
        assertThat(payload.indexOf("RE-2")).isLessThan(payload.indexOf("RE-4"));
    }

    @Test
    void rollupTitleSaysWorkItemsWhenNounsAreMixed() {
        RollupLine issue = new RollupLine("a", "E-1", "T", "Issue", "S", "S", "open", "l", null, 0);
        String payload = discordProvider.buildRollupPayload(java.util.List.of(
                issue, rl("2", 1, "S", "S", "open", null)));

        assertThat(payload).contains("2 Work Items updated");
    }

    @Test
    void postReturningIdAddsWaitToAnExistingQueryAndReadsTheId() {
        org.mockito.ArgumentCaptor<java.net.URI> uri = org.mockito.ArgumentCaptor.forClass(java.net.URI.class);
        when(rollupTemplate.postForEntity(uri.capture(), any(HttpEntity.class), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("id", "987")));

        DiscordProvider.PostResult result = discordProvider.postReturningId(WEBHOOK_URL + "?thread_id=5", "{}");

        assertThat(result.messageId()).isEqualTo("987");
        assertThat(uri.getValue().toString()).isEqualTo(WEBHOOK_URL + "?thread_id=5&wait=true");
    }

    @Test
    void postReturningIdHasNoIdOnFailureAndNeverThrows() {
        when(rollupTemplate.postForEntity(any(java.net.URI.class), any(HttpEntity.class), eq(Map.class)))
                .thenThrow(new HttpClientErrorException(HttpStatus.BAD_REQUEST));

        DiscordProvider.PostResult result = discordProvider.postReturningId(WEBHOOK_URL, "{}");

        assertThat(result.messageId()).isNull();
        assertThat(result.outcome()).isEqualTo(DiscordProvider.PostOutcome.DEFINITE_FAILURE);
    }

    @Test
    void postReturningIdFlagsARateLimit() {
        when(rollupTemplate.postForEntity(any(java.net.URI.class), any(HttpEntity.class), eq(Map.class)))
                .thenThrow(HttpClientErrorException.create(HttpStatus.TOO_MANY_REQUESTS, "Too Many", HttpHeaders.EMPTY,
                        "{\"retry_after\": 1.5}".getBytes(), null));

        DiscordProvider.PostResult result = discordProvider.postReturningId(WEBHOOK_URL, "{}");

        assertThat(result.messageId()).isNull();
        assertThat(result.outcome()).isEqualTo(DiscordProvider.PostOutcome.RATE_LIMITED);
    }

    @SuppressWarnings("unchecked")
    private HttpEntity<String> capturedRequest(org.mockito.ArgumentCaptor<HttpEntity> captor) {
        return (HttpEntity<String>) captor.getValue();
    }

    @Test
    void rollupPostAndEditBothCarryAllowedMentionsNone() {
        org.mockito.ArgumentCaptor<HttpEntity> post = org.mockito.ArgumentCaptor.forClass(HttpEntity.class);
        when(rollupTemplate.postForEntity(any(java.net.URI.class), post.capture(), eq(Map.class)))
                .thenReturn(ResponseEntity.ok(Map.of("id", "1")));
        org.mockito.ArgumentCaptor<HttpEntity> patch = org.mockito.ArgumentCaptor.forClass(HttpEntity.class);
        when(rollupTemplate.exchange(any(java.net.URI.class), eq(HttpMethod.PATCH), patch.capture(), eq(String.class)))
                .thenReturn(ResponseEntity.ok("{}"));

        discordProvider.postReturningId(WEBHOOK_URL, "{\"embeds\":[{\"title\":\"@everyone\"}]}");
        discordProvider.editMessage(WEBHOOK_URL, "1", "{\"embeds\":[{\"title\":\"@everyone\"}]}");

        assertThat(capturedRequest(post).getBody())
                .isEqualTo("{\"embeds\":[{\"title\":\"@everyone\"}],\"allowed_mentions\":{\"parse\":[]}}");
        assertThat(capturedRequest(patch).getBody())
                .isEqualTo("{\"embeds\":[{\"title\":\"@everyone\"}],\"allowed_mentions\":{\"parse\":[]}}");
    }

    @Test
    void editMessagePatchesTheMessageUnderTheWebhookKeepingItsQueryButNotWait() {
        org.mockito.ArgumentCaptor<java.net.URI> uri = org.mockito.ArgumentCaptor.forClass(java.net.URI.class);
        when(rollupTemplate.exchange(uri.capture(), eq(HttpMethod.PATCH), any(HttpEntity.class),
                eq(String.class))).thenReturn(ResponseEntity.ok("{}"));

        assertThat(discordProvider.editMessage(WEBHOOK_URL + "?thread_id=5&wait=true", "987", "{}"))
                .isEqualTo(DiscordProvider.EditOutcome.OK);
        assertThat(uri.getValue().toString()).isEqualTo(WEBHOOK_URL + "/messages/987?thread_id=5");
    }

    @Test
    void editMessageDistinguishesGoneFromRateLimitedFromFailed() {
        when(rollupTemplate.exchange(any(java.net.URI.class), eq(HttpMethod.PATCH), any(HttpEntity.class),
                eq(String.class)))
                .thenThrow(new HttpClientErrorException(HttpStatus.NOT_FOUND))
                .thenThrow(HttpClientErrorException.create(HttpStatus.TOO_MANY_REQUESTS, "Too Many", HttpHeaders.EMPTY,
                        "{\"retry_after\": 2}".getBytes(), null))
                .thenThrow(new HttpServerErrorException(HttpStatus.BAD_GATEWAY))
                .thenThrow(new org.springframework.web.client.ResourceAccessException("timed out"));

        assertThat(discordProvider.editMessage(WEBHOOK_URL, "9", "{}")).isEqualTo(DiscordProvider.EditOutcome.NOT_FOUND);
        assertThat(discordProvider.editMessage(WEBHOOK_URL, "9", "{}")).isEqualTo(DiscordProvider.EditOutcome.RATE_LIMITED);
        assertThat(discordProvider.editMessage(WEBHOOK_URL, "9", "{}")).isEqualTo(DiscordProvider.EditOutcome.FAILED);
        assertThat(discordProvider.editMessage(WEBHOOK_URL, "9", "{}")).isEqualTo(DiscordProvider.EditOutcome.FAILED);
    }

    @Test
    void linkTextEscapesBracketsAndBackslashes() {
        RollupLine l = new RollupLine("a", null, "Fix [WIP] a\\b", "Post", "S", "S", "open", "http://x/a", null, 0);

        assertThat(DiscordProvider.lineText(l, false)).isEqualTo("[Fix \\[WIP\\] a\\\\b](http://x/a)");
    }

    @Test
    void aSingleItemRendersItsStatusAndItsVerdictTogether() {
        RollupLine l = new RollupLine("1", "RE-1", "Title 1", "Post", "SCHEDULED", "Scheduled", "in_progress",
                "http://x/1", "approved by Bryan", 0, true);

        String payload = discordProvider.buildSinglePayload(l);

        assertThat(payload).contains("Post moved to Scheduled").contains("approved by Bryan").contains("Title 1");
    }

    private static RollupLine lineWithExtras(String note) {
        return new RollupLine("w1", "RE-1", "Launch post", "Post", "SCHEDULED", "Scheduled", "in_progress",
                "https://app/x", note, 0, true, "https://github.com/o/r/pull/7", "Bryan");
    }

    @Test
    void aRollupLineCarriesThePrLinkAndAssigneeAsPlainText() {
        String text = DiscordProvider.lineText(lineWithExtras("approved by Ann"), false);

        assertThat(text).contains("[RE-1](https://app/x) Launch post")
                .contains("approved by Ann")
                .contains("assigned to Bryan")
                .contains("[PR](https://github.com/o/r/pull/7)")
                .doesNotContain("@");
    }

    @Test
    void aSingleItemGroupedMessageCarriesTheAssigneeAndPrFieldLikeThePlainStatusMessage() {
        String payload = discordProvider.buildSinglePayload(lineWithExtras("approved by Ann"));

        assertThat(payload).contains("Post moved to Scheduled")
                .contains("Assigned to Bryan")
                .contains("approved by Ann")
                .contains("\"name\":\"Pull Request\"")
                .contains("[View PR](https://github.com/o/r/pull/7)");
    }

    @Test
    void aLineWithoutPrOrAssigneeRendersAsBefore() {
        RollupLine plain = new RollupLine("w1", "RE-1", "Launch post", "Post", "S", "Scheduled", "in_progress",
                "https://app/x", null, 0);

        assertThat(DiscordProvider.lineText(plain, false)).isEqualTo("[RE-1](https://app/x) Launch post");
        assertThat(discordProvider.buildSinglePayload(plain)).doesNotContain("fields").doesNotContain("Assigned to");
    }

    @Test
    void rowsStoredBeforePrAndAssigneeExistedStillDeserialize() throws Exception {
        String legacy = "{\"workItemId\":\"w1\",\"displayId\":\"RE-1\",\"title\":\"T\",\"noun\":\"Post\","
                + "\"status\":\"S\",\"statusLabel\":\"S\",\"category\":\"open\",\"link\":\"l\","
                + "\"verdictNote\":null,\"seq\":0,\"moved\":true}";

        RollupLine l = new com.fasterxml.jackson.databind.ObjectMapper().readValue(legacy, RollupLine.class);

        assertThat(l.prUrl()).isNull();
        assertThat(l.assigneeName()).isNull();
        assertThat(l.moved()).isTrue();
    }

    @Test
    void postReturningIdClassifiesAmbiguousAndDefiniteOutcomes() {
        // 5xx and a read timeout may have created the message; a refused connection and a 4xx cannot have
        when(rollupTemplate.postForEntity(any(java.net.URI.class), any(HttpEntity.class), eq(Map.class)))
                .thenThrow(HttpServerErrorException.create(HttpStatus.BAD_GATEWAY, "bad", HttpHeaders.EMPTY, new byte[0], null))
                .thenThrow(new org.springframework.web.client.ResourceAccessException("read",
                        new java.net.http.HttpTimeoutException("request timed out")))
                .thenThrow(new org.springframework.web.client.ResourceAccessException("connect",
                        new java.net.ConnectException("refused")))
                .thenThrow(new org.springframework.web.client.ResourceAccessException("connect",
                        new java.net.http.HttpConnectTimeoutException("connect timed out")))
                .thenReturn(ResponseEntity.ok(Map.of("nope", "x")));

        assertThat(discordProvider.postReturningId(WEBHOOK_URL, "{}").outcome()).isEqualTo(DiscordProvider.PostOutcome.AMBIGUOUS);
        assertThat(discordProvider.postReturningId(WEBHOOK_URL, "{}").outcome()).isEqualTo(DiscordProvider.PostOutcome.AMBIGUOUS);
        assertThat(discordProvider.postReturningId(WEBHOOK_URL, "{}").outcome()).isEqualTo(DiscordProvider.PostOutcome.DEFINITE_FAILURE);
        assertThat(discordProvider.postReturningId(WEBHOOK_URL, "{}").outcome()).isEqualTo(DiscordProvider.PostOutcome.DEFINITE_FAILURE);
        assertThat(discordProvider.postReturningId(WEBHOOK_URL, "{}").outcome()).isEqualTo(DiscordProvider.PostOutcome.AMBIGUOUS); // 2xx, no id
    }

    @Test
    void webhookTokensAreMaskedInLoggedErrorMessages() {
        String msg = "I/O error on PATCH request for \"https://discord.com/api/webhooks/123456/s3cr3t-T0ken/messages/789\": timed out";

        assertThat(DiscordProvider.redact(msg))
                .contains("/webhooks/123456/***/messages/789")
                .doesNotContain("s3cr3t-T0ken");
        assertThat(DiscordProvider.redact("https://discord.com/api/webhooks/1/tok?wait=true"))
                .isEqualTo("https://discord.com/api/webhooks/1/***?wait=true");
        assertThat(DiscordProvider.redact(null)).isNull();
    }

    // --- MARKETING_ALERT: a condition worth a person's attention, with a link back to the overview ---

    private Map<String, String> alertMeta(String kind, String status) {
        Map<String, String> meta = new HashMap<>();
        meta.put("alertKey", "mismatch:ADS:installs:BACKEND");
        meta.put("alertKind", kind);
        meta.put("alertStatus", status);
        meta.put("title", "Apple Ads: Installs does not match the product backend");
        meta.put("text", "Conductor shows 123 and the backend shows 100 for 2026-09-29 to 2026-10-26.");
        return meta;
    }

    @Test
    void marketingAlertCardCarriesTheTitleTheTextAndALinkToTheMarketingOverview() {
        NotificationMessage event = NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID,
                alertMeta("MISMATCH", "NEW"));

        String result = discordProvider.format(event);

        assertThat(result).contains("Apple Ads: Installs does not match the product backend");
        assertThat(result).contains("Conductor shows 123 and the backend shows 100");
        assertThat(result).contains("\"url\":\"" + FRONTEND_URL + "/app/projects/" + PROJECT_ID
                + "/marketing/overview\"");
    }

    @Test
    void aNewMismatchStopRuleOrOffTrackAlertIsRed() {
        for (String kind : new String[] {"MISMATCH", "STOP_RULE", "OFF_TRACK"}) {
            String result = discordProvider.format(NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID,
                    alertMeta(kind, "NEW")));

            assertThat(result).as(kind).contains("\"color\":15548997");
        }
    }

    @Test
    void aStaleChannelAlertIsYellowAndAResolvedAlertIsGreen() {
        String stale = discordProvider.format(NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID,
                alertMeta("STALE", "NEW")));
        String resolved = discordProvider.format(NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID,
                alertMeta("MISMATCH", "RESOLVED")));

        assertThat(stale).contains("\"color\":16705372");
        assertThat(resolved).contains("\"color\":5763719");
    }

    @Test
    void anAlertWithNoTitleOrTextStillFormatsFromTheEventDescription() {
        String result = discordProvider.format(NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID,
                Map.of("alertKind", "STALE")));

        assertThat(result).contains(EventType.MARKETING_ALERT.getDescription());
        assertThat(result).contains("/marketing/overview");
    }

    @Test
    void theSettingsPagesTestNotificationForTheMarketingChannelReadsAsATest() {
        // NotificationGroupService#testGroup sends a synthetic event carrying only "test" and "description".
        String result = discordProvider.format(NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID,
                Map.of("test", "true", "description", "Test notification from Conductor")));

        assertThat(result).contains("Test notification from Conductor");
    }

    @Test
    void anAlertTextWithQuotesAndNewlinesStaysEscapedJson() {
        Map<String, String> meta = alertMeta("MISMATCH", "NEW");
        meta.put("text", "He said \"no\"\nsecond line");

        String result = discordProvider.format(NotificationMessage.of(EventType.MARKETING_ALERT, PROJECT_ID, meta));

        assertThat(result).contains("He said \\\"no\\\"\\nsecond line");
    }

    @Test
    void aLineShowsItsCommentCountAndTheLatestComment() {
        RollupLine l = new RollupLine("w1", "MAIN-12", "Paid-launch scope", "PRD", "IN_REVIEW", "In Review",
                "in_progress", "https://app/x", null, 0, false, null, null, 2, "Bryan: Type: missing case [x]");

        assertThat(DiscordProvider.lineText(l, false)).isEqualTo(
                "[MAIN-12](https://app/x) Paid-launch scope\n> \uD83D\uDCAC 2 comments \u00b7 Bryan: Type: missing case (x)");

        RollupLine one = new RollupLine("w1", "MAIN-6", "Scheduling", "PRD", "DRAFT", "Draft", "open",
                "https://app/y", null, 0, false, null, null, 1, "Bryan: hi");
        assertThat(DiscordProvider.lineText(one, false))
                .isEqualTo("[MAIN-6](https://app/y) Scheduling\n> \uD83D\uDCAC Bryan: hi");
    }

    @Test
    void docCommentLinesSitUnderADocsHeadingAfterTheWorkItems() {
        RollupLine prd = new RollupLine("w1", "MAIN-1", "Scope", "PRD", "IN_REVIEW", "In Review", "in_progress",
                "https://app/w1", null, 1, false, null, null, 1, "Bryan: a");
        RollupLine doc = new RollupLine("doc:d1", null, "Runbook", "Doc", null, null, null,
                "https://app/docs/d1", null, 0, false, null, null, 3, "Bryan: b");

        String body = DiscordProvider.rollupBody(List.of(doc, prd));

        assertThat(body).isEqualTo("**In Review**\n[MAIN-1](https://app/w1) Scope\n> \uD83D\uDCAC Bryan: a\n\n"
                + "**Docs**\n[Runbook](https://app/docs/d1)\n> \uD83D\uDCAC 3 comments \u00b7 Bryan: b");
    }

    @Test
    void aOneItemRollupIsTitledByItsNoun() {
        RollupLine prd = new RollupLine("w1", "MAIN-1", "Scope", "PRD", "IN_REVIEW", "In Review", "in_progress",
                "https://app/w1", null, 0, false, null, null, 2, "Bryan: a");

        assertThat(discordProvider.buildRollupPayload(List.of(prd))).contains("\"title\":\"2 comments on a PRD\"");
    }

    @Test
    void theRollupTitleSaysWhenTheMessageIsAboutComments() {
        RollupLine c1 = new RollupLine("w1", "MAIN-1", "A", "Issue", "DRAFT", "Draft", "open", "l", null, 0,
                false, null, null, 1, "Bryan: a");
        RollupLine c2 = new RollupLine("w2", "MAIN-2", "B", "Issue", "DRAFT", "Draft", "open", "l", null, 1,
                false, null, null, 2, "Bryan: b");
        RollupLine moved = new RollupLine("w3", "MAIN-3", "C", "Issue", "DONE", "Done", "terminal", "l",
                null, 2, true);

        assertThat(discordProvider.buildRollupPayload(List.of(c1, c2)))
                .contains("\"title\":\"3 comments on 2 Issues\"");
        assertThat(discordProvider.buildRollupPayload(List.of(c1, c2, moved)))
                .contains("\"title\":\"3 Issues updated \u00b7 3 comments\"");
        assertThat(discordProvider.buildRollupPayload(List.of(moved, moved.withSeq(3))))
                .contains("\"title\":\"2 Issues updated\"");
    }

    @Test
    void rowsStoredBeforeCommentsRolledUpReadAsHavingNone() throws Exception {
        String legacy = "{\"workItemId\":\"w1\",\"displayId\":\"RE-1\",\"title\":\"T\",\"noun\":\"Post\","
                + "\"status\":\"S\",\"statusLabel\":\"S\",\"category\":\"open\",\"link\":\"l\","
                + "\"verdictNote\":null,\"seq\":0,\"moved\":true,\"prUrl\":null,\"assigneeName\":null}";

        RollupLine l = new com.fasterxml.jackson.databind.ObjectMapper().readValue(legacy, RollupLine.class);

        assertThat(l.comments()).isZero();
        assertThat(l.lastComment()).isNull();
    }
}
