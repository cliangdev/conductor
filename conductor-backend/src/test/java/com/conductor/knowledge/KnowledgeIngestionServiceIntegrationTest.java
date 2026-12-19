package com.conductor.knowledge;

import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.knowledge.domain.KnowledgeDomainRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * DB-backed test for {@link KnowledgeIngestionService}: the {@code (project_id, dedup_key)} unique
 * constraint drives claim-or-load idempotency -- a repeat submission (same derived or caller-supplied
 * dedup key) must return DUPLICATE against the original row, never insert a second one.
 *
 * <p>Deliberately NOT {@code @Transactional}: {@code KnowledgeIngestionService#submit} inserts via a
 * {@code REQUIRES_NEW} nested transaction (claim-or-load, mirroring {@code ActionInvocationService}),
 * which would suspend and be unable to see this test's setup data (the project row) if it were still
 * sitting uncommitted in an outer test transaction. Isolation instead comes from each test using its
 * own random project id, per {@code docs/testing-guidelines.md}'s shared-database contract.
 */
class KnowledgeIngestionServiceIntegrationTest extends AbstractNoneWebIntegrationTest {

    @Autowired
    private KnowledgeIngestionService ingestionService;
    @Autowired
    private KnowledgeSourceRepository sourceRepository;
    @Autowired
    private KnowledgeDomainRepository domainRepository;
    @Autowired
    private ProjectRepository projectRepository;
    @Autowired
    private UserRepository userRepository;

    private String projectId;

    @BeforeEach
    void setUp() {
        User user = new User();
        user.setFirebaseUid("test-uid-" + UUID.randomUUID());
        user.setEmail("test-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);

        Project project = new Project();
        project.setName("Ingestion Test Project");
        project.setKey("IN" + String.valueOf(UUID.randomUUID()).substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
    }

    @Test
    void repeatSubmissionWithDerivedDedupKeyReturnsDuplicate() {
        OffsetDateTime occurredAt = OffsetDateTime.now();
        KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "slack-message", "slack://C1/p1",
                "A message", "text/plain", "hello world", occurredAt, null, null, null, null);

        SourceReceipt first = ingestionService.submit(submission);
        SourceReceipt second = ingestionService.submit(submission);

        assertThat(first.status()).isEqualTo(SourceReceipt.Status.ACCEPTED);
        assertThat(second.status()).isEqualTo(SourceReceipt.Status.DUPLICATE);
        assertThat(second.sourceId()).isEqualTo(first.sourceId());
        assertThat(sourceRepository.findByProjectIdAndIdIn(projectId, List.of(first.sourceId()))).hasSize(1);
    }

    @Test
    void repeatSubmissionWithExplicitDedupKeyReturnsDuplicate() {
        KnowledgeSubmission submissionA = new KnowledgeSubmission(projectId, "github-pr", "github://org/repo/pull/1",
                "PR opened", "text/plain", "payload A", null, "explicit-key", null, null, null);
        KnowledgeSubmission submissionB = new KnowledgeSubmission(projectId, "github-pr", "github://org/repo/pull/1",
                "PR updated", "text/plain", "payload B", null, "explicit-key", null, null, null);

        SourceReceipt first = ingestionService.submit(submissionA);
        SourceReceipt second = ingestionService.submit(submissionB);

        assertThat(first.status()).isEqualTo(SourceReceipt.Status.ACCEPTED);
        assertThat(second.status()).isEqualTo(SourceReceipt.Status.DUPLICATE);
        assertThat(second.sourceId()).isEqualTo(first.sourceId());
    }

    @Test
    void distinctSubmissionsGetDistinctRows() {
        KnowledgeSubmission a = new KnowledgeSubmission(projectId, "slack-message", "slack://C1/p1",
                null, "text/plain", "first", OffsetDateTime.now(), null, null, null, null);
        KnowledgeSubmission b = new KnowledgeSubmission(projectId, "slack-message", "slack://C1/p2",
                null, "text/plain", "second", OffsetDateTime.now(), null, null, null, null);

        SourceReceipt first = ingestionService.submit(a);
        SourceReceipt second = ingestionService.submit(b);

        assertThat(first.status()).isEqualTo(SourceReceipt.Status.ACCEPTED);
        assertThat(second.status()).isEqualTo(SourceReceipt.Status.ACCEPTED);
        assertThat(second.sourceId()).isNotEqualTo(first.sourceId());
    }

    @Test
    void listSourcesReturnsPendingSourcesForProject() {
        KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "manual-note", "note://1",
                "A note", "text/plain", "some content", null, null, null, null, null);
        SourceReceipt receipt = ingestionService.submit(submission);

        List<KnowledgeSourceView> pending = ingestionService.listSources(projectId, KnowledgeSourceStatus.PENDING, null);

        assertThat(pending).extracting(KnowledgeSourceView::id).contains(receipt.sourceId());
        assertThat(pending.stream().filter(v -> v.id().equals(receipt.sourceId())).findFirst().orElseThrow().payload())
                .isEqualTo("some content");
    }

    @Test
    void listSourcesWithLimitReturnsOldestFirstAndCapsTheResult() {
        List<String> ids = new java.util.ArrayList<>();
        for (int i = 0; i < 3; i++) {
            KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "manual-note", "note://order-" + i,
                    "Note " + i, "text/plain", "content " + i, null, "order-" + i, null, null, null);
            ids.add(ingestionService.submit(submission).sourceId());
        }
        for (int i = 0; i < ids.size(); i++) {
            KnowledgeSource row = sourceRepository.findById(ids.get(i)).orElseThrow();
            row.setReceivedAt(OffsetDateTime.now().minusHours(10 - i));
            sourceRepository.save(row);
        }

        List<KnowledgeSourceView> limited = ingestionService.listSources(projectId, KnowledgeSourceStatus.PENDING, null, 2);

        assertThat(limited).extracting(KnowledgeSourceView::id).containsExactly(ids.get(0), ids.get(1));
    }

    @Test
    void listSourcesWithoutLimitStaysNewestFirstAndUnbounded() {
        List<String> ids = new java.util.ArrayList<>();
        for (int i = 0; i < 3; i++) {
            KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "manual-note", "note://desc-" + i,
                    "Note " + i, "text/plain", "content " + i, null, "desc-" + i, null, null, null);
            ids.add(ingestionService.submit(submission).sourceId());
        }
        for (int i = 0; i < ids.size(); i++) {
            KnowledgeSource row = sourceRepository.findById(ids.get(i)).orElseThrow();
            row.setReceivedAt(OffsetDateTime.now().minusHours(10 - i));
            sourceRepository.save(row);
        }

        List<KnowledgeSourceView> all = ingestionService.listSources(projectId, KnowledgeSourceStatus.PENDING, null);

        assertThat(all).extracting(KnowledgeSourceView::id).containsExactly(ids.get(2), ids.get(1), ids.get(0));
    }

    @Test
    void listSourcesWithLimitAndDomainFiltersToThatLane() {
        domainRepository.save(activeDomain("lane-a", List.of()));
        KnowledgeSubmission inLane = new KnowledgeSubmission(projectId, "manual-note", "note://lane-1",
                "In lane", "text/plain", "x", null, "lane-1", null, null, "lane-a");
        KnowledgeSubmission other = new KnowledgeSubmission(projectId, "manual-note", "note://lane-2",
                "Other", "text/plain", "y", null, "lane-2", null, null, null);
        String inLaneId = ingestionService.submit(inLane).sourceId();
        ingestionService.submit(other);

        List<KnowledgeSourceView> result = ingestionService.listSources(projectId, KnowledgeSourceStatus.PENDING, "lane-a", 10);

        assertThat(result).extracting(KnowledgeSourceView::id).containsOnly(inLaneId);
    }

    // ---- domain-lane resolution (KnowledgeDomainResolver, wired through submit()) ----

    @Test
    void submitWithNoExplicitDomainAndNoMatchingPatternStampsNullLane() {
        KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "manual-note", "note://2",
                null, "text/plain", "content", null, null, null, null, null);

        SourceReceipt receipt = ingestionService.submit(submission);

        KnowledgeSource stored = sourceRepository.findById(receipt.sourceId()).orElseThrow();
        assertThat(stored.getDomain()).isNull();
    }

    @Test
    void submitWithExplicitUnknownDomainThrows() {
        KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "manual-note", "note://3",
                null, "text/plain", "content", null, null, null, null, "nonexistent-domain");

        assertThatThrownBy(() -> ingestionService.submit(submission))
                .isInstanceOf(com.conductor.exception.BusinessException.class);
    }

    @Test
    void submitWithExplicitActiveDomainStampsIt() {
        domainRepository.save(activeDomain("engineering", List.of()));

        KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "manual-note", "note://4",
                null, "text/plain", "content", null, null, null, null, "engineering");
        SourceReceipt receipt = ingestionService.submit(submission);

        KnowledgeSource stored = sourceRepository.findById(receipt.sourceId()).orElseThrow();
        assertThat(stored.getDomain()).isEqualTo("engineering");
    }

    @Test
    void submitMatchingRegistryGlobPatternStampsThatDomain() {
        domainRepository.save(activeDomain("engineering", List.of("github.*")));

        KnowledgeSubmission submission = new KnowledgeSubmission(projectId, "github.pr_merged", "github://org/repo/pull/1",
                null, "text/plain", "content", null, null, null, null, null);
        SourceReceipt receipt = ingestionService.submit(submission);

        KnowledgeSource stored = sourceRepository.findById(receipt.sourceId()).orElseThrow();
        assertThat(stored.getDomain()).isEqualTo("engineering");
    }

    // ---- retryDeadSources ----

    @Test
    void retryDeadSourcesResetsDeadSourcesToPendingAndReturnsCount() {
        KnowledgeSource dead1 = newSourceWithStatus(projectId, KnowledgeSourceStatus.DEAD);
        KnowledgeSource dead2 = newSourceWithStatus(projectId, KnowledgeSourceStatus.DEAD);
        dead1.setAttempts(5);
        dead1.setNextAttemptAt(OffsetDateTime.now().plusHours(1));
        dead1.setErrorMessage("boom");
        sourceRepository.save(dead1);

        int retried = ingestionService.retryDeadSources(projectId);

        assertThat(retried).isEqualTo(2);
        KnowledgeSource reloaded1 = sourceRepository.findById(dead1.getId()).orElseThrow();
        assertThat(reloaded1.getStatus()).isEqualTo(KnowledgeSourceStatus.PENDING);
        assertThat(reloaded1.getAttempts()).isZero();
        assertThat(reloaded1.getNextAttemptAt()).isNull();
        assertThat(reloaded1.getErrorMessage()).isNull();
        assertThat(sourceRepository.findById(dead2.getId()).orElseThrow().getStatus())
                .isEqualTo(KnowledgeSourceStatus.PENDING);
    }

    @Test
    void retryDeadSourcesKeepsTheIsolateFlag_soARecoveredSourceIsStillClaimedAlone() {
        KnowledgeSource dead = newSourceWithStatus(projectId, KnowledgeSourceStatus.DEAD);
        dead.setAttempts(5);
        dead.setIsolateOnRetry(true);
        sourceRepository.save(dead);

        ingestionService.retryDeadSources(projectId);

        KnowledgeSource reloaded = sourceRepository.findById(dead.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(KnowledgeSourceStatus.PENDING);
        assertThat(reloaded.getAttempts()).isZero();
        assertThat(reloaded.isIsolateOnRetry()).isTrue();
    }

    @Test
    void retryDeadSourcesLeavesOtherStatusesUntouched() {
        KnowledgeSource pending = newSourceWithStatus(projectId, KnowledgeSourceStatus.PENDING);
        KnowledgeSource processed = newSourceWithStatus(projectId, KnowledgeSourceStatus.PROCESSED);
        KnowledgeSource dead = newSourceWithStatus(projectId, KnowledgeSourceStatus.DEAD);

        int retried = ingestionService.retryDeadSources(projectId);

        assertThat(retried).isEqualTo(1);
        assertThat(sourceRepository.findById(pending.getId()).orElseThrow().getStatus())
                .isEqualTo(KnowledgeSourceStatus.PENDING);
        assertThat(sourceRepository.findById(processed.getId()).orElseThrow().getStatus())
                .isEqualTo(KnowledgeSourceStatus.PROCESSED);
        assertThat(sourceRepository.findById(dead.getId()).orElseThrow().getStatus())
                .isEqualTo(KnowledgeSourceStatus.PENDING);
    }

    @Test
    void retryDeadSourcesDoesNotTouchOtherProjects() {
        User otherUser = new User();
        otherUser.setFirebaseUid("test-uid-" + UUID.randomUUID());
        otherUser.setEmail("test-" + UUID.randomUUID() + "@example.com");
        userRepository.save(otherUser);
        Project otherProject = new Project();
        otherProject.setName("Other Project");
        otherProject.setKey("OT" + String.valueOf(UUID.randomUUID()).substring(0, 6).toUpperCase());
        otherProject.setCreatedBy(otherUser);
        String otherProjectId = projectRepository.save(otherProject).getId();
        KnowledgeSource otherDead = newSourceWithStatus(otherProjectId, KnowledgeSourceStatus.DEAD);

        int retried = ingestionService.retryDeadSources(projectId);

        assertThat(retried).isZero();
        assertThat(sourceRepository.findById(otherDead.getId()).orElseThrow().getStatus())
                .isEqualTo(KnowledgeSourceStatus.DEAD);
    }

    // ---- SKIPPED (getSourceCounts, markSkipped) ----

    @Test
    void getSourceCountsReportsSkipped() {
        newSourceWithStatus(projectId, KnowledgeSourceStatus.SKIPPED);
        newSourceWithStatus(projectId, KnowledgeSourceStatus.SKIPPED);
        newSourceWithStatus(projectId, KnowledgeSourceStatus.PENDING);

        KnowledgeSourceCountsView counts = ingestionService.getSourceCounts(projectId);

        assertThat(counts.skipped()).isEqualTo(2);
        assertThat(counts.pending()).isEqualTo(1);
    }

    // markSkipped is a bulk @Modifying query (flushAutomatically = true) -- unlike the rest of this
    // class it needs an actual transaction around the call for that flush to have something to flush
    // into, so these three tests are individually @Transactional (auto-rolled-back) rather than
    // relying on this class's own claim-or-load isolation.

    @Test
    @Transactional
    void markSkippedMovesPendingToSkippedWithReason() {
        KnowledgeSource pending = newSourceWithStatus(projectId, KnowledgeSourceStatus.PENDING);

        int updated = sourceRepository.markSkipped(projectId, List.of(pending.getId()), "duplicate of existing page");

        assertThat(updated).isEqualTo(1);
        KnowledgeSource reloaded = sourceRepository.findById(pending.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(KnowledgeSourceStatus.SKIPPED);
        assertThat(reloaded.getSkipReason()).isEqualTo("duplicate of existing page");
    }

    @Test
    @Transactional
    void markSkippedIsNoOpOnProcessedRow() {
        KnowledgeSource processed = newSourceWithStatus(projectId, KnowledgeSourceStatus.PROCESSED);

        int updated = sourceRepository.markSkipped(projectId, List.of(processed.getId()), "too late");

        assertThat(updated).isZero();
        KnowledgeSource reloaded = sourceRepository.findById(processed.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(KnowledgeSourceStatus.PROCESSED);
        assertThat(reloaded.getSkipReason()).isNull();
    }

    @Test
    @Transactional
    void markSkippedIsNoOpOnDeadRow() {
        KnowledgeSource dead = newSourceWithStatus(projectId, KnowledgeSourceStatus.DEAD);

        int updated = sourceRepository.markSkipped(projectId, List.of(dead.getId()), "too late");

        assertThat(updated).isZero();
        KnowledgeSource reloaded = sourceRepository.findById(dead.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(KnowledgeSourceStatus.DEAD);
        assertThat(reloaded.getSkipReason()).isNull();
    }

    @Test
    void skippedSourceDoesNotMakeLaneLookBusy() {
        newSourceWithStatus(projectId, KnowledgeSourceStatus.SKIPPED);

        assertThat(sourceRepository.existsPendingOrProcessingInLane(projectId, null)).isFalse();
    }

    private KnowledgeSource newSourceWithStatus(String forProjectId, KnowledgeSourceStatus status) {
        KnowledgeSource source = new KnowledgeSource();
        source.setProjectId(forProjectId);
        source.setSourceType("manual-note");
        source.setDedupKey(UUID.randomUUID().toString());
        source.setStatus(status);
        return sourceRepository.saveAndFlush(source);
    }

    private com.conductor.knowledge.domain.KnowledgeDomain activeDomain(String slug, List<String> patterns) {
        com.conductor.knowledge.domain.KnowledgeDomain domain = new com.conductor.knowledge.domain.KnowledgeDomain();
        domain.setProjectId(projectId);
        domain.setSlug(slug);
        domain.setDisplayName(slug);
        domain.setPathPrefix(slug + "/");
        domain.setSchemaPagePath(slug + "/_schema.md");
        domain.setSourceTypePatterns(patterns);
        domain.setState(com.conductor.knowledge.domain.KnowledgeDomainState.ACTIVE);
        return domain;
    }
}
