package com.conductor.service;

import com.conductor.entity.Asset;
import com.conductor.entity.Connection;
import com.conductor.entity.MemberRole;
import com.conductor.entity.PostPublishTarget;
import com.conductor.entity.PostPublishTargetState;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectMember;
import com.conductor.entity.PublishLane;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.exception.BusinessException;
import com.conductor.integration.ActionResult;
import com.conductor.repository.AssetRepository;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.PostPublishTargetRepository;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.conductor.workflow.lifecycle.Statechart;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.PersistenceContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.groups.Tuple.tuple;

/**
 * Per-target publish outcome recording (COND-23 T6.1) against real Postgres, because the two properties
 * that matter here are both database properties: that a duplicate result records exactly one Asset — the
 * guard lives in {@code AssetService.recordAsset}'s {@code (workItem, type, ref)} uniqueness check, so a
 * mocked asset service would prove nothing — and that a permanent auth failure really lands on the
 * connection row the Integrations page reads.
 *
 * <p>Every assertion is scoped to rows this test created (its own project, post and connection), per
 * {@code docs/testing-guidelines.md}: the suite shares one database.
 */
class PublishOutcomeServiceTest extends AbstractNoneWebIntegrationTest {

    @Autowired private PublishOutcomeService service;
    @Autowired private PostPublishTargetRepository targetRepository;
    @Autowired private AssetRepository assetRepository;
    @Autowired private WorkItemRepository workItemRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private ConnectionRepository connectionRepository;
    @Autowired private ProjectMemberRepository projectMemberRepository;
    @Autowired private WorkflowSeeder workflowSeeder;
    @Autowired private PlatformTransactionManager transactionManager;

    @PersistenceContext private EntityManager entityManager;

    private User creator;
    private User outsider;
    private Project project;
    private String connectionId;
    private int nextSequenceNumber = 1;
    private TransactionTemplate tx;

    @BeforeEach
    void setUp() {
        creator = new User();
        creator.setFirebaseUid("outcome-uid-" + UUID.randomUUID());
        creator.setEmail(UUID.randomUUID() + "@example.com");
        creator.setName("Publish Outcome Creator");
        creator = userRepository.save(creator);

        project = new Project();
        project.setName("Publish Outcome Project");
        project.setKey("PO" + String.valueOf(UUID.randomUUID()).substring(0, 6).toUpperCase());
        project.setCreatedBy(creator);
        project = projectRepository.save(project);

        ProjectMember membership = new ProjectMember();
        membership.setProject(project);
        membership.setUser(creator);
        membership.setRole(MemberRole.ADMIN);
        projectMemberRepository.save(membership);

        outsider = new User();
        outsider.setFirebaseUid("outcome-outsider-" + UUID.randomUUID());
        outsider.setEmail(UUID.randomUUID() + "@example.com");
        outsider.setName("Not A Member");
        outsider = userRepository.save(outsider);

        // The roll-up reads the Post's published/failed statuses off its own version-pinned statechart, so
        // the project needs its MARKETING workflow as a real row — the resolver has no classpath fallback.
        workflowSeeder.seedMarketing(project);
        tx = new TransactionTemplate(transactionManager);

        Connection connection = new Connection();
        connection.setProjectId(project.getId());
        connection.setConnectorId("meta");
        connection.setAuthType("OAUTH2");
        connection.setStatus("ACTIVE");
        connection.setConfigJson("{}");
        connection.setVisibilityPolicy("{\"minRole\":\"REVIEWER\"}");
        connection.setHealthStatus(ConnectionHealthService.HEALTHY);
        connectionId = connectionRepository.saveAndFlush(connection).getId();
    }

    // --- fixtures -------------------------------------------------------------------------------

    private WorkItem post() {
        WorkItem item = new WorkItem();
        item.setProject(project);
        item.setType("POST");
        item.setTitle("Launch day teaser");
        item.setDescription("Doors open at nine.");
        item.setCreatedBy(creator);
        item.setWorkflow("MARKETING");
        item.setWorkflowVersion(1);
        item.setCurrentStatus("SCHEDULED");
        item.setSequenceNumber(nextSequenceNumber++);
        return workItemRepository.saveAndFlush(item);
    }

    private PostPublishTarget target(WorkItem owner, String platform, PostPublishTargetState state,
                                     String accountLabel) {
        PostPublishTarget target = new PostPublishTarget();
        target.setWorkItem(owner);
        target.setConnectorId("meta");
        target.setConnectionId(connectionId);
        target.setPlatform(platform);
        target.setPlatformAccountLabel(accountLabel);
        target.setLane(PublishLane.APP_MANAGED);
        target.setState(state);
        target.setFireTime(OffsetDateTime.now());
        target.setIdempotencyKey("pub:" + UUID.randomUUID());
        return targetRepository.saveAndFlush(target);
    }

    private PostPublishTarget target(String platform, PostPublishTargetState state, String accountLabel) {
        return target(post(), platform, state, accountLabel);
    }

    private PostPublishTarget publishing(String platform) {
        return target(platform, PostPublishTargetState.PUBLISHING, "@acme.coffee");
    }

    private PostPublishTarget reload(PostPublishTarget target) {
        return targetRepository.findById(target.getId()).orElseThrow();
    }

    private List<Asset> assetsOn(PostPublishTarget target) {
        return assetRepository.findAllByWorkItemId(target.getWorkItem().getId());
    }

    private Connection reloadConnection() {
        return connectionRepository.findById(connectionId).orElseThrow();
    }

    private String statusOf(WorkItem owner) {
        return workItemRepository.findById(owner.getId()).orElseThrow().getCurrentStatus();
    }

    private void setStatus(WorkItem owner, String status) {
        WorkItem stored = workItemRepository.findById(owner.getId()).orElseThrow();
        stored.setCurrentStatus(status);
        workItemRepository.saveAndFlush(stored);
    }

    /**
     * Ages a row's {@code updated_at} without touching anything else. A bulk update is the only way:
     * {@code @PreUpdate} would stamp it back to now on any entity write.
     */
    private void backdate(PostPublishTarget target, Duration age) {
        tx.executeWithoutResult(status -> entityManager
                .createQuery("UPDATE PostPublishTarget t SET t.updatedAt = :ts WHERE t.id = :id")
                .setParameter("ts", OffsetDateTime.now().minus(age))
                .setParameter("id", target.getId())
                .executeUpdate());
    }

