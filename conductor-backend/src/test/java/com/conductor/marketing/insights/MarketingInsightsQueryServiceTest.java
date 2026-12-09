package com.conductor.marketing.insights;

import com.conductor.creative.CreativePerformanceService;
import com.conductor.entity.PostPublishTarget;
import com.conductor.entity.PostPublishTargetMetric;
import com.conductor.entity.PostPublishTargetState;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.exception.BusinessException;
import com.conductor.repository.PostPublishTargetMetricRepository;
import com.conductor.repository.PostPublishTargetRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.ProjectSecurityService;
import com.conductor.service.publish.PublishPlatformRegistry;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class MarketingInsightsQueryServiceTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-09-16T18:00:00Z");
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ProjectSecurityService security;
    private PostPublishTargetRepository targetRepository;
    private PostPublishTargetMetricRepository metricRepository;
    private WorkItemRepository workItemRepository;
    private CreativePerformanceService performanceService;
    private MarketingInsightsQueryService service;
    private User caller;
    private Project project;

    @BeforeEach
    void setUp() {
        security = mock(ProjectSecurityService.class);
        targetRepository = mock(PostPublishTargetRepository.class);
        metricRepository = mock(PostPublishTargetMetricRepository.class);
        workItemRepository = mock(WorkItemRepository.class);
        performanceService = mock(CreativePerformanceService.class);
        
        service = new MarketingInsightsQueryService(security, targetRepository, metricRepository, workItemRepository,
                new PublishPlatformRegistry(), performanceService,
                emptyAttribution(), emptyEvidence());
        caller = new User();
        caller.setId("u-1");
        when(security.isProjectMember("proj-1", "u-1")).thenReturn(true);

        project = new Project();
        project.setId("proj-1");
        project.setKey("MK");

        // No null-fireTime targets and no snapshots unless a test says otherwise.
        when(targetRepository.findPublishedWithoutFireTime(anyString(), any())).thenReturn(List.of());
        when(metricRepository.findAllByTargetIdInOrderByTargetIdAscObservedAtAsc(anyList())).thenReturn(List.of());
    }

    private WorkItem post(String id, String title, int sequence, String caption) {
        WorkItem post = new WorkItem();
        post.setId(id);
        post.setProject(project);
        post.setTitle(title);
        post.setSequenceNumber(sequence);
        post.setDescription(caption);
        post.setWorkflow("MARKETING");
        return post;
    }

    private PostPublishTarget target(String id, WorkItem post, String platform, OffsetDateTime fireTime, String format) {
        PostPublishTarget t = new PostPublishTarget();
        t.setId(id);
        t.setWorkItem(post);
        t.setPlatform(platform);
        t.setState(PostPublishTargetState.PUBLISHED);
        t.setFireTime(fireTime);
        t.setFormat(format);
        t.setPlatformAccountLabel(platform + "-account");
        t.setPermalink("https://" + platform + "/" + id);
        return t;
    }

    private PostPublishTargetMetric metric(String targetId, String platform, OffsetDateTime observedAt, Long views,
                                           Long likes, Long comments, Long shares, Long saves) {
        return metric(targetId, platform, observedAt, views, likes, comments, shares, saves, null);
    }

    private PostPublishTargetMetric metric(String targetId, String platform, OffsetDateTime observedAt, Long views,
                                           Long likes, Long comments, Long shares, Long saves, Double avgViewPct) {
        PostPublishTargetMetric m = new PostPublishTargetMetric();
        m.setId("m-" + targetId + "-" + observedAt);
        m.setTargetId(targetId);
        m.setWorkItemId(targetId + "-item");
        m.setProjectId("proj-1");
        m.setPlatform(platform);
        m.setPeriodKey(observedAt.toString());
        m.setObservedAt(observedAt);
        m.setViews(views);
        m.setLikes(likes);
        m.setComments(comments);
        m.setShares(shares);
        m.setSaves(saves);
        if (avgViewPct != null) {
            JsonNode extra = MAPPER.createObjectNode().put("avg_view_pct", avgViewPct);
            m.setExtra(extra);
        }
        return m;
    }

    private void givenPopulation(String platformFilter, List<PostPublishTarget> targets,
                                 List<PostPublishTargetMetric> latest) {
        when(targetRepository.findPublishedByFireTimeWindow(eq("proj-1"), eq(platformFilter), any(), any()))
                .thenReturn(targets);
        List<String> ids = targets.stream().map(PostPublishTarget::getId).toList();
        when(metricRepository.findLatestAvailableForTargets(eq(ids))).thenReturn(latest);
    }

    @Test
    void totalsSumTheLatestSnapshotPerDestinationAndComputeEngagementRate() {
        WorkItem postA = post("post-a", "Launch", 1, "Come see our launch!  It is great.");
        WorkItem postB = post("post-b", "Recap", 2, "Recap of the week");
        PostPublishTarget fb = target("t-fb", postA, "facebook", NOW.minusDays(1), "FEED");
        PostPublishTarget ig = target("t-ig", postB, "instagram", NOW.minusDays(2), "REEL");

        givenPopulation(null, List.of(fb, ig), List.of(
                metric("t-fb", "facebook", NOW.minusDays(1), 100L, 10L, 2L, 1L, 0L),
                metric("t-ig", "instagram", NOW.minusDays(2), 200L, 20L, 0L, 0L, 5L)));
        when(targetRepository.findPublishedByFireTimeWindow(eq("proj-1"), eq(null), any(), any()))
                .thenReturn(List.of(fb, ig))
                // second call is for the previous window — nothing happened before it
                .thenReturn(List.of());
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA, postB));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("30d"),
                null, NOW);

        assertThat(insights.window().days()).isEqualTo(30);
        assertThat(insights.totals().posts()).isEqualTo(2);
        assertThat(insights.totals().views()).isEqualTo(300L);
        assertThat(insights.totals().likes()).isEqualTo(30L);
        assertThat(insights.totals().engagementRate()).isCloseTo(38.0 / 300, within(0.0001));
        assertThat(insights.totals().medianViews()).isEqualTo(150L);

        assertThat(insights.byPlatform()).extracting(MarketingInsightsQueryService.Group::key)
                .containsExactly("facebook", "instagram");
        assertThat(insights.byPlatform().get(0).label()).isEqualTo("Facebook");

        assertThat(insights.topPosts()).extracting(MarketingInsightsQueryService.Post::targetId)
                .containsExactly("t-fb", "t-ig");
        assertThat(insights.topPosts().get(0).captionExcerpt()).isEqualTo("Come see our launch! It is great.");
        assertThat(insights.topPosts().get(0).displayId()).isEqualTo("MK-1");
        assertThat(insights.topPosts().get(0).workflowSlug()).isEqualTo("MARKETING");

        // Fewer than ten destinations reported, so bottomPosts stays empty.
        assertThat(insights.bottomPosts()).isEmpty();
    }

    @Test
    void aWorkItemWithNoWorkflowFallsBackToTheLegacyDefault() {
        WorkItem postA = post("post-a", "Legacy post", 1, "caption");
        postA.setWorkflow(null);
        PostPublishTarget fb = target("t-fb", postA, "facebook", NOW.minusHours(1), "FEED");

        givenPopulation(null, List.of(fb), List.of(
                metric("t-fb", "facebook", NOW.minusHours(1), 100L, 10L, 0L, 0L, 0L)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("7d"),
                null, NOW);

        assertThat(insights.topPosts().get(0).workflowSlug()).isEqualTo("ENGINEERING");
    }

    @Test
    void nullCountersAreZeroInSumsAndAGroupWithNoViewsHasNoEngagementRateOrMedian() {
        WorkItem postA = post("post-a", "No views yet", 1, null);
        PostPublishTarget target = target("t-1", postA, "tiktok", NOW.minusHours(3), "FEED");

        givenPopulation(null, List.of(target), List.of(
                metric("t-1", "tiktok", NOW.minusHours(3), 0L, null, null, null, null)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("7d"),
                null, NOW);

        assertThat(insights.totals().posts()).isEqualTo(1);
        assertThat(insights.totals().views()).isZero();
        assertThat(insights.totals().likes()).isZero();
        assertThat(insights.totals().engagementRate()).isNull();
        assertThat(insights.totals().medianViews()).isNull();
        // views < 1, so it never enters the top/bottom rankings.
        assertThat(insights.topPosts()).isEmpty();
    }

    @Test
    void aDestinationThatReportedNoViewsStaysOutOfTheRateAndTheMedianButKeepsItsCounters() {
        WorkItem postA = post("post-a", "Photo", 1, null);
        WorkItem postB = post("post-b", "Reel", 2, null);
        WorkItem postC = post("post-c", "Reel 2", 3, null);
        PostPublishTarget noViews = target("t-fb", postA, "facebook", NOW.minusHours(1), "FEED");
        PostPublishTarget igA = target("t-ig-a", postB, "instagram", NOW.minusHours(2), "FEED");
        PostPublishTarget igB = target("t-ig-b", postC, "instagram", NOW.minusHours(3), "FEED");

        givenPopulation(null, List.of(noViews, igA, igB), List.of(
                metric("t-fb", "facebook", NOW.minusHours(1), null, 400L, 0L, 0L, null),
                metric("t-ig-a", "instagram", NOW.minusHours(2), 3000L, 30L, 0L, 0L, 0L),
                metric("t-ig-b", "instagram", NOW.minusHours(3), 5000L, 20L, 0L, 0L, 0L)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA, postB, postC));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("7d"),
                null, NOW);

        MarketingInsightsQueryService.Group feed = insights.byFormat().get(0);
        assertThat(feed.posts()).isEqualTo(3);
        assertThat(feed.likes()).isEqualTo(450L);
        assertThat(feed.views()).isEqualTo(8000L);
        // 50 engagements on the 8,000 reported views, not 450 / 8,000.
        assertThat(feed.engagementRate()).isCloseTo(50.0 / 8000, within(0.0001));
        // The median of 3K and 5K, not of 0, 3K and 5K.
        assertThat(feed.medianViews()).isEqualTo(4000L);

        MarketingInsightsQueryService.Group facebook = insights.byPlatform().stream()
                .filter(g -> g.key().equals("facebook")).findFirst().orElseThrow();
        assertThat(facebook.likes()).isEqualTo(400L);
        assertThat(facebook.engagementRate()).isNull();
        assertThat(facebook.medianViews()).isNull();
    }

    @Test
    void aDestinationWithNoSnapshotYetIsExcludedFromGroupsButCountedInCoverage() {
        WorkItem postA = post("post-a", "Reported", 1, "caption");
        WorkItem postB = post("post-b", "Not reported yet", 2, "caption");
        PostPublishTarget reported = target("t-1", postA, "instagram", NOW.minusHours(1), "FEED");
        PostPublishTarget notReported = target("t-2", postB, "instagram", NOW.minusHours(2), "FEED");

        when(targetRepository.findPublishedByFireTimeWindow(eq("proj-1"), eq(null), any(), any()))
                .thenReturn(List.of(reported, notReported));
        when(metricRepository.findLatestAvailableForTargets(any())).thenReturn(List.of(
                metric("t-1", "instagram", NOW.minusHours(1), 50L, 5L, 0L, 0L, 0L)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("7d"),
                null, NOW);

        assertThat(insights.totals().posts()).isEqualTo(1);
        assertThat(insights.coverage().platforms()).containsExactly("instagram");
        assertThat(insights.coverage().notes()).contains("Instagram reported no views for 1 of 2 destinations.");
    }

    @Test
    void aPlatformThatNeverReportsAMetricGetsACoverageNote() {
        WorkItem postA = post("post-a", "Feed post", 1, "caption");
        PostPublishTarget fb = target("t-fb", postA, "facebook", NOW.minusHours(1), "FEED");

        givenPopulation(null, List.of(fb), List.of(
                metric("t-fb", "facebook", NOW.minusHours(1), 100L, 10L, 2L, 1L, null)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("7d"),
                null, NOW);

        assertThat(insights.coverage().notes()).contains("Facebook does not report saves.");
    }

    @Test
    void hourAndWeekdayGroupsBucketByTheUtcFireTime() {
        WorkItem postA = post("post-a", "Morning", 1, "caption");
        WorkItem postB = post("post-b", "Evening", 2, "caption");
        OffsetDateTime monday9am = OffsetDateTime.parse("2026-09-14T09:00:00Z");
        OffsetDateTime tuesday5pm = OffsetDateTime.parse("2026-09-15T17:00:00Z");
        PostPublishTarget a = target("t-a", postA, "facebook", monday9am, "FEED");
        PostPublishTarget b = target("t-b", postB, "facebook", tuesday5pm, "FEED");

        givenPopulation(null, List.of(a, b), List.of(
                metric("t-a", "facebook", monday9am, 10L, 1L, 0L, 0L, 0L),
                metric("t-b", "facebook", tuesday5pm, 20L, 2L, 0L, 0L, 0L)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA, postB));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("30d"),
                null, NOW);

        assertThat(insights.byHour()).extracting(MarketingInsightsQueryService.Group::key).containsExactly("9", "17");
        assertThat(insights.byWeekday()).extracting(MarketingInsightsQueryService.Group::key)
                .containsExactly("MONDAY", "TUESDAY");
    }

    @Test
    void topAndBottomPostsSplitAtTenReportedDestinations() {
        List<PostPublishTarget> targets = new ArrayList<>();
        List<PostPublishTargetMetric> metrics = new ArrayList<>();
        List<WorkItem> posts = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            WorkItem p = post("post-" + i, "Post " + i, i, "caption " + i);
            posts.add(p);
            PostPublishTarget t = target("t-" + i, p, "facebook", NOW.minusHours(i + 1), "FEED");
            targets.add(t);
            // engagement rate increases with i: likes = i, views fixed at 100
            metrics.add(metric("t-" + i, "facebook", NOW.minusHours(i + 1), 100L, (long) i, 0L, 0L, 0L));
        }
        givenPopulation(null, targets, metrics);
        when(workItemRepository.findAllById(any())).thenReturn(posts);

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("30d"),
                null, NOW);

        assertThat(insights.topPosts()).hasSize(10);
        assertThat(insights.topPosts().get(0).targetId()).isEqualTo("t-9");
        assertThat(insights.bottomPosts()).hasSize(5);
        assertThat(insights.bottomPosts().get(0).targetId()).isEqualTo("t-0");
    }

    @Test
    void moversCompareTheCurrentWindowWithTheEqualLengthWindowBeforeIt() {
        WorkItem postA = post("post-a", "Current", 1, "caption");
        WorkItem postB = post("post-b", "Previous", 2, "caption");
        PostPublishTarget current = target("t-cur", postA, "facebook", NOW.minusDays(1), "FEED");
        PostPublishTarget previous = target("t-prev", postB, "facebook", NOW.minusDays(9), "FEED");

        when(targetRepository.findPublishedByFireTimeWindow(eq("proj-1"), eq(null), any(), any()))
                .thenReturn(List.of(current))
                .thenReturn(List.of(previous));
        when(metricRepository.findLatestAvailableForTargets(eq(List.of("t-cur"))))
                .thenReturn(List.of(metric("t-cur", "facebook", NOW.minusDays(1), 200L, 20L, 0L, 0L, 0L)));
        when(metricRepository.findLatestAvailableForTargets(eq(List.of("t-prev"))))
                .thenReturn(List.of(metric("t-prev", "facebook", NOW.minusDays(9), 100L, 10L, 0L, 0L, 0L)));
        when(workItemRepository.findAllById(any())).thenReturn(List.of(postA, postB));

        MarketingInsightsQueryService.Insights insights = service.compute("proj-1", InsightsWindowSpec.parse("7d"),
                null, NOW);

        MarketingInsightsQueryService.Mover viewsMover = insights.movers().stream()
                .filter(m -> m.metric().equals("views")).findFirst().orElseThrow();
        assertThat(viewsMover.current()).isEqualTo(200.0);
        assertThat(viewsMover.previous()).isEqualTo(100.0);
        assertThat(viewsMover.deltaPct()).isCloseTo(100.0, within(0.0001));
    }

    @Test
    void anUnknownWindowIsRejected() {
        assertThatThrownBy(() -> service.compute("proj-1", "45d", null, caller))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    void anUnknownPlatformIsRejected() {
        when(targetRepository.findPublishedByFireTimeWindow(anyString(), any(), any(), any())).thenReturn(List.of());
        assertThatThrownBy(() -> service.compute("proj-1", "30d", "myspace", caller))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    void aNonMemberSeesNothing() {
        User stranger = new User();
        stranger.setId("u-2");
        assertThatThrownBy(() -> service.compute("proj-1", "30d", null, stranger))
                .isInstanceOf(jakarta.persistence.EntityNotFoundException.class);
    }

    private static com.conductor.creative.CreativeTagAttribution emptyAttribution() {
        com.conductor.creative.CreativeTagAttribution tags = mock(com.conductor.creative.CreativeTagAttribution.class);
        when(tags.attribution(anyString(), any())).thenReturn(
                new com.conductor.creative.CreativeTagAttribution.Attribution(List.of(), java.util.Map.of(), java.util.Map.of()));
        return tags;
    }

    private static PostBaselineService emptyEvidence() {
        PostBaselineService baselines = mock(PostBaselineService.class);
        when(baselines.baselines(anyString(), any())).thenReturn(PostBaselineService.Baselines.empty(NOW));
        return baselines;
    }

    @Test
    void computeBuildsTheEvidenceAndTheTagMapOnceAndSharesThemWithTheTopCreatives() {
        com.conductor.creative.CreativeTagAttribution tags = emptyAttribution();
        PostBaselineService baselines = mock(PostBaselineService.class);
        PostBaselineService.Baselines evidence = PostBaselineService.Baselines.empty(NOW);
        when(baselines.baselines(anyString(), any())).thenReturn(evidence);
        MarketingInsightsQueryService once = new MarketingInsightsQueryService(security, targetRepository,
                metricRepository, workItemRepository, new PublishPlatformRegistry(), performanceService, tags, baselines);

        MarketingInsightsQueryService.Insights insights = once.compute("proj-1", InsightsWindowSpec.parse("7d"), null, null, true, NOW);

        org.mockito.Mockito.verify(baselines, org.mockito.Mockito.times(1)).baselines(anyString(), any());
        // One attribution resolution (Creatives, their destinations, their tags) shared with the top Creatives.
        org.mockito.Mockito.verify(tags, org.mockito.Mockito.times(1)).attribution(anyString(), any());
        org.mockito.Mockito.verify(performanceService).topCreatives(anyString(), any(), any(), anyInt(), any(),
                org.mockito.ArgumentMatchers.notNull(), org.mockito.ArgumentMatchers.same(evidence));
        // byTag ignores the 7d window: it reports the fixed 90-day one.
        assertThat(insights.byTagWindow().days()).isEqualTo(90);
        assertThat(insights.window().days()).isEqualTo(7);
        assertThat(insights.byTag()).isEmpty();
        assertThat(insights.playbookEffect().withLessons().posts()).isZero();
    }

    @Test
    void withoutTagsNeitherTheBaselineNorTheTagAttributionIsEverTouched() {
        com.conductor.creative.CreativeTagAttribution tags = mock(com.conductor.creative.CreativeTagAttribution.class);
        PostBaselineService baselines = mock(PostBaselineService.class);
        MarketingInsightsQueryService plain = new MarketingInsightsQueryService(security, targetRepository,
                metricRepository, workItemRepository, new PublishPlatformRegistry(), performanceService, tags, baselines);

        MarketingInsightsQueryService.Insights insights = plain.compute("proj-1", InsightsWindowSpec.parse("30d"), "tiktok", NOW);

        org.mockito.Mockito.verifyNoInteractions(baselines, tags);
        // The top Creatives take the old path: nothing pre-resolved, no baselines, no kit.
        org.mockito.Mockito.verify(performanceService).topCreatives(anyString(), any(), any(), anyInt(),
                org.mockito.ArgumentMatchers.isNull(), org.mockito.ArgumentMatchers.isNull(), org.mockito.ArgumentMatchers.isNull());
        assertThat(insights.byTag()).isNull();
        assertThat(insights.byTagWindow()).isNull();
        assertThat(insights.playbookEffect()).isNull();
    }

    // ---- audience ------------------------------------------------------------------------------

    private PostPublishTargetMetric withAudience(PostPublishTargetMetric m, String json) {
        try {
            m.setExtra(MAPPER.readTree("{\"audience\":" + json + "}"));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        return m;
    }

    private MarketingInsightsQueryService.Insights audienceInsights(String platformFilter, String platform,
                                                                      List<PostPublishTargetMetric> latest,
                                                                      List<PostPublishTargetMetric> audience) {
        List<PostPublishTarget> targets = new ArrayList<>();
        int i = 0;
        for (PostPublishTargetMetric m : latest) {
            targets.add(target(m.getTargetId(), post("p" + i, "T" + i, ++i, "c"), platform, NOW.minusDays(1), "FEED"));
        }
        givenPopulation(platformFilter, targets, latest);
        when(targetRepository.findPublishedByFireTimeWindow(eq("proj-1"), eq(platformFilter), any(), any()))
                .thenReturn(targets).thenReturn(List.of());
        when(workItemRepository.findAllById(any())).thenReturn(List.of());
        when(metricRepository.findLatestWithAudienceForTargets(anyList())).thenReturn(audience);
        return service.compute("proj-1", InsightsWindowSpec.parse("30d"), platformFilter, NOW);
    }

    @Test
    void audienceWeightsEachVideosSplitByItsViewsAndNormalisesToOneHundred() {
        PostPublishTargetMetric a = metric("t-a", "youtube", NOW.minusDays(1), 300L, 0L, 0L, 0L, 0L);
        PostPublishTargetMetric b = metric("t-b", "youtube", NOW.minusDays(1), 100L, 0L, 0L, 0L, 0L);
        withAudience(a, "{\"ageGender\":[{\"ageGroup\":\"age25-34\",\"gender\":\"female\",\"pct\":100}],"
                + "\"countries\":[{\"country\":\"US\",\"views\":200},{\"country\":\"GB\",\"views\":50}]}");
        withAudience(b, "{\"ageGender\":[{\"ageGroup\":\"age18-24\",\"gender\":\"male\",\"pct\":100}],"
                + "\"countries\":[{\"country\":\"US\",\"views\":10},{\"country\":\"DE\",\"views\":40}]}");

        MarketingInsightsQueryService.Audience audience =
                audienceInsights(null, "youtube", List.of(a, b), List.of(a, b)).audience();

        assertThat(audience.postsWithAudience()).isEqualTo(2);
        assertThat(audience.platforms()).containsExactly("youtube");
        assertThat(audience.countries()).extracting(MarketingInsightsQueryService.AudienceCountry::country)
                .containsExactly("US", "GB", "DE");
        assertThat(audience.countries().get(0).views()).isEqualTo(210L);
        assertThat(audience.ageBands()).extracting(MarketingInsightsQueryService.AudienceShare::key)
                .containsExactly("age18-24", "age25-34");
        assertThat(audience.ageBands().get(0).pct()).isCloseTo(25.0, within(0.001));
        assertThat(audience.ageBands().get(1).pct()).isCloseTo(75.0, within(0.001));
        assertThat(audience.genders().get(0).key()).isEqualTo("female");
        assertThat(audience.genders().stream().mapToDouble(MarketingInsightsQueryService.AudienceShare::pct).sum())
                .isCloseTo(100.0, within(0.001));
    }

    @Test
    void audienceDropsZeroViewCountriesZeroPercentBandsAndVideosWithoutViews() {
        PostPublishTargetMetric a = metric("t-a", "youtube", NOW.minusDays(1), 100L, 0L, 0L, 0L, 0L);
        PostPublishTargetMetric noViews = metric("t-b", "youtube", NOW.minusDays(1), 0L, 0L, 0L, 0L, 0L);
        withAudience(a, "{\"ageGender\":[{\"ageGroup\":\"age25-34\",\"gender\":\"female\",\"pct\":100},"
                + "{\"ageGroup\":\"age35-44\",\"gender\":\"male\",\"pct\":0}],"
                + "\"countries\":[{\"country\":\"US\",\"views\":5},{\"country\":\"FR\",\"views\":0}]}");
        withAudience(noViews, "{\"ageGender\":[{\"ageGroup\":\"age65-\",\"gender\":\"male\",\"pct\":100}],"
                + "\"countries\":[{\"country\":\"JP\",\"views\":0}]}");

        MarketingInsightsQueryService.Audience audience =
                audienceInsights(null, "youtube", List.of(a, noViews), List.of(a, noViews)).audience();

        assertThat(audience.postsWithAudience()).isEqualTo(1);
        assertThat(audience.countries()).extracting(MarketingInsightsQueryService.AudienceCountry::country)
                .containsExactly("US");
        assertThat(audience.ageBands()).extracting(MarketingInsightsQueryService.AudienceShare::key)
                .containsExactly("age25-34");
        assertThat(audience.genders()).extracting(MarketingInsightsQueryService.AudienceShare::key)
                .containsExactly("female");
    }

    @Test
    void audienceKeepsCountriesButLeavesDemographicsEmptyWhenNoVideoHasAgeGender() {
        PostPublishTargetMetric a = metric("t-a", "youtube", NOW.minusDays(1), 100L, 0L, 0L, 0L, 0L);
        withAudience(a, "{\"ageGender\":[],\"countries\":[{\"country\":\"US\",\"views\":5}]}");

        MarketingInsightsQueryService.Audience audience =
                audienceInsights(null, "youtube", List.of(a), List.of(a)).audience();

        assertThat(audience.countries()).hasSize(1);
        assertThat(audience.ageBands()).isEmpty();
        assertThat(audience.genders()).isEmpty();
    }

    @Test
    void audienceIsNullWhenNothingIsLeft() {
        PostPublishTargetMetric a = metric("t-a", "youtube", NOW.minusDays(1), 100L, 0L, 0L, 0L, 0L);
        PostPublishTargetMetric zero = withAudience(
                metric("t-b", "youtube", NOW.minusDays(1), 100L, 0L, 0L, 0L, 0L),
                "{\"ageGender\":[],\"countries\":[{\"country\":\"US\",\"views\":0}]}");

        assertThat(audienceInsights(null, "youtube", List.of(a), List.of()).audience()).isNull();
        assertThat(audienceInsights(null, "youtube", List.of(zero), List.of(zero)).audience()).isNull();
    }

    @Test
    void audienceIsNullForAPlatformWithNoAudienceData() {
        PostPublishTargetMetric ig = metric("t-ig", "instagram", NOW.minusDays(1), 100L, 0L, 0L, 0L, 0L);

        assertThat(audienceInsights("instagram", "instagram", List.of(ig), List.of()).audience()).isNull();
        // No YouTube destination in the window: the audience JSON is never read.
        verify(metricRepository, never()).findLatestWithAudienceForTargets(anyList());
    }
}
