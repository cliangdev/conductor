package com.conductor.service;

import com.conductor.creative.CreativePlacementMedia;
import com.conductor.entity.Asset;
import com.conductor.entity.PostPublishTarget;
import com.conductor.entity.PostPublishTargetAsset;
import com.conductor.entity.PostPublishTargetState;
import com.conductor.entity.PublishLane;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ConflictException;
import com.conductor.integration.ConnectionEnvironment;
import com.conductor.integration.OAuth2Connector;
import com.conductor.repository.AssetRepository;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.PostPublishTargetAssetRepository;
import com.conductor.repository.PostPublishTargetRepository;
import java.time.OffsetDateTime;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.publish.PostFormat;
import com.conductor.service.publish.PublishPlatform;
import com.conductor.service.publish.PublishPlatformRegistry;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.Objects;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Where a Post can go, and where a Post is going (COND-23 T3.6).
 *
 * <h2>Available targets are derived, never stored</h2>
 * A project's selectable targets are a pure function of its ACTIVE connections, computed per request.
 * There is no registry of publishable accounts to keep in sync: connect a second Instagram account and it
 * appears; disconnect one and it stops being offered, with no migration and no stale row. The mapping is
 * one target per (platform, connection):
 *
 * <ul>
 *   <li><b>meta</b> → a {@code facebook} target for the Page, plus an {@code instagram} target
 *       <em>only</em> when the Page has a linked Instagram Business account. One connection, two
 *       destinations — which is exactly why {@code post_publish_target}'s uniqueness is on the
 *       (work item, platform, connection) triple rather than on (work item, connection).</li>
 *   <li><b>youtube</b> → a {@code youtube} target for the channel.</li>
 *   <li><b>tiktok</b> → a {@code tiktok} target for the creator.</li>
 *   <li><b>pinterest</b> → a {@code pinterest} target for the account, carrying its cached boards.</li>
 * </ul>
 *
 * <p>A platform the project has no connection for simply does not appear — an unavailable destination is
 * absent, not disabled, because there is nothing a human could pick it for. An <em>unhealthy</em>
 * connection is the opposite case and is still offered, carrying its {@code healthStatus} and the
 * platform's own {@code healthMessage} so the picker can disable that one row and say why.
 *
 * <h2>The selection is a set-replace, not a rewrite</h2>
 * {@link #replaceSelection} diffs the incoming set against the existing rows and touches only the
 * difference. Delete-and-recreate would be catastrophic here: a row may already be
 * {@link PostPublishTargetState#HANDED_OFF} and carry the {@code platformPostId} that is the only handle
 * on a post that is already live on a platform. Dropping that row would strand the platform post beyond
 * any revocation. So an unchanged target keeps its row, its state, its platform id and its idempotency
 * key, and re-saving an identical selection writes nothing at all.
 *
 * <h2>Per-target publish options (TIK-1)</h2>
 * A selection also carries <em>how</em> the post goes out on that platform: an opaque per-platform bag of
 * option keys, stored on the row as JSON and read against the row's own {@code platform}. For TikTok it is
 * the difference between a launch video the world can see and one visible only to the creator — nothing
 * used to supply a privacy level at all, so every TikTok publish fell through to {@code SELF_ONLY} and
 * succeeded silently. {@code PublishOptionsValidator} enforces the TikTok rules at the approval gate;
 * this service only persists what was chosen.
 *
 * <p>Options are canonicalised before they are compared or stored — null and blank values dropped, keys
 * sorted — so "is this actually different from what is already there?" is a string comparison and
 * re-sending the same options in a different key order is not a change.
 *
 * <h2>The approval invariant</h2>
 * A change to the selection is a change to the publish bundle, so {@link PublishBundleGuard} runs
 * <b>first</b>, inside this transaction: it revokes any native-lane hand-off and reverts an
 * Approved-or-later Post to its review status before a single row moves. A revocation that fails throws,
 * and the selection edit rolls back with it rather than committing behind a post that is still scheduled
 * on a platform (AC-P0-1.5). The guard is invoked only when the selection actually differs, mirroring
 * {@link PublishBundleGuard#revertForCaptionEdit}: a client re-sending the current selection
 * unchanged must never knock a Post out of Approved.
 *
 * <p>Changing a target's options is a bundle change on exactly the same terms — what would go out is no
 * longer what was approved — so it takes the same path through the guard as adding or dropping a target.
 * An options edit is the one bundle change that keeps the row: the target still publishes to the same
 * account through the same idempotency key, so it is updated in place rather than deleted and re-created.
 */
@Service
public class PublishTargetService {

    static final String CONNECTOR_META = "meta";
    static final String CONNECTOR_YOUTUBE = "youtube";
    static final String CONNECTOR_TIKTOK = "tiktok";
    static final String CONNECTOR_PINTEREST = "pinterest";

    static final String PLATFORM_FACEBOOK = "facebook";
    static final String PLATFORM_INSTAGRAM = "instagram";
    static final String PLATFORM_YOUTUBE = "youtube";
    static final String PLATFORM_TIKTOK = "tiktok";
    static final String PLATFORM_PINTEREST = "pinterest";

    /**
     * The non-secret identifiers each connector stores on its connection row. Duplicated as literals
     * rather than imported: the connectors' own {@code CONFIG_*} constants are package-private, and
     * widening their visibility to reach across from {@code com.conductor.service} would make an
     * internal detail of every connector part of its public surface. They are covered by this service's
     * tests, which fail loudly if a connector ever renames one.
     *
     * <p>{@code privacyLevelOptions} is the exception and is <em>not</em> duplicated here: it is read from
     * {@link PublishOptionsValidator#CONFIG_PRIVACY_LEVEL_OPTIONS}, the same package-local constant the
     * validator checks a chosen level against. A third spelling of that key would silently hand the picker
     * an empty list while the validator kept rejecting every level the picker could not offer.
     */
    private static final String CONFIG_PAGE_ID = "pageId";
    private static final String CONFIG_PAGE_NAME = "pageName";
    private static final String CONFIG_IG_ACCOUNT_ID = "instagramBusinessAccountId";
    private static final String CONFIG_IG_USERNAME = "instagramUsername";
    private static final String CONFIG_CHANNEL_ID = "channelId";
    private static final String CONFIG_CHANNEL_TITLE = "channelTitle";
    private static final String CONFIG_CREATOR_NICKNAME = "creatorNickname";
    private static final String CONFIG_CREATOR_USERNAME = "creatorUsername";
    private static final String CONFIG_PINTEREST_USERNAME = "username";

    private static final String ACTIVE = "ACTIVE";

    /** Unambiguous field delimiter for {@link #selectionKey}; see that method for why not a space or NUL. */
    private static final String KEY_DELIMITER = "\u001F";

    /** Stands in for the absent connection id of a {@link PublishLane#MANUAL} target, in keys and labels. */
    static final String MANUAL_KEY = "manual";

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /**
     * One place a Post could go: a platform plus the connected account that reaches it. Derived, so it
     * has no id of its own — {@code (platform, connectionId)} is its identity, and is what a selection
     * sends back.
     *
     * @param privacyLevelOptions the privacy levels this one creator may publish under, cached on the
     *                            connection at connect time; null for every non-TikTok platform and for a
     *                            TikTok connection made before they were cached. A picker cannot derive
     *                            these — TikTok reports a different set per creator — so an absent list
     *                            means "reconnect the account", never "assume the usual four" (TIK-3)
     * @param appEnvironment      {@code sandbox} or {@code production} for a TikTok target, naming the
     *                            platform app that authorized the connection; null off TikTok
     * @param creatorNickname     the handle the creator would recognise, for the consent step's "you are
     *                            posting to @…". Null off TikTok. Deliberately not {@link #label}: the
     *                            label falls back to a connection id or display label when the account
     *                            has no name, and a consent notice that names the wrong thing is worse
     *                            than one that names nothing
     */
    /**
     * @param boards     a Pinterest account's boards as cached on the connection; null off Pinterest and for a
     *                   connection whose boards were never cached ({@code PinterestBoardsService} refreshes them)
     * @param optionKeys the {@code publishOptions} keys this platform's targets accept — the
     *                   {@link PublishPlatform#optionParams()} whitelist, so a client can discover what a
     *                   target may carry rather than guessing from a platform name
     */
    public record TargetOption(String platform,
                               String connectorId,
                               String connectionId,
                               String label,
                               PublishLane lane,
                               String healthStatus,
                               String healthMessage,
                               String healthDetail,
                               List<String> privacyLevelOptions,
                               String creatorNickname,
                               List<String> optionKeys,
                               List<String> formats,
                               Boolean commentDisabled,
                               Boolean duetDisabled,
                               Boolean stitchDisabled,
                               Integer maxVideoPostDurationSec,
                               String appEnvironment,
                               List<Board> boards) {

        String key() {
            return selectionKey(platform, connectionId);
        }
    }

    /** One Pinterest board as cached on its connection. */
    public record Board(String id, String name, String privacy) {}

    /**
     * One chosen destination, as a client expresses it: where the post goes, and how it goes out there.
     *
     * @param publishOptions per-platform option keys for this target, or null/empty when nothing was chosen.
     *                       Uninterpreted here — the keys are the platform's, and only the platform's
     *                       validator and publisher read them
     * @param captionOverride copy for this destination alone; null or blank means the Post's caption. Set-
     *                        replace, like every other field here: omitting it clears an override rather
     *                        than preserving one
     * @param assetIds       an ordered subset of the Post's uploaded files this destination publishes; null
     *                       or empty means it inherits the Post's whole set, in Post order. Order matters —
     *                       Instagram crops a carousel to its first item and TikTok covers a photo post
     *                       with it
     * @param noMedia        true to make this destination <em>explicitly</em> media-less: custom media with no
     *                       rows, so it never inherits the Post's set. Meaningful only with empty
     *                       {@code assetIds}; used when a carousel is attached and this destination cannot
     *                       publish images (a reel, a story, YouTube)
     */
    public record TargetSelection(String platform, String connectionId, Map<String, Object> publishOptions,
                                  String captionOverride, List<String> assetIds, String format, boolean noMedia) {

        /** Every selection that does not ask for explicit emptiness. */
        public TargetSelection(String platform, String connectionId, Map<String, Object> publishOptions,
                               String captionOverride, List<String> assetIds, String format) {
            this(platform, connectionId, publishOptions, captionOverride, assetIds, format, false);
        }

        /** A selection that chooses only a destination, leaving every publish option unset. */
        public TargetSelection(String platform, String connectionId) {
            this(platform, connectionId, null, null, null, null);
        }

        /** A feed-format selection: the shape every selection had before formats existed. */
        public TargetSelection(String platform, String connectionId, Map<String, Object> publishOptions,
                               String captionOverride, List<String> assetIds) {
            this(platform, connectionId, publishOptions, captionOverride, assetIds, null);
        }

        /** A selection with publish options but the Post's own caption and media. */
        public TargetSelection(String platform, String connectionId, Map<String, Object> publishOptions) {
            this(platform, connectionId, publishOptions, null, null);
        }
    }

    private final PublishPlatformRegistry platformRegistry;
    private final ConnectionRepository connectionRepository;
    private final PostPublishTargetRepository targetRepository;
    private final PostPublishTargetAssetRepository targetAssetRepository;
    private final AssetRepository assetRepository;
    private final WorkItemRepository workItemRepository;
    private final ProjectSecurityService projectSecurityService;
    private final PublishBundleGuard publishBundleGuard;
    private final PublishTargetMediaResolver mediaResolver;
    private final CreativePlacementMedia creativePlacementMedia;

    /** Field-injected so the constructor (and the unit tests that build this service) stay as they were. */
    @PersistenceContext
    private EntityManager entityManager;

    public PublishTargetService(PublishPlatformRegistry platformRegistry,
                                ConnectionRepository connectionRepository,
                                PostPublishTargetRepository targetRepository,
                                PostPublishTargetAssetRepository targetAssetRepository,
                                AssetRepository assetRepository,
                                WorkItemRepository workItemRepository,
                                ProjectSecurityService projectSecurityService,
                                PublishBundleGuard publishBundleGuard,
                                PublishTargetMediaResolver mediaResolver,
                                CreativePlacementMedia creativePlacementMedia) {
        this.platformRegistry = platformRegistry;
        this.connectionRepository = connectionRepository;
        this.targetRepository = targetRepository;
        this.targetAssetRepository = targetAssetRepository;
        this.assetRepository = assetRepository;
        this.workItemRepository = workItemRepository;
        this.projectSecurityService = projectSecurityService;
        this.publishBundleGuard = publishBundleGuard;
        this.mediaResolver = mediaResolver;
        this.creativePlacementMedia = creativePlacementMedia;
    }

    /** Every target this project can currently publish to, grouped platform by platform. */
    @Transactional(readOnly = true)
    public List<TargetOption> listAvailableTargets(String projectId, User caller) {
        verifyMembership(projectId, caller);
        return deriveOptions(projectId);
    }

    /** The targets currently selected on a Work Item. */
    /**
     * Re-stamps every not-yet-dispatched target with the Work Item's current {@code scheduledFor}.
     *
     * <p>A target's {@code fireTime} is copied from the Post at selection time, so without this a Post whose
     * schedule is edited after its targets were chosen would keep firing at the old time — the schedulers read
     * {@code fireTime} off the row, never off the Work Item. Only {@code PENDING} rows are touched: a row that
     * has already been handed to the platform ({@code HANDED_OFF}) or dispatched carries platform-side state
     * that a silent re-stamp would desynchronise, and every exit from the scheduled status revokes those rows
     * anyway ({@code NativeHandoffService.unschedule}), so they are re-created rather than re-timed.
     *
     * <p>Runs in its OWN transaction ({@code REQUIRES_NEW}) and returns the number of rows re-stamped. That
     * propagation is load-bearing, not incidental: the caller ({@code WorkItemService.patchWorkItem}) hands off
     * native-lane targets immediately afterwards, and {@code NativeHandoffService} claims each row in its own
     * {@code REQUIRES_NEW} transaction. If the re-stamp wrote through the caller's transaction, the caller
     * would still hold the row lock, and the hand-off would block on a lock its own caller owns — a
     * self-deadlock that hangs the request forever rather than failing. Committing the re-stamp first
     * releases the lock before the hand-off asks for it.
     *
     * <p>The cost of the separate transaction is that a re-stamp survives a caller rollback. That is benign:
     * the row's fire time is only read once the Post is in the scheduled status, and every entry into that
     * status re-stamps again.
     */
    /**
     * Returns every {@code REVOKED} destination of {@code workItem} to {@code PENDING} so the Post's next entry
     * into the scheduled status publishes it again. Leaving the scheduled status (Unschedule, an edit-revert,
     * a delete) revokes native rows — the platform-side scheduled post is taken down — and nothing else ever
     * moved them back, so a Post unscheduled once and scheduled again silently never reached that platform.
     *
     * <p>The row is reset to what a fresh selection would be: no platform id, permalink, error or checkpoint,
     * the Post's current fire time, and a <b>new</b> idempotency key — the old key names the publish that
     * was revoked, and at-most-once would refuse to run it twice. Same {@code REQUIRES_NEW} propagation as
     * {@link #restampFireTimes}, for the same reason: the hand-off that follows claims each row in its own
     * transaction and must not wait on a lock its caller holds.
     */
    /**
     * Removes every destination of a Work Item that is about to be deleted. Done explicitly, and flushed,
     * because the delete would otherwise fail in Hibernate: revoking the hand-off first loads the rows into
     * the session, and removing the Work Item underneath managed rows that still reference it is refused at
     * flush ("references an unsaved transient instance") — a 500 for any Post with a destination still in
     * flight. The database cascade would have handled rows the session never saw; this handles the rest.
     */
    /** True when any destination of the Work Item has actually gone out (is PUBLISHED, i.e. live). */
    @Transactional(readOnly = true)
    public boolean hasPublishedTarget(String workItemId) {
        return !targetRepository.findAllByWorkItemIdAndState(workItemId, PostPublishTargetState.PUBLISHED).isEmpty();
    }

    @Transactional
    public void deleteAllForWorkItem(String workItemId) {
        targetRepository.deleteAll(targetRepository.findAllByWorkItemId(workItemId));
        targetRepository.flush();
    }

    /**
     * The earliest moment every one of {@code workItem}'s destinations accepts, from now: the largest minimum
     * notice over the selection (Facebook's ten minutes for a native hand-off, a minute for an app-managed
     * platform), rounded up to the next whole minute so the calendar shows a clean time. What a
     * publish-on-approval Post is stamped with when it enters its scheduled status.
     */
    @Transactional(readOnly = true)
    public OffsetDateTime earliestFireTime(WorkItem workItem) {
        java.time.Duration lead = PostScheduleValidator.MINIMUM_LEAD_TIME;
        List<PostPublishTarget> targets = targetRepository.findAllByWorkItemId(workItem.getId());
        if (!targets.isEmpty()) {
            lead = java.time.Duration.ZERO;
            for (PostPublishTarget target : targets) {
                java.time.Duration platformLead = platformRegistry.find(target.getPlatform())
                        .map(platform -> platform.minLead(target.getLane()))
                        .orElse(PostScheduleValidator.MINIMUM_LEAD_TIME);
                if (platformLead.compareTo(lead) > 0) {
                    lead = platformLead;
                }
            }
        }
        return OffsetDateTime.now().plus(lead).plusSeconds(59).truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
    }

    /** States in which a destination still expects its connection to do something. */
    private static final Set<PostPublishTargetState> STILL_TO_PUBLISH = Set.of(
            PostPublishTargetState.PENDING, PostPublishTargetState.HANDED_OFF,
            PostPublishTargetState.PUBLISHING, PostPublishTargetState.AWAITING_MANUAL);

    /**
     * Prepares a connection's destinations for the connection to be deleted. A destination that has not
     * gone out yet is a reason to refuse — silently orphaning it would strand a scheduled Post with a
     * row nothing can ever publish — so the refusal names the Posts and what to do. Settled destinations
     * (published, failed, taken down) are history: they keep their account label and link and merely
     * stop pointing at a row that is about to vanish, which is what the database would otherwise refuse
     * with a foreign-key error dressed up as "an unexpected error".
     */
    @Transactional
    public void detachFromConnection(String connectionId) {
        List<PostPublishTarget> targets = targetRepository.findAllByConnectionId(connectionId);
        List<String> stillToPublish = targets.stream()
                .filter(t -> STILL_TO_PUBLISH.contains(t.getState()))
                .map(PublishTargetService::displayIdOf)
                .distinct()
                .sorted()
                .toList();
        if (!stillToPublish.isEmpty()) {
            throw new ConflictException("This account is still a destination on " + stillToPublish.size()
                    + (stillToPublish.size() == 1 ? " Post" : " Posts") + " that " + (stillToPublish.size() == 1 ? "has" : "have")
                    + " not gone out yet (" + String.join(", ", stillToPublish)
                    + "). Unschedule them or remove the account from them first, then disconnect.");
        }
        for (PostPublishTarget target : targets) {
            target.setConnectionId(null);
            targetRepository.save(target);
        }
    }

    /**
     * Whether any destination on the connection has not gone out yet, i.e. whether
     * {@link #detachFromConnection} and {@link #repointSettledTargets} would refuse. A plain question
     * rather than an exception so a caller doing best-effort cleanup inside a larger transaction can ask
     * first: a refusal thrown through a {@code @Transactional} proxy marks the caller's transaction
     * rollback-only even when the caller catches it.
     */
    @Transactional(readOnly = true)
    public boolean hasTargetsStillToPublish(String connectionId) {
        return targetRepository.findAllByConnectionId(connectionId).stream()
                .anyMatch(t -> STILL_TO_PUBLISH.contains(t.getState()));
    }

    /**
     * Moves a connection's settled destinations onto another connection (the same account, connected
     * twice) so their history and metrics stay attached to a live connection once the first row is
     * removed. A Post that already has a destination for the same platform on the survivor would break
     * the one-destination-per-(Post, platform, connection) rule, so that one just lets go of the row, as
     * {@link #detachFromConnection} does. The caller must have checked {@link #hasTargetsStillToPublish}
     * first; a destination still to publish is refused by name exactly as in {@link #detachFromConnection}.
     */
    @Transactional
    public void repointSettledTargets(String fromConnectionId, String toConnectionId) {
        List<PostPublishTarget> targets = targetRepository.findAllByConnectionId(fromConnectionId);
        if (targets.stream().anyMatch(t -> STILL_TO_PUBLISH.contains(t.getState()))) {
            detachFromConnection(fromConnectionId); // throws the same named refusal
        }
        Set<String> taken = new java.util.HashSet<>();
        for (PostPublishTarget existing : targetRepository.findAllByConnectionId(toConnectionId)) {
            taken.add(existing.getWorkItem().getId() + "|" + existing.getPlatform());
        }
        for (PostPublishTarget target : targets) {
            boolean collides = !taken.add(target.getWorkItem().getId() + "|" + target.getPlatform());
            target.setConnectionId(collides ? null : toConnectionId);
            targetRepository.save(target);
        }
    }

    private static String displayIdOf(PostPublishTarget target) {
        WorkItem item = target.getWorkItem();
        if (item == null) {
            return target.getId();
        }
        if (item.getProject() != null && item.getProject().getKey() != null && item.getSequenceNumber() != null) {
            return item.getProject().getKey() + "-" + item.getSequenceNumber();
        }
        return item.getId();
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public int reviveRevokedTargets(WorkItem workItem) {
        return reviveRevokedTargetsNow(workItem);
    }

    /**
     * As {@link #reviveRevokedTargets}, but joins the caller's own transaction instead of forcing a new
     * one.
     *
     * <p>Needed for a re-time in place (moving the schedule of an already-Scheduled Post): the revoke that
     * put a row into {@code REVOKED} runs in that same transaction, still uncommitted, and a {@code
     * REQUIRES_NEW} transaction reads only committed data under the default isolation level — it would
     * never see the row as {@code REVOKED} at all and silently strand it there forever, invisible to the
     * dispatch poller. Same body, different propagation: this is the one call site where the two writes
     * belong in one commit.
     */
    @Transactional
    public int reviveRevokedTargetsInSameTransaction(WorkItem workItem) {
        return reviveRevokedTargetsNow(workItem);
    }

    private int reviveRevokedTargetsNow(WorkItem workItem) {
        if (workItem == null) {
            return 0;
        }
        int revived = 0;
        for (PostPublishTarget target : targetRepository.findAllByWorkItemIdAndState(
                workItem.getId(), PostPublishTargetState.REVOKED)) {
            target.setState(PostPublishTargetState.PENDING);
            target.setPlatformPostId(null);
            target.setPermalink(null);
            target.setErrorMessage(null);
            target.setResumeCheckpoint(null);
            target.setFireTime(workItem.getScheduledFor());
            target.setIdempotencyKey("pub:" + workItem.getId() + ":" + target.getPlatform() + ":"
                    + (target.getConnectionId() == null ? MANUAL_KEY : target.getConnectionId())
                    + ":" + UUID.randomUUID());
            targetRepository.save(target);
            revived++;
        }
        return revived;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public int restampFireTimes(WorkItem workItem) {
        return restampFireTimesNow(workItem);
    }

    /**
     * As {@link #restampFireTimes}, but joins the caller's own transaction — see
     * {@link #reviveRevokedTargetsInSameTransaction} for why a re-time in place needs this rather than the
     * {@code REQUIRES_NEW} form: a row this same transaction just revived to {@code PENDING} is invisible
     * to a fresh transaction until this one commits.
     */
    @Transactional
    public int restampFireTimesInSameTransaction(WorkItem workItem) {
        return restampFireTimesNow(workItem);
    }

    private int restampFireTimesNow(WorkItem workItem) {
        if (workItem == null || workItem.getScheduledFor() == null) {
            return 0;
        }
        OffsetDateTime fireTime = workItem.getScheduledFor();
        int restamped = 0;
        for (PostPublishTarget target : targetRepository.findAllByWorkItemIdAndState(
                workItem.getId(), PostPublishTargetState.PENDING)) {
            if (!fireTime.isEqual(target.getFireTime() == null ? fireTime.minusYears(1) : target.getFireTime())) {
                target.setFireTime(fireTime);
                targetRepository.save(target);
                restamped++;
            }
        }
        return restamped;
    }

    @Transactional(readOnly = true)
    public List<PostPublishTarget> listSelectedTargets(String projectId, String workItemId, User caller) {
        verifyMembership(projectId, caller);
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        return sorted(targetRepository.findAllByWorkItemId(workItem.getId()));
    }

    /**
     * One target plus what it will actually publish.
     *
     * <p>{@code assetIds} is this target's own selection, null when it inherits — the distinction a client
     * needs to render "Using all Post media" rather than a list that merely happens to match. {@code
     * effectiveAssetIds} and {@code effectiveCaption} are what goes out either way, so a caller showing a
     * preview never has to re-derive the inherit rule and get it subtly different.
     */
    public record TargetView(PostPublishTarget target, List<String> assetIds, List<String> effectiveAssetIds,
                             String effectiveCaption) {}

    /** {@link TargetView}s for a Post's targets, resolving all of them in a fixed number of queries. */
    @Transactional(readOnly = true)
    public List<TargetView> views(WorkItem workItem, List<PostPublishTarget> targets) {
        if (targets == null || targets.isEmpty()) {
            return List.of();
        }
        Map<String, PublishTargetMediaResolver.EffectiveMedia> media =
                mediaResolver.effectiveMediaByTarget(workItem.getId(), targets);
        return targets.stream()
                .map(target -> {
                    PublishTargetMediaResolver.EffectiveMedia effective = media.getOrDefault(
                            target.getId(), PublishTargetMediaResolver.EffectiveMedia.NONE);
                    return new TargetView(target,
                            target.isCustomMedia() ? effective.assetIds() : null,
                            effective.assetIds(),
                            mediaResolver.effectiveCaption(target, workItem));
                })
                .toList();
    }

    /**
     * {@link #views} for the targets of many Posts at once, from the Posts' assets and selection rows the
     * caller has already loaded: no query here. Each target is resolved against its own Post. Keyed by
     * target id.
     */
    public Map<String, TargetView> viewsAcross(List<WorkItem> posts, Map<String, List<PostPublishTarget>> targetsByPost,
                                               List<Asset> assets, List<PostPublishTargetAsset> selectionRows) {
        List<PostPublishTarget> targets = posts.stream()
                .flatMap(post -> targetsByPost.getOrDefault(post.getId(), List.of()).stream())
                .toList();
        Map<String, PublishTargetMediaResolver.EffectiveMedia> media =
                mediaResolver.effectiveMediaForTargets(targets, assets, selectionRows);
        Map<String, TargetView> views = new LinkedHashMap<>();
        for (WorkItem post : posts) {
            for (PostPublishTarget target : targetsByPost.getOrDefault(post.getId(), List.of())) {
                PublishTargetMediaResolver.EffectiveMedia effective = media.getOrDefault(
                        target.getId(), PublishTargetMediaResolver.EffectiveMedia.NONE);
                views.put(target.getId(), new TargetView(target,
                        target.isCustomMedia() ? effective.assetIds() : null,
                        effective.assetIds(),
                        mediaResolver.effectiveCaption(target, post)));
            }
        }
        return views;
    }

    /** The Post's targets as {@link TargetView}s — what every read path returns. */
    @Transactional(readOnly = true)
    public List<TargetView> listSelectedTargetViews(String projectId, String workItemId, User caller) {
        verifyMembership(projectId, caller);
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);
        return views(workItem, sorted(targetRepository.findAllByWorkItemId(workItem.getId())));
    }

    /**
     * One desired destination resolved against what the project can actually publish to, with its content
     * normalised: {@code captionOverride} blank-to-null, and {@code assetIds} validated against the Post's
     * own assets, de-duplicated and order-preserved. Empty {@code assetIds} means inherit.
     */
    private record DesiredTarget(TargetOption option, String optionsJson, String captionOverride,
                                 List<String> assetIds, PostFormat format, boolean noMedia) {

        boolean customMedia() {
            return !assetIds.isEmpty() || noMedia;
        }
    }

    /**
     * Replaces the Work Item's selection with exactly {@code selections}: creates the rows that are new,
     * deletes the rows that are gone, re-writes the publish options of a row whose options changed, and
     * leaves a wholly unchanged row completely alone.
     *
     * @throws BusinessException when a selection names a target this project cannot publish to — an
     *                           unknown connection, one owned by another project, a non-ACTIVE one, or a
     *                           platform that connection does not reach (e.g. instagram on a Page with no
     *                           linked account). Every one of those is the same generic refusal, so the
     *                           endpoint cannot be used to probe which connections exist.
     */
    @Transactional
    public List<TargetView> replaceSelection(String projectId, String workItemId,
                                            List<TargetSelection> selections, User caller) {
        return replaceSelection(projectId, workItemId, selections, caller, FreezeBypass.NONE);
    }

    /**
     * As above, with the "frozen while under review" refusal waived for the one internal caller allowed to
     * (see {@link FreezeBypass}). A bypassing caller is the system acting for a revision's author and has
     * already established who may do what, so {@code caller} may then be null (no membership check). The
     * approval revert still runs: it is how a Post that is Approved or Scheduled gets back to review.
     */
    @Transactional
    public List<TargetView> replaceSelection(String projectId, String workItemId,
                                            List<TargetSelection> selections, User caller, FreezeBypass bypass) {
        if (bypass == FreezeBypass.NONE || caller != null) {
            verifyMembership(projectId, caller);
        }
        if (bypass == FreezeBypass.NONE) {
            projectSecurityService.requireEditor(projectId, caller.getId());
        }
        WorkItem workItem = findWorkItemInProject(projectId, workItemId);

        Map<String, TargetOption> available = new LinkedHashMap<>();
        for (TargetOption option : deriveOptions(projectId)) {
            available.put(option.key(), option);
        }

        // The Post's assets are read once for the whole request: validating each destination's selection and
        // sizing a new destination's media both need them, and used to re-read them per destination.
        List<Asset> postAssets = assetRepository.findAllByWorkItemId(workItem.getId());
        Set<String> postFileAssetIds = postAssets.stream()
                .filter(asset -> AssetService.KIND_FILE.equals(asset.getKind()))
                .map(Asset::getId)
                .collect(Collectors.toSet());

        Map<String, DesiredTarget> desired = new LinkedHashMap<>();
        for (TargetSelection selection : selections == null ? List.<TargetSelection>of() : selections) {
            String key = selectionKey(selection.platform(), selection.connectionId());
            TargetOption option = available.get(key);
            if (option == null) {
                throw new BusinessException("Not a publishable target for this project");
            }
            desired.put(key, new DesiredTarget(option, canonicalOptions(selection.publishOptions()),
                    blankToNull(selection.captionOverride()),
                    resolveAssetIds(postFileAssetIds, selection.assetIds()),
                    resolveFormat(option, selection.format()),
                    selection.noMedia()));
        }

        List<PostPublishTarget> existing = targetRepository.findAllByWorkItemId(workItem.getId());
        Map<String, PostPublishTarget> existingByKey = new LinkedHashMap<>();
        for (PostPublishTarget target : existing) {
            existingByKey.put(selectionKey(target.getPlatform(), target.getConnectionId()), target);
        }

        // Every existing target's stored selection in ONE query (it used to be one per target), kept as the
        // loaded rows so the rewrite below can detach exactly the instances this request may hold.
        List<PostPublishTargetAsset> storedRows = existing.stream().anyMatch(PostPublishTarget::isCustomMedia)
                ? targetAssetRepository.findAllByTargetIdIn(existing.stream()
                        .filter(PostPublishTarget::isCustomMedia).map(PostPublishTarget::getId).toList())
                : List.of();
        Map<String, List<String>> storedAssetIds = new LinkedHashMap<>();
        for (PostPublishTargetAsset row : storedRows) {
            storedAssetIds.computeIfAbsent(row.getTargetId(), key -> new ArrayList<>()).add(row.getAssetId());
        }

        keepHumanOnlyTikTokOptions(desired, existingByKey);
        giveNewTargetsTheirCreativeSize(postAssets, desired, existingByKey.keySet());
        reselectCarouselMediaOnCarouselAsChange(postAssets, desired, existingByKey, storedAssetIds);

        List<PostPublishTarget> removed = existingByKey.entrySet().stream()
                .filter(entry -> !desired.containsKey(entry.getKey()))
                .map(Map.Entry::getValue)
                .toList();
        List<DesiredTarget> added = desired.entrySet().stream()
                .filter(entry -> !existingByKey.containsKey(entry.getKey()))
                .map(Map.Entry::getValue)
                .toList();
        // A kept row whose content changed: still the same account and the same idempotency key, but no
        // longer the same post, so it is a bundle change like any other — and an in-place update, because
        // deleting the row would strand a platform post the row is the only handle on. Options, caption and
        // media all count: each of them changes what a reviewer would be approving.
        List<PostPublishTarget> changed = existingByKey.entrySet().stream()
                .filter(entry -> desired.containsKey(entry.getKey()))
                .filter(entry -> hasContentChanged(entry.getValue(), desired.get(entry.getKey()), storedAssetIds))
                .map(Map.Entry::getValue)
                .toList();

        if (removed.isEmpty() && added.isEmpty() && changed.isEmpty()) {
            return views(workItem, sorted(existing));
        }

        // Frozen while somebody is reading it, for the same reason the caption and media are: changing
        // where a post goes is changing what is being approved.
        if (bypass == FreezeBypass.NONE) {
            publishBundleGuard.refuseTargetEditWhileFrozen(projectId, workItem);
        }

        // Revoke and revert FIRST, in this transaction. A failed revocation throws and nothing below runs.
        publishBundleGuard.revertForBundleEdit(projectId, workItem);

        if (!removed.isEmpty()) {
            targetRepository.deleteAll(removed);
        }
        List<PostPublishTarget> kept = new ArrayList<>(existing);
        kept.removeAll(removed);

        // Updates first, then inserts, in one saveAll: the tail of the returned list is the persisted new
        // rows, which are what the response must carry.
        List<PostPublishTarget> toSave = new ArrayList<>();
        for (PostPublishTarget target : changed) {
            applyContent(target, desired.get(selectionKey(target.getPlatform(), target.getConnectionId())));
            toSave.add(target);
        }
        toSave.addAll(added.stream().map(target -> newRow(workItem, target)).toList());
        List<PostPublishTarget> saved = List.of();
        if (!toSave.isEmpty()) {
            saved = targetRepository.saveAll(toSave);
            kept.addAll(saved.subList(changed.size(), saved.size()));
        }

        // Media selections are rewritten after the targets are saved, because a new row has no id until
        // then. Deleting a target's whole selection before inserting the replacement is deliberate: a
        // reorder that swaps two positions would collide on uq_post_publish_target_asset_position if the
        // rows were updated in place, and a delete-then-insert has no such intermediate state.
        List<PostPublishTarget> withContent = new ArrayList<>(changed);
        withContent.addAll(saved.subList(Math.min(changed.size(), saved.size()), saved.size()));
        rewriteSelections(changed, withContent, storedRows, desired);

        return views(workItem, sorted(kept));
    }

    /**
     * Stops a machine credential from choosing what only the TikTok creator may choose.
     *
     * <p>TikTok's guidelines require the creator to pick the privacy level, each interaction and the
     * commercial disclosure personally ({@link PublishPlatformRegistry#TIKTOK_HUMAN_ONLY_OPTION_KEYS}), so
     * for a caller that is not a person in their own browser session ({@link
     * ProjectSecurityService#isInteractiveRequest}) a <em>different</em> value for one of those keys is
     * refused, naming the keys. Re-sending what is already stored passes, and so does leaving a key out: an
     * agent that never saw the creator's choices must not wipe them by omission, so the stored value is
     * carried forward instead. Nothing here supplies a default — a Post with no privacy level stays one the
     * approval gate refuses.
     */
    private void keepHumanOnlyTikTokOptions(Map<String, DesiredTarget> desired,
                                            Map<String, PostPublishTarget> existingByKey) {
        if (projectSecurityService.isInteractiveRequest()) {
            return;
        }
        for (Map.Entry<String, DesiredTarget> entry : desired.entrySet()) {
            DesiredTarget wanted = entry.getValue();
            if (!PLATFORM_TIKTOK.equals(wanted.option().platform())) {
                continue;
            }
            Map<String, Object> incoming = readOptionsMap(wanted.optionsJson());
            PostPublishTarget stored = existingByKey.get(entry.getKey());
            Map<String, Object> current = stored == null ? Map.of() : readOptionsMap(stored.getPublishOptions());

            List<String> refused = new ArrayList<>();
            Map<String, Object> merged = new TreeMap<>(incoming);
            for (String key : PublishPlatformRegistry.TIKTOK_HUMAN_ONLY_OPTION_KEYS.stream().sorted().toList()) {
                if (incoming.containsKey(key) && !Objects.equals(incoming.get(key), current.get(key))) {
                    refused.add(key);
                } else if (!incoming.containsKey(key) && current.containsKey(key)) {
                    merged.put(key, current.get(key));
                }
            }
            if (!refused.isEmpty()) {
                throw new BusinessException("TikTok " + String.join(", ", refused) + " can only be chosen by the"
                        + " creator on the TikTok consent page, not through the API — leave "
                        + (refused.size() == 1 ? "it" : "them") + " out and ask the creator to choose there");
            }
            if (!merged.equals(incoming)) {
                entry.setValue(new DesiredTarget(wanted.option(), canonicalOptions(merged),
                        wanted.captionOverride(), wanted.assetIds(), wanted.format(), wanted.noMedia()));
            }
        }
    }

    private static Map<String, Object> readOptionsMap(String json) {
        if (json == null || json.isBlank()) {
            return new TreeMap<>();
        }
        try {
            return new TreeMap<>(MAPPER.readValue(json, new TypeReference<Map<String, Object>>() { }));
        } catch (Exception e) {
            return new TreeMap<>();
        }
    }

    /**
     * A destination added to a Post that already carries Creative render frames gets the frames sized for
     * it (same rule as attaching: {@link CreativePlacementMedia}), instead of inheriting every size. Only
     * brand-new destinations that supplied no media of their own are touched; existing rows and explicit
     * choices (including explicit emptiness) are left alone, and a destination no placement matches keeps
     * inheriting.
     */
    private void giveNewTargetsTheirCreativeSize(List<Asset> postAssets, Map<String, DesiredTarget> desired,
                                                 Set<String> existingKeys) {
        List<CreativePlacementMedia.Placements> placements = null;
        for (Map.Entry<String, DesiredTarget> entry : desired.entrySet()) {
            DesiredTarget wanted = entry.getValue();
            if (existingKeys.contains(entry.getKey()) || wanted.customMedia()) {
                continue;
            }
            if (placements == null) {
                placements = creativePlacementMedia.forPostAssets(postAssets.stream()
                        .filter(asset -> AssetService.KIND_FILE.equals(asset.getKind()))
                        .toList());
            }
            PostPublishTarget probe = new PostPublishTarget();
            probe.setPlatform(wanted.option().platform());
            probe.setFormat(wanted.format().name());
            probe.setPublishOptions(wanted.optionsJson());
            List<String> media = CreativePlacementMedia.mediaFor(placements, probe);
            if (!media.isEmpty()) {
                entry.setValue(new DesiredTarget(wanted.option(), withCreativeAltText(wanted.optionsJson(), placements, probe, media),
                        wanted.captionOverride(), media, wanted.format(), false));
            } else if (CreativePlacementMedia.carouselCannotPublishTo(placements)) {
                // Exactly what attach does: never inherit a carousel's whole mixed-size set.
                entry.setValue(new DesiredTarget(wanted.option(), wanted.optionsJson(), wanted.captionOverride(),
                        List.of(), wanted.format(), true));
            }
        }
    }

    /**
     * An existing destination whose {@code carouselAs} option was just changed gets its media re-selected
     * from the Post's CAROUSEL Creative (the slide images for {@code photos}, the slideshow video for
     * {@code video}) — unless the same request also changed that destination's media, which then stands.
     */
    private void reselectCarouselMediaOnCarouselAsChange(List<Asset> postAssets, Map<String, DesiredTarget> desired,
                                                         Map<String, PostPublishTarget> existingByKey,
                                                         Map<String, List<String>> storedAssetIds) {
        List<CreativePlacementMedia.Placements> placements = null;
        for (Map.Entry<String, DesiredTarget> entry : desired.entrySet()) {
            PostPublishTarget stored = existingByKey.get(entry.getKey());
            DesiredTarget wanted = entry.getValue();
            if (stored == null) {
                continue;
            }
            Object incoming = readOptionsMap(wanted.optionsJson()).get(PublishPlatformRegistry.OPTION_CAROUSEL_AS);
            Object before = readOptionsMap(stored.getPublishOptions()).get(PublishPlatformRegistry.OPTION_CAROUSEL_AS);
            if (incoming == null || Objects.equals(incoming, before)) {
                continue;
            }
            boolean mediaUntouched = !wanted.customMedia()
                    || wanted.assetIds().equals(storedAssetIds.getOrDefault(stored.getId(), List.of()));
            if (!mediaUntouched) {
                continue;
            }
            if (placements == null) {
                placements = creativePlacementMedia.forPostAssets(postAssets.stream()
                        .filter(asset -> AssetService.KIND_FILE.equals(asset.getKind()))
                        .toList());
            }
            PostPublishTarget probe = new PostPublishTarget();
            probe.setPlatform(wanted.option().platform());
            probe.setFormat(wanted.format().name());
            probe.setPublishOptions(wanted.optionsJson());
            for (CreativePlacementMedia.Placements p : placements) {
                if (p.carouselAsFor(probe) == null) {
                    continue;
                }
                List<String> media = p.mediaFor(probe);
                if (!media.isEmpty()) {
                    entry.setValue(new DesiredTarget(wanted.option(), wanted.optionsJson(), wanted.captionOverride(),
                            media, wanted.format(), false));
                }
                break;
            }
        }
    }

    /**
     * The same Instagram alt-text rule attach applies: a lone still from a Creative becomes the new
     * destination's {@code altText} option unless the author already supplied one. A new destination of a
     * CAROUSEL with a track also gets its resolved {@code carouselAs} written, like attach does.
     */
    private static String withCreativeAltText(String optionsJson, List<CreativePlacementMedia.Placements> placements,
                                              PostPublishTarget probe, List<String> media) {
        Map<String, Object> options;
        try {
            options = optionsJson == null || optionsJson.isBlank() ? null
                    : MAPPER.readValue(optionsJson, new TypeReference<Map<String, Object>>() { });
        } catch (Exception e) {
            return optionsJson;
        }
        for (CreativePlacementMedia.Placements p : placements) {
            if (p.mediaFor(probe).isEmpty()) {
                continue;
            }
            String alt = CreativePlacementMedia.hasAltText(options) ? null : p.altTextFor(probe, media);
            String carouselAs = options != null && options.get(PublishPlatformRegistry.OPTION_CAROUSEL_AS) != null
                    ? null : p.carouselAsToPersist(probe);
            if (alt == null && carouselAs == null) {
                return optionsJson;
            }
            Map<String, Object> merged = options == null ? new LinkedHashMap<>() : new LinkedHashMap<>(options);
            if (alt != null) {
                merged.put("altText", alt);
            }
            if (carouselAs != null) {
                merged.put(PublishPlatformRegistry.OPTION_CAROUSEL_AS, carouselAs);
            }
            return canonicalOptions(merged);
        }
        return optionsJson;
    }

    /**
     * The stable form of an options bag: null and blank values dropped, keys sorted, and an empty bag
     * reduced to {@code null}. Without it "did the options change?" would answer yes to a client that
     * re-sent the same choices with the keys in a different order — and knock the Post out of Approved for
     * nothing.
     */
    static String canonicalOptions(Map<String, Object> options) {
        if (options == null || options.isEmpty()) {
            return null;
        }
        Map<String, Object> normalized = new TreeMap<>();
        options.forEach((key, value) -> {
            if (key == null || key.isBlank() || value == null) {
                return;
            }
            if (value instanceof String text && text.isBlank()) {
                return;
            }
            normalized.put(key.trim(), value);
        });
        if (normalized.isEmpty()) {
            return null;
        }
        try {
            return MAPPER.writeValueAsString(normalized);
        } catch (Exception e) {
            throw new BusinessException("Publish options could not be stored: " + e.getMessage());
        }
    }

    /**
     * The same canonical form for what is already on the row. An unreadable stored value is returned
     * verbatim so it compares unequal to anything this service would write, and is therefore rewritten
     * into a readable one on the next save rather than left to rot.
     */
    static String canonicalOptions(String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return canonicalOptions(MAPPER.readValue(json, new TypeReference<Map<String, Object>>() { }));
        } catch (Exception e) {
            return json;
        }
    }

    private PostPublishTarget newRow(WorkItem workItem, DesiredTarget desired) {
        PostPublishTarget target = newRow(workItem, desired.option());
        applyContent(target, desired);
        return target;
    }

    /** Copies a desired destination's content onto its row. The join rows are written separately. */
    private void applyContent(PostPublishTarget target, DesiredTarget desired) {
        target.setPublishOptions(desired.optionsJson());
        target.setCaptionOverride(desired.captionOverride());
        target.setCustomMedia(desired.customMedia());
        target.setFormat(desired.format().name());
        // The lane follows the format: a connected account publishes most formats through the platform's
        // own scheduler, but one the platform cannot schedule (a Facebook story) is held and fired here.
        if (desired.option().lane() != PublishLane.MANUAL) {
            target.setLane(laneFor(desired.option(), desired.format()));
        }
    }

    /**
     * The format a selection asks for, checked against what the platform offers. Absent means feed, which
     * every platform publishes; anything else must be in the platform's {@code formats}.
     */
    private PostFormat resolveFormat(TargetOption option, String requested) {
        PostFormat format;
        try {
            format = PostFormat.parse(requested);
        } catch (IllegalArgumentException e) {
            throw new BusinessException("'" + requested + "' is not a post format — use feed, reel or story");
        }
        PublishPlatform platform = platformRegistry.find(option.platform()).orElse(null);
        if (platform != null && !platform.supports(format)) {
            throw new BusinessException(platform.label() + " does not publish " + format.plural() + "; it offers "
                    + platform.formats().stream().sorted().map(PostFormat::wire)
                            .collect(java.util.stream.Collectors.joining(", ")));
        }
        return format;
    }

    private PublishLane laneFor(TargetOption option, PostFormat format) {
        return platformRegistry.find(option.platform())
                .map(platform -> platform.laneFor(format))
                .orElse(option.lane());
    }

    /**
     * Has anything about what this destination publishes changed? Any yes reverts an approved Post, so the
     * comparison has to be exact in both directions — a client re-sending identical choices must not knock
     * a Post out of Approved, and a real edit must never slip through as a no-op.
     */
    private boolean hasContentChanged(PostPublishTarget existing, DesiredTarget desired,
                                      Map<String, List<String>> storedAssetIds) {
        if (!Objects.equals(canonicalOptions(existing.getPublishOptions()), desired.optionsJson())) {
            return true;
        }
        if (!Objects.equals(blankToNull(existing.getCaptionOverride()), desired.captionOverride())) {
            return true;
        }
        if (existing.isCustomMedia() != desired.customMedia()) {
            return true;
        }
        if (PostFormat.parse(existing.getFormat()) != desired.format()) {
            return true;
        }
        // Only an explicit selection has stored rows to compare; two inheriting targets are equal by
        // definition and need no query.
        return desired.customMedia()
                && !storedAssetIds.getOrDefault(existing.getId(), List.of()).equals(desired.assetIds());
    }

    /**
     * Replaces each target's stored selection with the one it was just given, in a fixed number of statements:
     * one bulk DELETE for every re-written target, then one batched INSERT for all the new rows.
     *
     * <p>Delete-then-insert is deliberate (see the unique position constraint: a reorder that swaps two
     * positions would collide if rows were updated in place). The rows this request already loaded are
     * detached before the insert, since the bulk delete leaves them stale in the persistence context and an
     * insert of the same (target, asset) key would otherwise collide with, or be merged into, the stale copy.
     * Both flushes are explicit: the delete must land before the insert, and the insert after the target
     * rows it references.
     */
    private void rewriteSelections(List<PostPublishTarget> existingTargets, List<PostPublishTarget> targets,
                                   List<PostPublishTargetAsset> loadedRows, Map<String, DesiredTarget> desired) {
        List<String> clear = existingTargets.stream().map(PostPublishTarget::getId).toList();
        if (!clear.isEmpty()) {
            targetAssetRepository.flush();
            if (entityManager != null) {
                loadedRows.forEach(entityManager::detach);
            }
            targetAssetRepository.deleteAllByTargetIdIn(clear);
        }
        List<PostPublishTargetAsset> rows = new ArrayList<>();
        for (PostPublishTarget target : targets) {
            DesiredTarget wanted = desired.get(selectionKey(target.getPlatform(), target.getConnectionId()));
            if (wanted == null || !wanted.customMedia()) {
                continue;
            }
            List<String> assetIds = wanted.assetIds();
            for (int position = 0; position < assetIds.size(); position++) {
                rows.add(new PostPublishTargetAsset(target.getId(), assetIds.get(position), position));
            }
        }
        if (!rows.isEmpty()) {
            targetAssetRepository.flush();
            targetAssetRepository.saveAll(rows);
        }
    }

    /**
     * The Post's own file assets, in the client's order, de-duplicated.
     *
     * @throws BusinessException when an id is not a file asset of this Work Item — the same generic refusal
     *                           the destination check gives, so the endpoint cannot be used to probe which
     *                           assets exist on someone else's Post
     */
    private List<String> resolveAssetIds(Set<String> selectable, List<String> requested) {
        if (requested == null || requested.isEmpty()) {
            return List.of();
        }
        List<String> resolved = new ArrayList<>();
        for (String assetId : requested) {
            if (assetId == null || assetId.isBlank()) {
                continue;
            }
            if (!selectable.contains(assetId)) {
                throw new BusinessException("Not a media asset on this Post");
            }
            if (!resolved.contains(assetId)) {
                resolved.add(assetId);
            }
        }
        return List.copyOf(resolved);
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    private PostPublishTarget newRow(WorkItem workItem, TargetOption option) {
        PostPublishTarget target = new PostPublishTarget();
        target.setWorkItem(workItem);
        target.setConnectorId(option.connectorId());
        target.setConnectionId(option.connectionId());
        target.setPlatform(option.platform());
        target.setPlatformAccountLabel(option.label());
        target.setLane(option.lane());
        target.setState(PostPublishTargetState.PENDING);
        // The Work Item's scheduled time is the source of truth for when the whole Post fires; each target
        // carries its own copy because the schedulers poll targets, not items.
        target.setFireTime(workItem.getScheduledFor());
        target.setIdempotencyKey(idempotencyKey(workItem.getId(), option));
        return target;
    }

    /**
     * The at-most-once anchor. Readable prefix for operators, random suffix for correctness: a target that
     * was published, deselected and selected again is a genuinely new publish, and reusing a deterministic
     * key would make {@code ActionInvocationService}'s claim-or-return replay the old invocation's result
     * instead of posting.
     */
    private static String idempotencyKey(String workItemId, TargetOption option) {
        return "pub:" + workItemId + ":" + option.platform() + ":"
                + (option.connectionId() == null ? MANUAL_KEY : option.connectionId())
                + ":" + UUID.randomUUID();
    }

    private List<TargetOption> deriveOptions(String projectId) {
        List<TargetOption> options = new ArrayList<>();
        // ONE query for every publishing connector, selecting only the columns a picker needs: the full rows carry
        // the encrypted access, refresh and webhook tokens, which nothing here reads.
        Map<String, List<ConnectionRepository.PublishableConnection>> connections = activeConnections(projectId);
        for (ConnectionRepository.PublishableConnection connection : connections.getOrDefault(CONNECTOR_META, List.of())) {
            Map<String, Object> config = parseConfig(connection.getConfigJson());
            if (stringValue(config, CONFIG_PAGE_ID) == null) {
                continue;
            }
            String pageName = stringValue(config, CONFIG_PAGE_NAME);
            options.add(option(connection, platformRegistry.require(PLATFORM_FACEBOOK),
                    pageName != null ? pageName : stringValue(config, CONFIG_PAGE_ID)));

            if (stringValue(config, CONFIG_IG_ACCOUNT_ID) != null) {
                String username = stringValue(config, CONFIG_IG_USERNAME);
                options.add(option(connection, platformRegistry.require(PLATFORM_INSTAGRAM),
                        username != null ? "@" + username : stringValue(config, CONFIG_IG_ACCOUNT_ID)));
            }
        }
        for (ConnectionRepository.PublishableConnection connection : connections.getOrDefault(CONNECTOR_YOUTUBE, List.of())) {
            Map<String, Object> config = parseConfig(connection.getConfigJson());
            String title = stringValue(config, CONFIG_CHANNEL_TITLE);
            options.add(option(connection, platformRegistry.require(PLATFORM_YOUTUBE),
                    title != null ? title : stringValue(config, CONFIG_CHANNEL_ID)));
        }
        for (ConnectionRepository.PublishableConnection connection : connections.getOrDefault(CONNECTOR_TIKTOK, List.of())) {
            Map<String, Object> config = parseConfig(connection.getConfigJson());
            String nickname = stringValue(config, CONFIG_CREATOR_NICKNAME);
            options.add(option(connection, platformRegistry.require(PLATFORM_TIKTOK),
                    nickname != null ? nickname : stringValue(config, CONFIG_CREATOR_USERNAME),
                    stringListValue(config, PublishOptionsValidator.CONFIG_PRIVACY_LEVEL_OPTIONS),
                    nickname, creatorFlags(config), tiktokAppEnvironment(config), null));
        }
        for (ConnectionRepository.PublishableConnection connection : connections.getOrDefault(CONNECTOR_PINTEREST, List.of())) {
            Map<String, Object> config = parseConfig(connection.getConfigJson());
            String username = stringValue(config, CONFIG_PINTEREST_USERNAME);
            options.add(option(connection, platformRegistry.require(PLATFORM_PINTEREST),
                    username != null ? "@" + username : null, null, null, new Object[4], null,
                    boards(config)));
        }
        // Manual destinations last, and always, one per platform the pipeline knows. Offering them even to
        // a fully connected project is deliberate rather than a fallback: a post that has to go out
        // through a personal account, a Story, or any surface a platform API does not reach still belongs
        // on the calendar, under the same review gate, with everything else. Unlike the automated options
        // these are derived from nothing and can never be absent — the lane has to work where there is no
        // connection to derive anything from.
        for (PublishPlatform platform : platformRegistry.all()) {
            options.add(new TargetOption(platform.id(), null, null, platform.manualLabel(),
                    PublishLane.MANUAL, null, null, null, null, null, optionKeys(platform), formats(platform),
                    null, null, null, null, null, null));
        }
        return List.copyOf(options);
    }

    private static TargetOption option(ConnectionRepository.PublishableConnection connection, PublishPlatform platform,
                                       String label) {
        return option(connection, platform, label, null, null, new Object[4], null, null);
    }

    /** The boards cached on a Pinterest connection, in Pinterest's order; null when never cached. */
    private static List<Board> boards(Map<String, Object> config) {
        if (!(config.get(PublishOptionsValidator.CONFIG_BOARDS) instanceof List<?> rows)) {
            return null;
        }
        List<Board> boards = new ArrayList<>();
        for (Object row : rows) {
            if (row instanceof Map<?, ?> map && map.get("id") instanceof String id && !id.isBlank()) {
                boards.add(new Board(id, map.get("name") instanceof String name ? name : id,
                        map.get("privacy") instanceof String privacy ? privacy : null));
            }
        }
        return List.copyOf(boards);
    }

    /** The creator's cached interaction switches and duration cap; null entries are unknown. */
    private static Object[] creatorFlags(Map<String, Object> config) {
        return new Object[] {
                config.get("commentDisabled") instanceof Boolean flag ? flag : null,
                config.get("duetDisabled") instanceof Boolean flag ? flag : null,
                config.get("stitchDisabled") instanceof Boolean flag ? flag : null,
                config.get("maxVideoPostDurationSec") instanceof Number number ? number.intValue() : null};
    }

    private static TargetOption option(ConnectionRepository.PublishableConnection connection, PublishPlatform platform,
                                       String label, List<String> privacyLevelOptions, String creatorNickname,
                                       Object[] creatorFlags, String appEnvironment, List<Board> boards) {
        return new TargetOption(platform.id(), connection.getConnectorId(), connection.getId(),
                label != null ? label : fallbackLabel(connection),
                platform.automatedLane(), connection.getHealthStatus(), connection.getHealthMessage(),
                connection.getHealthDetail(),
                privacyLevelOptions, creatorNickname, optionKeys(platform), formats(platform),
                (Boolean) creatorFlags[0], (Boolean) creatorFlags[1], (Boolean) creatorFlags[2],
                (Integer) creatorFlags[3], appEnvironment, boards);
    }

    /** Which platform app authorized a TikTok connection; no stored value is a production one, an unrecognised one is null. */
    private static String tiktokAppEnvironment(Map<String, Object> config) {
        return ConnectionEnvironment.of(config).wire();
    }

    /** The formats this platform publishes, on the wire (feed, reel, story) in enum order. */
    private static List<String> formats(PublishPlatform platform) {
        return platform.formats().stream().sorted().map(PostFormat::wire).toList();
    }

    private static List<String> optionKeys(PublishPlatform platform) {
        List<String> keys = new ArrayList<>(platform.optionParams().keySet());
        if (PublishPlatformRegistry.acceptsConductorOnlyOption(platform.id(), PublishPlatformRegistry.OPTION_CAROUSEL_AS)) {
            keys.add(PublishPlatformRegistry.OPTION_CAROUSEL_AS);
        }
        return List.copyOf(keys);
    }

    /** Never leave a row unlabelled: an account with no name still has to be pickable. */
    private static String fallbackLabel(ConnectionRepository.PublishableConnection connection) {
        String displayLabel = connection.getDisplayLabel();
        return displayLabel != null && !displayLabel.isBlank() ? displayLabel : connection.getId();
    }

    /**
     * ACTIVE rows only, in a stable order. The DB returns rows in no defined order, and an unstable order
     * would reshuffle a picker's rows between renders.
     */
    private Map<String, List<ConnectionRepository.PublishableConnection>> activeConnections(String projectId) {
        return connectionRepository.findPublishableByProjectIdAndConnectorIdIn(projectId,
                        List.of(CONNECTOR_META, CONNECTOR_YOUTUBE, CONNECTOR_TIKTOK, CONNECTOR_PINTEREST)).stream()
                .filter(c -> ACTIVE.equals(c.getStatus()))
                .sorted(Comparator.comparing(ConnectionRepository.PublishableConnection::getId))
                .collect(Collectors.groupingBy(ConnectionRepository.PublishableConnection::getConnectorId,
                        LinkedHashMap::new, Collectors.toList()));
    }

    /**
     * A stable order for a set the DB returns unordered. {@code nullsFirst} is load-bearing rather than
     * defensive: a MANUAL target's connection id is null, and the natural comparator throws on null, so
     * without it every read of a Post carrying a manual destination would fail.
     */
    private static List<PostPublishTarget> sorted(List<PostPublishTarget> targets) {
        return targets.stream()
                .sorted(Comparator.comparing(PostPublishTarget::getPlatform)
                        .thenComparing(PostPublishTarget::getConnectionId,
                                Comparator.nullsFirst(Comparator.naturalOrder())))
                .toList();
    }

    /**
     * A target's identity for diffing: the platform plus the account behind it.
     *
     * <p>The delimiter is a control character, not a space, so the two fields cannot be confused for one
     * another — no platform ending in a space can collide with a connection id starting with one. It is
     * {@code \u001F} (ASCII unit separator) rather than a literal NUL: a NUL byte in the source makes the
     * entire file binary to grep and ripgrep, which silently drop it from every search result.
     *
     * <p>A MANUAL target has no account, so it keys on the {@link #MANUAL_KEY} sentinel rather than on the
     * string "null" — one manual destination per platform, which is what the partial unique index
     * enforces in the DB.
     */
    private static String selectionKey(String platform, String connectionId) {
        return platform + KEY_DELIMITER + (connectionId == null ? MANUAL_KEY : connectionId);
    }

    private static Map<String, Object> parseConfig(String json) {
        if (json == null || json.isBlank()) {
            return Map.of();
        }
        try {
            return MAPPER.readValue(json, new TypeReference<Map<String, Object>>() { });
        } catch (Exception e) {
            return Map.of();
        }
    }

    private static String stringValue(Map<String, Object> config, String key) {
        Object value = config.get(key);
        if (value == null) {
            return null;
        }
        String text = value.toString();
        return text.isBlank() ? null : text;
    }

    /**
     * A cached list of strings off the connection config, or null when there is nothing usable there —
     * absent, not a list, or empty once blanks are dropped. All three are the same fact for a caller
     * ("this account's options were never cached"), and collapsing them keeps a client from telling an
     * empty list apart from a missing one and offering an empty picker as if it were a real choice.
     */
    private static List<String> stringListValue(Map<String, Object> config, String key) {
        if (!(config.get(key) instanceof List<?> values)) {
            return null;
        }
        List<String> texts = values.stream()
                .filter(Objects::nonNull)
                .map(Object::toString)
                .filter(text -> !text.isBlank())
                .toList();
        return texts.isEmpty() ? null : texts;
    }

    /** A non-member must not be able to tell a project apart from one that does not exist. */
    private void verifyMembership(String projectId, User caller) {
        if (caller == null || !projectSecurityService.isProjectMember(projectId, caller.getId())) {
            throw new EntityNotFoundException("Project not found");
        }
    }

    private WorkItem findWorkItemInProject(String projectId, String workItemId) {
        return workItemRepository.findById(workItemId)
                .filter(item -> item.getProject() != null && projectId.equals(item.getProject().getId()))
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
    }
}