    private static Statechart parse(String json) {
        try {
            return Statechart.parse(new ObjectMapper().readTree(json));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    // --- [auto] Each successful target records a typed Asset carrying its permalink ---------------

    @Test
    void aSuccessfulInstagramResultRecordsAnInstagramPostAssetWithThePermalinkAndPublishesTheRow() {
        PostPublishTarget target = publishing("instagram");

        boolean moved = service.recordSuccess(target.getId(), "media_99",
                "https://www.instagram.com/p/abc123/");

        assertThat(moved).isTrue();
        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(stored.getPlatformPostId()).isEqualTo("media_99");
        assertThat(stored.getPermalink()).isEqualTo("https://www.instagram.com/p/abc123/");

        assertThat(assetsOn(target)).singleElement().satisfies(asset -> {
            assertThat(asset.getType()).isEqualTo("instagram_post");
            assertThat(asset.getKind()).isEqualTo(AssetService.KIND_LINK);
            assertThat(asset.getRef()).isEqualTo("https://www.instagram.com/p/abc123/");
            assertThat(asset.getLabel()).isEqualTo("@acme.coffee");
            assertThat(asset.isDone()).isTrue();
        });
    }

    @ParameterizedTest
    @CsvSource({
            "facebook,facebook_post",
            "instagram,instagram_post",
            "youtube,youtube_video",
            "tiktok,tiktok_post",
            "pinterest,pinterest_pin"
    })
    void eachPlatformRecordsItsOwnAssetType(String platform, String expectedAssetType) {
        PostPublishTarget target = publishing(platform);
        String permalink = "https://" + platform + ".example.com/p/" + UUID.randomUUID();

        service.recordSuccess(target.getId(), "post_99", permalink);

        assertThat(assetsOn(target)).singleElement().satisfies(asset -> {
            assertThat(asset.getType()).isEqualTo(expectedAssetType);
            assertThat(asset.getRef()).isEqualTo(permalink);
        });
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
    }

    @Test
    void aPinterestOutcomeStoresThePinIdAsThePlatformPostIdAndRecordsItsPermalink() {
        PostPublishTarget target = publishing("pinterest");

        boolean moved = service.recordOutcome(target.getId(), com.conductor.integration.ActionResult.ok(
                new java.util.LinkedHashMap<>(java.util.Map.of("pin_id", "813744226420795884",
                        "permalink", "https://www.pinterest.com/pin/813744226420795884/"))));

        assertThat(moved).isTrue();
        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(stored.getPlatformPostId()).isEqualTo("813744226420795884");
        assertThat(stored.getPermalink()).isEqualTo("https://www.pinterest.com/pin/813744226420795884/");
        assertThat(assetsOn(target)).singleElement().satisfies(asset ->
                assertThat(asset.getType()).isEqualTo("pinterest_pin"));
    }

    @Test
    void aPinterestPublishFailureKeepsTheCheckTheProfileAdviceOnTheFailedRow() {
        PostPublishTarget target = publishing("pinterest");

        service.recordOutcome(target.getId(), com.conductor.integration.ActionResult.error(
                "Check the Pinterest profile before retrying: the Pin may already be live, and a retry would post a"
                        + " duplicate. Pinterest did not confirm it (Pinterest Pin create got no answer (Read timed"
                        + " out))."));

        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.FAILED);
        // The human message keeps only the first sentence, so the advice has to be it.
        assertThat(stored.getErrorMessage()).startsWith("Check the Pinterest profile before retrying")
                .contains("duplicate");
    }

    @Test
    void anAssetIsRecordedPerPublishedDestinationNotPerPost() {
        WorkItem sharedPost = post();
        PostPublishTarget facebook = target(sharedPost, "facebook", PostPublishTargetState.PUBLISHING,
                "Acme Coffee Page");
        PostPublishTarget instagram = target(sharedPost, "instagram", PostPublishTargetState.PUBLISHING,
                "@acme.coffee");

        service.recordSuccess(facebook.getId(), "page_1_post_7", "https://facebook.com/1/posts/7");
        service.recordSuccess(instagram.getId(), "media_7", "https://instagram.com/p/7/");

        assertThat(assetRepository.findAllByWorkItemId(sharedPost.getId()))
                .extracting(Asset::getType, Asset::getRef)
                .containsExactlyInAnyOrder(
                        tuple("facebook_post", "https://facebook.com/1/posts/7"),
                        tuple("instagram_post", "https://instagram.com/p/7/"));
    }

    @Test
    void theAccountLabelFallsBackToThePlatformNameWhenTheTargetNamesNoAccount() {
        PostPublishTarget target = target("youtube", PostPublishTargetState.PUBLISHING, null);

        service.recordSuccess(target.getId(), "vid_9", "https://youtu.be/vid_9");

        assertThat(assetsOn(target)).singleElement()
                .satisfies(asset -> assertThat(asset.getLabel()).isEqualTo("YouTube"));
    }

    @Test
    void aSuccessWithNoPermalinkStillPublishesTheRowButRecordsNoAsset() {
        PostPublishTarget target = publishing("tiktok");

        boolean moved = service.recordSuccess(target.getId(), "post_9", null);

        assertThat(moved).isTrue();
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(assetsOn(target)).isEmpty();
    }

    @Test
    void aLinkArrivingAfterAPublishWithoutOneFillsTheRowsPermalinkAndRecordsTheAsset() {
        PostPublishTarget target = publishing("tiktok");
        service.recordSuccess(target.getId(), null, null);
        assertThat(reload(target).getPermalink()).isNull();

        boolean moved = service.recordSuccess(target.getId(), "7701106819145403662",
                "https://www.tiktok.com/@rexipe2/photo/7701106819145403662");

        assertThat(moved).isFalse();
        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(stored.getPlatformPostId()).isEqualTo("7701106819145403662");
        assertThat(stored.getPermalink()).isEqualTo("https://www.tiktok.com/@rexipe2/photo/7701106819145403662");
        assertThat(assetsOn(target)).singleElement().satisfies(asset ->
                assertThat(asset.getRef()).isEqualTo("https://www.tiktok.com/@rexipe2/photo/7701106819145403662"));
    }

    @Test
    void aCompleteTikTokPublishWithoutALinkStaysPublishedKeepsThePublishId() {
        PostPublishTarget target = publishing("tiktok");

        boolean moved = service.recordOutcome(target.getId(), com.conductor.integration.ActionResult.ok(
                new java.util.LinkedHashMap<>(java.util.Map.of("publish_id", "p_pub_url~9",
                        "permalink_pending", Boolean.TRUE, "post_kind", "photo"))));

        assertThat(moved).isTrue();
        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(stored.getPermalink()).isNull();
        assertThat(com.conductor.service.publish.PermalinkFollowUp.parse(stored.getResumeCheckpoint()))
                .contains(new com.conductor.service.publish.PermalinkFollowUp("p_pub_url~9", "photo"));
    }

    @Test
    void aLaterLinkNeverOverwritesAPermalinkTheRowAlreadyHas() {
        PostPublishTarget target = publishing("instagram");
        service.recordSuccess(target.getId(), "media_1", "https://instagram.com/p/first/");

        service.recordSuccess(target.getId(), "media_1", "https://instagram.com/p/second/");

        assertThat(reload(target).getPermalink()).isEqualTo("https://instagram.com/p/first/");
    }

    // --- [auto] Outcome recording is idempotent ---------------------------------------------------

    @Test
    void reApplyingTheSameSuccessfulResultRecordsNoSecondAssetAndDoesNotMoveTheRowAgain() {
        PostPublishTarget target = publishing("instagram");

        assertThat(service.recordSuccess(target.getId(), "media_99", "https://instagram.com/p/abc/")).isTrue();
        OffsetDateTime firstUpdate = reload(target).getUpdatedAt();

        assertThat(service.recordSuccess(target.getId(), "media_99", "https://instagram.com/p/abc/")).isFalse();

        assertThat(assetsOn(target)).hasSize(1);
        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(stored.getUpdatedAt()).isEqualTo(firstUpdate);
        assertThat(stored.getPlatformPostId()).isEqualTo("media_99");
    }

    @Test
    void aLateFailureNeverOverwritesAnAlreadyPublishedTarget() {
        PostPublishTarget target = publishing("instagram");
        service.recordSuccess(target.getId(), "media_99", "https://instagram.com/p/abc/");

        assertThat(service.recordFailure(target.getId(), "Graph API returned 500")).isFalse();

        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(stored.getErrorMessage()).isNull();
        assertThat(assetsOn(target)).hasSize(1);
    }

    @Test
    void aRevokedTargetIsNeverOverwrittenByAnOutcomeThatArrivesAfterIt() {
        PostPublishTarget target = target("facebook", PostPublishTargetState.REVOKED, "Acme Coffee Page");

        assertThat(service.recordSuccess(target.getId(), "page_1_post_7", "https://facebook.com/1/posts/7"))
                .isFalse();
        assertThat(service.recordFailure(target.getId(), "Token expired")).isFalse();

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.REVOKED);
        assertThat(assetsOn(target)).isEmpty();
        assertThat(reloadConnection().getHealthStatus()).isEqualTo(ConnectionHealthService.HEALTHY);
    }

    @Test
    void anOutcomeForATargetThatNoLongerExistsIsIgnored() {
        assertThat(service.recordSuccess("no-such-target", "id", "https://example.com/p/1")).isFalse();
        assertThat(service.recordFailure("no-such-target", "boom")).isFalse();
    }

    // --- [auto] Failures preserve the platform error text -----------------------------------------

    @Test
    void aFailedResultStoresAHumanMessageAndKeepsThePlatformErrorVerbatimAsTheDetail() {
        PostPublishTarget target = publishing("instagram");
        String platformError = "(#100) The parameter image_url is required — "
                + "Instagram Graph API error, code 100, subcode 2207003";

        boolean moved = service.recordFailure(target.getId(), platformError);

        assertThat(moved).isTrue();
        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(stored.getErrorMessage()).isEqualTo(PlatformErrorText.humanize(platformError));
        assertThat(stored.getErrorDetail()).isEqualTo(platformError);
        assertThat(stored.getAttempts()).isEqualTo(1);
        assertThat(assetsOn(target)).isEmpty();
    }

    @Test
    void aRepeatedFailureBumpsAttemptsAndKeepsTheLatestPlatformErrorAsTheDetail() {
        PostPublishTarget target = publishing("instagram");

        service.recordFailure(target.getId(), "Media upload timed out");
        service.recordFailure(target.getId(), "(#4) Application request limit reached");

        PostPublishTarget stored = reload(target);
        assertThat(stored.getAttempts()).isEqualTo(2);
        assertThat(stored.getErrorMessage()).isEqualTo(PlatformErrorText.humanize("(#4) Application request limit reached"));
        assertThat(stored.getErrorDetail()).isEqualTo("(#4) Application request limit reached");
    }

    @Test
    void aStorySequenceThatFailedPartwayPointsTheFailedRowAtItsFirstPublishedStory() {
        PostPublishTarget target = publishing("instagram");
        targetRepository.updateResumeCheckpoint(target.getId(), "{\"kind\":\"story_sequence\","
                + "\"media\":[\"a\",\"b\",\"c\"],\"stories\":[{\"id\":\"m-1\","
                + "\"permalink\":\"https://www.instagram.com/stories/acme/1/\"}]}");

        service.recordFailure(target.getId(), "Published 1 of 3 stories to Instagram (@acme); retrying "
                + "resumes at story 2. Instagram rejected the post");

        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(stored.getPlatformPostId()).isEqualTo("m-1");
        assertThat(stored.getPermalink()).isEqualTo("https://www.instagram.com/stories/acme/1/");
        assertThat(stored.getErrorMessage()).startsWith("Published 1 of 3 stories to Instagram (@acme)");
        // The checkpoint survives: the retry reads it to skip story 1.
        assertThat(stored.getResumeCheckpoint()).contains("m-1");
    }

    // --- [auto] A permanent auth failure surfaces on the connection --------------------------------

    @Test
    void aPermanentAuthFailureMarksTheConnectionUnhealthyWithThePlatformsOwnWords() {
        PostPublishTarget target = publishing("instagram");
        String authError = "OAuthException: Error validating access token: "
                + "Session has expired on Tuesday. The user must log in again.";

        service.recordFailure(target.getId(), authError);

        Connection stored = reloadConnection();
        assertThat(stored.getHealthStatus()).isEqualTo(ConnectionHealthService.UNHEALTHY);
        assertThat(stored.getHealthMessage()).isEqualTo(PlatformErrorText.humanize(authError));
        assertThat(stored.getHealthDetail()).isEqualTo(authError);
        // Health is not status: the connection stays connected, it just needs reconnecting.
        assertThat(stored.getStatus()).isEqualTo("ACTIVE");
        assertThat(reload(target).getErrorMessage()).isEqualTo(PlatformErrorText.humanize(authError));
        assertThat(reload(target).getErrorDetail()).isEqualTo(authError);
    }

    @Test
    void aTransientFailureLeavesTheConnectionHealthy() {
        PostPublishTarget target = publishing("instagram");

        service.recordFailure(target.getId(), "(#4) Application request limit reached — 429, try again later");

        assertThat(reloadConnection().getHealthStatus()).isEqualTo(ConnectionHealthService.HEALTHY);
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.FAILED);
    }

    @Test
    void aCallerThatKnowsTheFailureIsPermanentCanSaySoRegardlessOfTheMessage() {
        PostPublishTarget target = publishing("instagram");

        service.recordFailure(target.getId(), "The platform said no", true);

        assertThat(reloadConnection().getHealthStatus()).isEqualTo(ConnectionHealthService.UNHEALTHY);
    }

    /** Meta calls every Graph error an OAuthException; only its token and permission codes mean reconnect. */
    @Test
    void aGraphFieldErrorLabelledOAuthExceptionIsNotAnAuthFailure() {
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Facebook could not read post 1: 400 {\"error\":{\"message\":\"(#100) Tried accessing nonexisting field (status)\","
                        + "\"type\":\"OAuthException\",\"code\":100}}"))
                .isFalse();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Facebook rejected the publish: 400 {\"error\":{\"message\":\"Error validating access token: Session has expired\","
                        + "\"type\":\"OAuthException\",\"code\":190}}"))
                .isTrue();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Facebook rejected the publish: 400 {\"error\":{\"message\":\"(#200) Requires pages_manage_posts\","
                        + "\"type\":\"OAuthException\",\"code\":200}}"))
                .isTrue();
    }

    /** Graph's "does not exist … missing permissions" is what it says for any deleted object, not a token verdict. */
    @Test
    void aGraphObjectThatIsGoneIsNotAnAuthFailure() {
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Handed off to facebook as post 1, but it was never confirmed live after 20 checks — the check itself"
                        + " failed: Facebook could not read post 1: 400 {\"error\":{\"message\":\"Unsupported get request."
                        + " Object with ID '1' does not exist, cannot be loaded due to missing permissions, or does not"
                        + " support this operation.\",\"type\":\"GraphMethodException\",\"code\":100,\"error_subcode\":33}}"))
                .isFalse();
        // A genuine missing scope still counts.
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Facebook rejected the publish: 400 missing permission pages_manage_posts"))
                .isTrue();
    }

    /** TikTok's 403 for an unaudited app posting to a public account is the account owner's to fix, not a reconnect. */
    @Test
    void aPlatformPolicyRefusalPhrasedAs403IsNotAnAuthFailure() {
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "TikTok video init failed with HTTP 403: {\"error\":{\"code\":\"unaudited_client_can_only_post_to_private_accounts\","
                        + "\"message\":\"Please review our integration guidelines at https://developers.tiktok.com/doc/content-sharing-guidelines/\"}}"))
                .isFalse();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "TikTok video init failed with HTTP 401: {\"error\":{\"code\":\"access_token_invalid\"}}"))
                .isTrue();
        // the same failure surfacing while polling a photo post's status
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "TikTok status fetch failed with HTTP 401: {\"error\":{\"code\":\"access_token_invalid\"}}"))
                .isTrue();
    }

    @Test
    void permanentAuthFailuresAreRecognisedAndTransientOnesAreNot() {
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "OAuthException: Error validating access token: Session has expired")).isTrue();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "401 Unauthorized from graph.facebook.com")).isTrue();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Request had insufficient authentication scopes (403)")).isTrue();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "invalid_grant: Token has been expired or revoked.")).isTrue();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "The user has not granted the pages_manage_posts permission")).isTrue();

        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "(#4) Application request limit reached")).isFalse();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "502 Bad Gateway from graph.facebook.com")).isFalse();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(
                "Action timed out after 10s; outcome unknown")).isFalse();
        assertThat(PublishOutcomeService.isPermanentAuthFailure(null)).isFalse();
    }

    // --- [auto] The Post reaches Published only when every target succeeded, and Failed otherwise --

    @Test
    void aPostRollsUpToItsPublishedStatusOnlyOnceEveryTargetHasPublished() {
        WorkItem sharedPost = post();
        PostPublishTarget facebook = target(sharedPost, "facebook", PostPublishTargetState.PUBLISHING,
                "Acme Coffee Page");
        PostPublishTarget instagram = target(sharedPost, "instagram", PostPublishTargetState.PUBLISHING,
                "@acme.coffee");

        service.recordSuccess(facebook.getId(), "page_1_post_7", "https://facebook.com/1/posts/7");
        assertThat(statusOf(sharedPost))
                .as("one target is still in flight, so the Post has not finished publishing")
                .isEqualTo("SCHEDULED");

        service.recordSuccess(instagram.getId(), "media_7", "https://instagram.com/p/7/");

        assertThat(statusOf(sharedPost)).isEqualTo("PUBLISHED");
    }

    @Test
    void aMixedOutcomeReadsAsFailedWhileTheSuccessfulTargetKeepsItsPermalink() {
        WorkItem sharedPost = post();
        PostPublishTarget facebook = target(sharedPost, "facebook", PostPublishTargetState.PUBLISHING,
                "Acme Coffee Page");
        PostPublishTarget instagram = target(sharedPost, "instagram", PostPublishTargetState.PUBLISHING,
                "@acme.coffee");

        service.recordSuccess(facebook.getId(), "page_1_post_7", "https://facebook.com/1/posts/7");
        service.recordFailure(instagram.getId(), "(#100) Unsupported aspect ratio");

        assertThat(statusOf(sharedPost)).isEqualTo("FAILED");
        // "Failed" must never be read as "nothing published": the target that went out keeps its state,
        // its permalink and the Asset a human clicks.
        PostPublishTarget published = reload(facebook);
        assertThat(published.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(published.getPermalink()).isEqualTo("https://facebook.com/1/posts/7");
        assertThat(assetRepository.findAllByWorkItemId(sharedPost.getId()))
                .extracting(Asset::getType, Asset::getRef)
                .containsExactly(tuple("facebook_post", "https://facebook.com/1/posts/7"));
        assertThat(reload(instagram).getErrorMessage()).isEqualTo("(#100) Unsupported aspect ratio.");
    }

    @Test
    void aFailureThatArrivesBeforeTheSuccessStillLeavesThePostFailed() {
        WorkItem sharedPost = post();
        PostPublishTarget facebook = target(sharedPost, "facebook", PostPublishTargetState.PUBLISHING,
                "Acme Coffee Page");
        PostPublishTarget instagram = target(sharedPost, "instagram", PostPublishTargetState.PUBLISHING,
                "@acme.coffee");

        service.recordFailure(instagram.getId(), "(#100) Unsupported aspect ratio");
        assertThat(statusOf(sharedPost)).isEqualTo("SCHEDULED");

        service.recordSuccess(facebook.getId(), "page_1_post_7", "https://facebook.com/1/posts/7");

        assertThat(statusOf(sharedPost)).isEqualTo("FAILED");
    }

    /**
     * TikTok's pre-audit inbox upload: the platform took the video but left publishing to the creator. Not
     * a failure and not a success — the row parks as waiting on a person, with the connector's note where
     * an error would go, and the Post stays in flight rather than rolling up either way.
     */
    @Test
    void aPublishHandedToAPersonParksTheTargetAsAwaitingManual() {
        PostPublishTarget target = publishing("tiktok");

        service.recordOutcome(target.getId(), ActionResult.ok(Map.of(
                "publish_id", "v_pub_file~1",
                "awaiting_human", true,
                "handoff_note", "The video is waiting in @acme's TikTok inbox: finish the post there, then record its link here.")));

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.AWAITING_MANUAL);
        assertThat(reload(target).getErrorMessage()).contains("TikTok inbox");
        assertThat(statusOf(target.getWorkItem())).isEqualTo("SCHEDULED");
    }

    @Test
    void anAutomatedTargetThePlatformHandedBackCanBeFinishedByHand() {
        PostPublishTarget target = publishing("tiktok");
        service.recordOutcome(target.getId(), ActionResult.ok(Map.of("awaiting_human", true, "handoff_note", "in the inbox")));

        assertThat(complete(target, "https://www.tiktok.com/@acme/video/7", null)).isTrue();

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(reload(target).getPermalink()).isEqualTo("https://www.tiktok.com/@acme/video/7");
        assertThat(statusOf(target.getWorkItem())).isEqualTo("PUBLISHED");
    }

    @Test
    void aSoleFailedTargetRollsThePostUpToFailed() {
        PostPublishTarget target = publishing("instagram");

        service.recordOutcome(target.getId(), ActionResult.error("(#100) Unsupported aspect ratio"));

        assertThat(statusOf(target.getWorkItem())).isEqualTo("FAILED");
    }

    @Test
    void aRevokedTargetIsNotCountedAgainstTheRollUp() {
        WorkItem sharedPost = post();
        target(sharedPost, "facebook", PostPublishTargetState.REVOKED, "Acme Coffee Page");
        PostPublishTarget instagram = target(sharedPost, "instagram", PostPublishTargetState.PUBLISHING,
                "@acme.coffee");

        service.recordSuccess(instagram.getId(), "media_7", "https://instagram.com/p/7/");

        assertThat(statusOf(sharedPost)).isEqualTo("PUBLISHED");
    }

    @Test
    void aPostThatIsNoLongerScheduledIsNeverDraggedBackIntoThePipeline() {
        PostPublishTarget target = publishing("instagram");
        setStatus(target.getWorkItem(), "IN_REVIEW");

        service.recordSuccess(target.getId(), "media_7", "https://instagram.com/p/7/");

        assertThat(statusOf(target.getWorkItem())).isEqualTo("IN_REVIEW");
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
    }

    @Test
    void theRollUpStatusesAreReadOffTheStatechartNotHardcoded() {
        Statechart custom = parse("""
                {
                  "slug": "BROADCAST", "area": "ops", "version": 1, "noun": "Broadcast",
                  "statuses": [
                    {"id": "WRITING", "label": "Writing", "initial": true},
                    {"id": "AWAITING_SIGNOFF", "label": "Awaiting Signoff"},
                    {"id": "CLEARED", "label": "Cleared"},
                    {"id": "SCHEDULED", "label": "Scheduled"},
                    {"id": "ON_AIR", "label": "On Air", "terminal": true},
                    {"id": "MISFIRED", "label": "Misfired"}
                  ],
                  "transitions": [
                    {"from": "WRITING", "to": "AWAITING_SIGNOFF"},
                    {"from": "AWAITING_SIGNOFF", "to": "CLEARED", "requiresReview": true},
                    {"from": "CLEARED", "to": "SCHEDULED"},
                    {"from": "SCHEDULED", "to": "CLEARED"},
                    {"from": "SCHEDULED", "to": "ON_AIR"},
                    {"from": "SCHEDULED", "to": "MISFIRED"}
                  ]
                }
                """);

        assertThat(PublishOutcomeService.publishedStatus(custom)).contains("ON_AIR");
        assertThat(PublishOutcomeService.failedStatus(custom)).contains("MISFIRED");
    }

    // --- [auto] Retry re-attempts only failed targets and never republishes a successful one -------

    @Test
    void retryReFiresOnlyTheFailedTargetAndLeavesThePublishedOneUntouched() {
        WorkItem sharedPost = post();
        PostPublishTarget facebook = target(sharedPost, "facebook", PostPublishTargetState.PUBLISHING,
                "Acme Coffee Page");
        PostPublishTarget instagram = target(sharedPost, "instagram", PostPublishTargetState.PUBLISHING,
                "@acme.coffee");
        service.recordSuccess(facebook.getId(), "page_1_post_7", "https://facebook.com/1/posts/7");
        service.recordFailure(instagram.getId(), "(#100) Unsupported aspect ratio");
        String publishedKeyBefore = reload(facebook).getIdempotencyKey();
        String failedKeyBefore = reload(instagram).getIdempotencyKey();

        PublishOutcomeService.RetryResult result =
                service.retryFailedTargets(project.getId(), sharedPost.getId(), creator);

        assertThat(result.retried()).isEqualTo(1);
        PostPublishTarget retried = reload(instagram);
        assertThat(retried.getState()).isEqualTo(PostPublishTargetState.PENDING);
        assertThat(retried.getErrorMessage()).isNull();
        assertThat(retried.getIdempotencyKey())
                .as("a reused key would make the invocation layer replay the failed attempt's result")
                .isNotEqualTo(failedKeyBefore);

        PostPublishTarget untouched = reload(facebook);
        assertThat(untouched.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(untouched.getIdempotencyKey()).isEqualTo(publishedKeyBefore);
        assertThat(untouched.getPermalink()).isEqualTo("https://facebook.com/1/posts/7");
        assertThat(assetRepository.findAllByWorkItemId(sharedPost.getId())).hasSize(1);
    }

    @Test
    void retryMovesThePostBackToItsScheduledStatusWhileTheRetryIsInFlight() {
        PostPublishTarget target = publishing("instagram");
        service.recordFailure(target.getId(), "(#4) Application request limit reached");
        assertThat(statusOf(target.getWorkItem())).isEqualTo("FAILED");

        PublishOutcomeService.RetryResult result =
                service.retryFailedTargets(project.getId(), target.getWorkItem().getId(), creator);

        assertThat(result.post().getCurrentStatus()).isEqualTo("SCHEDULED");
        assertThat(statusOf(target.getWorkItem())).isEqualTo("SCHEDULED");
        assertThat(result.targets()).extracting(PostPublishTarget::getState)
                .containsExactly(PostPublishTargetState.PENDING);
    }

    @Test
    void aRetriedAppManagedTargetIsDueImmediately() {
        PostPublishTarget target = publishing("instagram");
        service.recordFailure(target.getId(), "boom");

        service.retryFailedTargets(project.getId(), target.getWorkItem().getId(), creator);

        assertThat(targetRepository.findDueAppManagedTargets(OffsetDateTime.now().plusSeconds(1)))
                .extracting(PostPublishTarget::getId)
                .contains(target.getId());
    }

    @Test
    void aRetriedNativeTargetIsPushedPastThePlatformsMinimumLeadTime() {
        WorkItem sharedPost = post();
        PostPublishTarget facebook = new PostPublishTarget();
        facebook.setWorkItem(sharedPost);
        facebook.setConnectorId("meta");
        facebook.setConnectionId(connectionId);
        facebook.setPlatform("facebook");
        facebook.setLane(PublishLane.NATIVE);
        facebook.setState(PostPublishTargetState.FAILED);
        facebook.setFireTime(OffsetDateTime.now().minusHours(1));
        facebook.setIdempotencyKey("pub:" + UUID.randomUUID());
        facebook = targetRepository.saveAndFlush(facebook);
        setStatus(sharedPost, "FAILED");

        service.retryFailedTargets(project.getId(), sharedPost.getId(), creator);

        assertThat(reload(facebook).getFireTime())
                .as("a native platform refuses a schedule inside its minimum lead time")
                .isAfter(OffsetDateTime.now().plus(PostScheduleValidator.MINIMUM_LEAD_TIME));
    }

    @Test
    void retryingAPostWithNothingFailedIsANoOp() {
        PostPublishTarget target = publishing("instagram");
        service.recordSuccess(target.getId(), "media_7", "https://instagram.com/p/7/");

        PublishOutcomeService.RetryResult result =
                service.retryFailedTargets(project.getId(), target.getWorkItem().getId(), creator);

        assertThat(result.retried()).isZero();
        assertThat(statusOf(target.getWorkItem())).isEqualTo("PUBLISHED");
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
    }

    // --- a TikTok photo post whose image links are still live is never re-fired by a manual retry ---

    @Autowired private com.conductor.repository.ActionInvocationRepository invocationRepository;

    /** A failed target whose current invocation carries {@code checkpoint} (null: no invocation row at all). */
    private PostPublishTarget failedWithCheckpoint(WorkItem owner, String platform, String checkpoint) {
        PostPublishTarget target = target(owner, platform, PostPublishTargetState.FAILED, "@acme");
        if (checkpoint != null) {
            com.conductor.entity.ActionInvocation invocation = new com.conductor.entity.ActionInvocation();
            invocation.setId(UUID.randomUUID().toString());
            invocation.setProjectId(project.getId());
            invocation.setConnectionId(connectionId);
            invocation.setConnectorId("tiktok");
            invocation.setActionId("publish_video");
            invocation.setIdempotencyKey(target.getIdempotencyKey());
            invocation.setInputJson("{}");
            invocation.setStatus(com.conductor.entity.ActionInvocationStatus.FAILED);
            invocation.setResumeCheckpoint(checkpoint);
            invocation.setCreatedAt(OffsetDateTime.now());
            invocationRepository.saveAndFlush(invocation);
        }
        setStatus(owner, "FAILED");
        return target;
    }

    private static String photoCheckpoint(OffsetDateTime expiresAt) {
        return "{\"publishId\":\"pub-1\",\"mode\":\"PHOTO\",\"assetIds\":[\"a\"]"
                + (expiresAt == null ? "" : ",\"linksExpireAt\":\"" + expiresAt.toInstant() + "\"") + "}";
    }

    // --- a TikTok photo post TikTok accepted but has not downloaded waits as HANDED_OFF ---

    private static final Instant LINKS_EXPIRE = Instant.parse("2026-11-09T12:00:00Z");

    private static Map<String, Object> pendingOutput() {
        return Map.of("platform_pending", Boolean.TRUE, "publish_id", "pub-1", "post_kind", "photo",
                "links_expire_at", LINKS_EXPIRE.toString(), "init_at", "2026-11-07T12:00:00Z");
    }

    private PostPublishTarget handedOffPhoto(WorkItem owner) {
        PostPublishTarget target = target(owner, "tiktok", PostPublishTargetState.PUBLISHING, "@acme");
        service.recordOutcome(target.getId(), com.conductor.integration.ActionResult.ok(pendingOutput()));
        return reload(target);
    }

    @Test
    void aPendingPhotoResult_parksTheTargetAsHandedOffWithAPlainNote_andTheScheduledPostStaysScheduled() {
        WorkItem owner = post();
        PostPublishTarget target = target(owner, "tiktok", PostPublishTargetState.PUBLISHING, "@acme");

        assertThat(service.recordOutcome(target.getId(), com.conductor.integration.ActionResult.ok(pendingOutput())))
                .isTrue();

        PostPublishTarget after = reload(target);
        assertThat(after.getState()).isEqualTo(PostPublishTargetState.HANDED_OFF);
        assertThat(after.getErrorMessage()).isEqualTo("TikTok accepted the post and is downloading the images "
                + "(queued at TikTok). Conductor checks until Nov 9, 13:10 UTC and will mark it published or failed.");
        assertThat(after.getErrorMessage().toLowerCase()).doesNotContain("fail" + "ed to");
        assertThat(after.getAttempts()).isZero();
        assertThat(com.conductor.service.publish.PlatformPending.parse(after.getResumeCheckpoint()))
                .contains(new com.conductor.service.publish.PlatformPending("pub-1", "photo", LINKS_EXPIRE,
                        Instant.parse("2026-11-07T12:00:00Z")));
        // HANDED_OFF is in flight: the roll-up does not move the Post, so no failure (or success) is announced
        assertThat(statusOf(owner)).isEqualTo("SCHEDULED");
    }

    @Test
    void aLatePublishOfAWaitingTarget_publishesItAndRollsThePostUp() {
        WorkItem owner = post();
        PostPublishTarget tiktok = handedOffPhoto(owner);

        boolean moved = service.recordLatePublish(tiktok.getId(), "pub-1", "77",
                "https://www.tiktok.com/@a/photo/77", "photo");

        assertThat(moved).isTrue();
        PostPublishTarget after = reload(tiktok);
        assertThat(after.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(after.getPermalink()).isEqualTo("https://www.tiktok.com/@a/photo/77");
        assertThat(after.getErrorMessage()).isNull();
        assertThat(after.getResumeCheckpoint()).isNull();
        assertThat(statusOf(owner)).isEqualTo("PUBLISHED");
    }

    @Test
    void aLatePublishWithoutALink_keepsTheHandleForThePermalinkFollowUp() {
        WorkItem owner = post();
        PostPublishTarget tiktok = handedOffPhoto(owner);

        assertThat(service.recordLatePublish(tiktok.getId(), "pub-1", null, null, "photo")).isTrue();

        PostPublishTarget after = reload(tiktok);
        assertThat(after.getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(com.conductor.service.publish.PermalinkFollowUp.parse(after.getResumeCheckpoint()))
                .contains(new com.conductor.service.publish.PermalinkFollowUp("pub-1", "photo"));
    }

    @Test
    void aLatePublishForATargetThatIsNotWaiting_changesNothing() {
        PostPublishTarget target = target("tiktok", PostPublishTargetState.FAILED, "@acme");

        assertThat(service.recordLatePublish(target.getId(), "pub-1", "77", "https://x/77", "photo")).isFalse();

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.FAILED);
    }

    @Test
    void aVerdictFailure_failsTheWaitingTargetAndThePost_andClearsTheMarker() {
        WorkItem owner = post();
        PostPublishTarget tiktok = handedOffPhoto(owner);

        assertThat(service.recordVerdictFailure(tiktok.getId(),
                "TikTok never downloaded the images before the links expired. A retry is safe now.")).isTrue();

        PostPublishTarget after = reload(tiktok);
        assertThat(after.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(after.getErrorMessage()).contains("A retry is safe now");
        assertThat(after.getResumeCheckpoint()).isNull();
        assertThat(after.getAttempts()).isEqualTo(1);
        assertThat(statusOf(owner)).isEqualTo("FAILED");
    }

    @Test
    void aVerdictFailureForATargetThatIsNotWaiting_changesNothing() {
        PostPublishTarget pending = target("tiktok", PostPublishTargetState.PENDING, "@acme");

        assertThat(service.recordVerdictFailure(pending.getId(), "nope")).isFalse();

        assertThat(reload(pending).getState()).isEqualTo(PostPublishTargetState.PENDING);
    }

    @Test
    void retryLeavesAWaitingTikTokTargetAlone() {
        WorkItem owner = post();
        PostPublishTarget tiktok = handedOffPhoto(owner);

        PublishOutcomeService.RetryResult result =
                service.retryFailedTargets(project.getId(), owner.getId(), creator);

        assertThat(result.retried()).isZero();
        assertThat(reload(tiktok).getState()).isEqualTo(PostPublishTargetState.HANDED_OFF);
    }

    @Test
    void retryAfterAVerdictFailure_isAllowedAtOnce() {
        WorkItem owner = post();
        PostPublishTarget tiktok = handedOffPhoto(owner);
        service.recordVerdictFailure(tiktok.getId(), "TikTok never downloaded the images. A retry is safe now.");

        PublishOutcomeService.RetryResult result =
                service.retryFailedTargets(project.getId(), owner.getId(), creator);

        assertThat(result.retried()).isEqualTo(1);
        assertThat(reload(tiktok).getState()).isEqualTo(PostPublishTargetState.PENDING);
    }

    @Test
    void retryOfAPhotoTargetWithLiveLinks_isRefusedWithAConflictAndLeavesTheTargetFailed() {
        WorkItem owner = post();
        OffsetDateTime expiresAt = OffsetDateTime.now().plusMinutes(40);
        PostPublishTarget tiktok = failedWithCheckpoint(owner, "tiktok", photoCheckpoint(expiresAt));
        tiktok.setErrorMessage("TikTok accepted photo post pub-1 but hadn't downloaded its images");
        targetRepository.saveAndFlush(tiktok);
        String keyBefore = tiktok.getIdempotencyKey();

        assertThatThrownBy(() -> service.retryFailedTargets(project.getId(), owner.getId(), creator))
                .isInstanceOf(com.conductor.exception.ConflictException.class)
                .hasMessage("TikTok hasn't downloaded this Post's images yet; its image links stay live until "
                        + java.time.format.DateTimeFormatter.ofPattern("MMM d, HH:mm", java.util.Locale.ROOT)
                                .withZone(java.time.ZoneOffset.UTC).format(expiresAt)
                        + " UTC. Retrying before then could post the photos twice.");

        PostPublishTarget after = reload(tiktok);
        assertThat(after.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(after.getIdempotencyKey()).isEqualTo(keyBefore);
        assertThat(after.getErrorMessage()).contains("hadn't downloaded");
    }

    @Test
    void retryWithABlockedTikTokPhotoAndAnotherFailedTarget_retriesTheOtherAndLeavesTikTokFailed() {
        WorkItem owner = post();
        PostPublishTarget tiktok = failedWithCheckpoint(owner, "tiktok",
                photoCheckpoint(OffsetDateTime.now().plusMinutes(40)));
        PostPublishTarget facebook = failedWithCheckpoint(owner, "facebook", null);
        String tiktokKey = tiktok.getIdempotencyKey();

        PublishOutcomeService.RetryResult result = service.retryFailedTargets(project.getId(), owner.getId(), creator);

        assertThat(result.retried()).isEqualTo(1);
        assertThat(reload(facebook).getState()).isEqualTo(PostPublishTargetState.PENDING);
        assertThat(reload(tiktok).getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(reload(tiktok).getIdempotencyKey()).isEqualTo(tiktokKey);
    }

    @Test
    void retryAfterThePhotoLinksExpired_firesUnderAFreshKey() {
        WorkItem owner = post();
        PostPublishTarget tiktok = failedWithCheckpoint(owner, "tiktok",
                photoCheckpoint(OffsetDateTime.now().minusMinutes(1)));
        String keyBefore = tiktok.getIdempotencyKey();

        assertThat(service.retryFailedTargets(project.getId(), owner.getId(), creator).retried()).isEqualTo(1);

        assertThat(reload(tiktok).getState()).isEqualTo(PostPublishTargetState.PENDING);
        assertThat(reload(tiktok).getIdempotencyKey()).isNotEqualTo(keyBefore);
    }

    @ParameterizedTest
    @CsvSource(value = {
        "VIDEO_CHECKPOINT",
        "PHOTO_NO_EXPIRY",
        "NO_CHECKPOINT"
    })
    void retryOfATikTokTargetWithNothingBlockingIt_firesAsBefore(String kind) {
        WorkItem owner = post();
        String checkpoint = switch (kind) {
            case "VIDEO_CHECKPOINT" -> "{\"assetId\":\"v\",\"publishId\":\"p\",\"nextChunkIndex\":4}";
            case "PHOTO_NO_EXPIRY" -> photoCheckpoint(null);
            default -> null;
        };
        PostPublishTarget tiktok = failedWithCheckpoint(owner, "tiktok", checkpoint);

        assertThat(service.retryFailedTargets(project.getId(), owner.getId(), creator).retried()).isEqualTo(1);

        assertThat(reload(tiktok).getState()).isEqualTo(PostPublishTargetState.PENDING);
    }

    @Test
    void retryIsRefusedForAPostThatHasBeenSentBackForReview() {
        PostPublishTarget target = publishing("instagram");
        service.recordFailure(target.getId(), "boom");
        setStatus(target.getWorkItem(), "IN_REVIEW");
        String postId = target.getWorkItem().getId();

        assertThatThrownBy(() -> service.retryFailedTargets(project.getId(), postId, creator))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("nothing to retry");

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.FAILED);
    }

    @Test
    void aNonMemberIsRefusedTheRetryAndCannotTellTheProjectExists() {
        PostPublishTarget target = publishing("instagram");
        service.recordFailure(target.getId(), "boom");
        String postId = target.getWorkItem().getId();

        assertThatThrownBy(() -> service.retryFailedTargets(project.getId(), postId, outsider))
                .isInstanceOf(EntityNotFoundException.class)
                .hasMessageContaining("Project not found");

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.FAILED);
    }

    // --- [auto] A target stranded in PUBLISHING is reconciled rather than hanging forever ----------

    @Test
    void aTargetStrandedInPublishingIsReconciledToFailedWithAnUnknownOutcome() {
        PostPublishTarget target = publishing("instagram");
        backdate(target, service.strandedAfter().plusMinutes(5));

        assertThat(service.runReconciliationTick(OffsetDateTime.now())).isPositive();

        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(stored.getErrorMessage())
                .contains("outcome is unknown")
                .contains("may or may not have gone out");
        assertThat(stored.getAttempts()).isEqualTo(1);
    }

    @Test
    void aReconciledTargetIsNeverAutomaticallyReDispatched() {
        PostPublishTarget target = publishing("instagram");
        backdate(target, service.strandedAfter().plusMinutes(5));

        service.runReconciliationTick(OffsetDateTime.now());

        // FAILED, not PENDING: the row already reached the platform once, so only a human may fire it again.
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(targetRepository.findDueAppManagedTargets(OffsetDateTime.now().plusDays(1)))
                .extracting(PostPublishTarget::getId)
                .doesNotContain(target.getId());
    }

    @Test
    void reconcilingTheLastStrandedTargetRollsThePostUpToFailed() {
        PostPublishTarget target = publishing("instagram");
        backdate(target, service.strandedAfter().plusMinutes(5));

        service.runReconciliationTick(OffsetDateTime.now());

        assertThat(statusOf(target.getWorkItem())).isEqualTo("FAILED");
        assertThat(assetRepository.findAllByWorkItemId(target.getWorkItem().getId())).isEmpty();
    }

    @Test
    void aTargetStillWithinTheThresholdIsLeftPublishing() {
        PostPublishTarget target = publishing("instagram");

        assertThat(service.reconcileStrandedTarget(target.getId(),
                OffsetDateTime.now().minus(service.strandedAfter()))).isFalse();

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHING);
        assertThat(statusOf(target.getWorkItem())).isEqualTo("SCHEDULED");
    }

    @Test
    void aRealOutcomeThatLandsFirstWinsTheRaceWithTheReconciler() {
        PostPublishTarget target = publishing("instagram");
        backdate(target, service.strandedAfter().plusMinutes(5));
        service.recordSuccess(target.getId(), "media_7", "https://instagram.com/p/7/");

        assertThat(service.reconcileStrandedTarget(target.getId(),
                OffsetDateTime.now().minus(service.strandedAfter()))).isFalse();

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(reload(target).getErrorMessage()).isNull();
    }

    // --- [auto] Consuming an ActionResult directly -------------------------------------------------

    @Test
    void aSuccessfulActionResultIsReadThroughThePlatformsOwnOutputKeys() {
        PostPublishTarget facebook = publishing("facebook");
        PostPublishTarget youtube = publishing("youtube");

        service.recordOutcome(facebook.getId(), ActionResult.ok(Map.of(
                "post_id", "page_1_post_7", "permalink", "https://facebook.com/1/posts/7")));
        service.recordOutcome(youtube.getId(), ActionResult.ok(Map.of(
                "video_id", "vid_7", "permalink", "https://youtu.be/vid_7")));

        assertThat(reload(facebook).getPlatformPostId()).isEqualTo("page_1_post_7");
        assertThat(assetsOn(facebook)).singleElement()
                .satisfies(asset -> assertThat(asset.getType()).isEqualTo("facebook_post"));
        assertThat(reload(youtube).getPlatformPostId()).isEqualTo("vid_7");
        assertThat(assetsOn(youtube)).singleElement()
                .satisfies(asset -> assertThat(asset.getType()).isEqualTo("youtube_video"));
    }

    @Test
    void aFailedActionResultFailsTheTargetWithTheConnectorsMessage() {
        PostPublishTarget target = publishing("instagram");

        service.recordOutcome(target.getId(), ActionResult.error("(#100) Unsupported aspect ratio"));

        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(stored.getErrorMessage()).isEqualTo("(#100) Unsupported aspect ratio.");
    }

    @Test
    void aMissingActionResultIsTreatedAsAFailureRatherThanSilentlyIgnored() {
        PostPublishTarget target = publishing("instagram");

        service.recordOutcome(target.getId(), null);

        PostPublishTarget stored = reload(target);
        assertThat(stored.getState()).isEqualTo(PostPublishTargetState.FAILED);
        assertThat(stored.getErrorMessage()).isNotBlank();
    }

    // ---- MANUAL lane: the destination a human publishes by hand (MKT-2) ---------------------------

    /**
     * A manual target, in the state the scheduler leaves it in once its fire time has passed. Distinct from
     * {@link #target} in the two ways that define the lane: MANUAL, and no connection behind it.
     */
    private PostPublishTarget manualTarget(PostPublishTargetState state) {
        PostPublishTarget target = new PostPublishTarget();
        target.setWorkItem(post());
        target.setConnectorId(null);
        target.setConnectionId(null);
        target.setPlatform("tiktok");
        target.setPlatformAccountLabel("TikTok (manual)");
        target.setLane(PublishLane.MANUAL);
        target.setState(state);
        target.setFireTime(OffsetDateTime.now());
        target.setIdempotencyKey("pub:" + UUID.randomUUID());
        return targetRepository.saveAndFlush(target);
    }

    private boolean complete(PostPublishTarget target, String permalink, OffsetDateTime publishedAt) {
        return service.completeManualTarget(project.getId(), target.getWorkItem().getId(), target.getId(),
                permalink, publishedAt, creator);
    }

    @Test
    void aHumanCanRecordAManualTargetAsPublishedAndItLandsLikeAnyOtherSuccess() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);

        assertThat(complete(target, "https://tiktok.com/@acme/video/1", null)).isTrue();

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
        assertThat(reload(target).getPermalink()).isEqualTo("https://tiktok.com/@acme/video/1");
        // The link is where the platform's id comes from, so the metrics feed can read this post too.
        assertThat(reload(target).getPlatformPostId()).isEqualTo("1");
        // The point of the lane is that a manual publish is not a second class of result: it records the
        // same typed destination Asset an API publish does, which is what puts it in the Asset library and
        // makes the link findable outside the Post.
        assertThat(assetsOn(target)).extracting(Asset::getRef)
                .contains("https://tiktok.com/@acme/video/1");
    }

    @Test
    void recordingAManualPublishRollsThePostUpToItsPublishedStatus() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);

        complete(target, "https://tiktok.com/@acme/video/1", null);

        assertThat(workItemRepository.findById(target.getWorkItem().getId()).orElseThrow()
                .getCurrentStatus()).isEqualTo("PUBLISHED");
    }

    @Test
    void aPostWaitingOnAHumanDoesNotRollUpAsFailed() {
        // AWAITING_MANUAL counts as in-flight. If it did not, a Post would be reported as having failed to
        // publish the moment its manual target came due — before anyone had a chance to post it.
        WorkItem owner = post();
        PostPublishTarget automated = target(owner, "instagram", PostPublishTargetState.PUBLISHING, "@acme");
        PostPublishTarget manual = new PostPublishTarget();
        manual.setWorkItem(owner);
        manual.setPlatform("tiktok");
        manual.setLane(PublishLane.MANUAL);
        manual.setState(PostPublishTargetState.AWAITING_MANUAL);
        manual.setFireTime(OffsetDateTime.now());
        manual.setIdempotencyKey("pub:" + UUID.randomUUID());
        targetRepository.saveAndFlush(manual);

        service.recordSuccess(automated.getId(), "ig-1", "https://instagram.com/p/1");

        assertThat(workItemRepository.findById(owner.getId()).orElseThrow().getCurrentStatus())
                .isEqualTo("SCHEDULED");

        // ...and completing the manual one is what finally settles it.
        complete(manual, "https://tiktok.com/@acme/video/1", null);
        assertThat(workItemRepository.findById(owner.getId()).orElseThrow().getCurrentStatus())
                .isEqualTo("PUBLISHED");
    }

    @Test
    void anAutomatedTargetCannotBeDeclaredPublishedByHand() {
        // The refusal that keeps the lane honest. An APP_MANAGED target has a poller that will publish it
        // and report the real outcome; letting a human mark it published would strand a post still queued
        // to go out, with nothing left watching it.
        PostPublishTarget automated = target("instagram", PostPublishTargetState.PENDING, "@acme");

        assertThatThrownBy(() -> complete(automated, "https://instagram.com/p/1", null))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("publishes automatically");

        assertThat(reload(automated).getState()).isEqualTo(PostPublishTargetState.PENDING);
    }

    @Test
    void aManualPublishWithoutALinkIsRefused() {
        // The permalink is the entire record that this destination went out — there is no platform to ask.
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);

        assertThatThrownBy(() -> complete(target, "   ", null))
                .isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> complete(target, null, null))
                .isInstanceOf(BusinessException.class);

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.AWAITING_MANUAL);
    }

    @Test
    void aRevokedManualTargetCannotBeMarkedPublished() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.REVOKED);

        assertThatThrownBy(() -> complete(target, "https://tiktok.com/@acme/video/1", null))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("taken back down");
    }

    @Test
    void recordingTheSameManualPublishTwiceChangesNothingAndRecordsOneAsset() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);
        String link = "https://tiktok.com/@acme/video/1";

        assertThat(complete(target, link, null)).isTrue();
        assertThat(complete(target, link, null)).isFalse();

        assertThat(assetsOn(target)).filteredOn(asset -> link.equals(asset.getRef())).hasSize(1);
    }

    @Test
    void recordingTheSameLinkAgainFillsInAnIdTheRowNeverHad() {
        // Rows recorded before ids were read out of links have a link and no id, and the metrics feed
        // only queries rows with an id. Recording the same link again is the repair, and nothing else moves.
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);
        String link = "https://www.tiktok.com/@rexipe2/video/7684131367378095374";
        assertThat(complete(target, link, null)).isTrue();
        PostPublishTarget stored = reload(target);
        stored.setPlatformPostId(null);
        targetRepository.save(stored);

        assertThat(complete(target, link, null)).isFalse();

        assertThat(reload(target).getPlatformPostId()).isEqualTo("7684131367378095374");
        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.PUBLISHED);
    }

    @Test
    void aConnectedAccountsInboxPostCanBeRecordedAgainToTakeItsId() {
        // The inbox fallback parks a connected TikTok account's row as AWAITING_MANUAL; once a person
        // finished it, a repeat record must still be allowed, or a row without an id could never get one.
        PostPublishTarget target = target(post(), "tiktok", PostPublishTargetState.AWAITING_MANUAL, "Rexipe");
        String link = "https://www.tiktok.com/@rexipe2/video/7684131367378095374";
        assertThat(complete(target, link, null)).isTrue();
        PostPublishTarget stored = reload(target);
        stored.setPlatformPostId(null);
        targetRepository.save(stored);

        assertThat(complete(target, link, null)).isFalse();

        assertThat(reload(target).getPlatformPostId()).isEqualTo("7684131367378095374");
    }

    @Test
    void aSecondCallCannotRewriteWhenThePostWentOut() {
        // Re-stamping on a duplicate would let a double-clicked button quietly move the recorded time.
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);
        OffsetDateTime actuallyPublished = OffsetDateTime.now().minusHours(3);

        complete(target, "https://tiktok.com/@acme/video/1", actuallyPublished);
        OffsetDateTime recorded = reload(target).getFireTime();

        complete(target, "https://tiktok.com/@acme/video/1", OffsetDateTime.now());

        assertThat(reload(target).getFireTime()).isEqualTo(recorded);
    }

    @Test
    void theRecordedTimeIsWhenItActuallyWentOutNotWhenItWasScheduled() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);
        OffsetDateTime actuallyPublished = OffsetDateTime.now().minusHours(3);

        complete(target, "https://tiktok.com/@acme/video/1", actuallyPublished);

        assertThat(reload(target).getFireTime()).isCloseTo(actuallyPublished, within(Duration.ofSeconds(1)));
    }

    @Test
    void aNonMemberCannotRecordAManualPublish() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);

        assertThatThrownBy(() -> service.completeManualTarget(project.getId(),
                target.getWorkItem().getId(), target.getId(), "https://tiktok.com/@a/1", null, outsider))
                .isInstanceOf(EntityNotFoundException.class);

        assertThat(reload(target).getState()).isEqualTo(PostPublishTargetState.AWAITING_MANUAL);
    }

    @Test
    void aTargetBelongingToAnotherPostCannotBeCompletedThroughThisOne() {
        PostPublishTarget target = manualTarget(PostPublishTargetState.AWAITING_MANUAL);
        WorkItem otherPost = post();

        assertThatThrownBy(() -> service.completeManualTarget(project.getId(), otherPost.getId(),
                target.getId(), "https://tiktok.com/@a/1", null, creator))
                .isInstanceOf(EntityNotFoundException.class);
    }

}
