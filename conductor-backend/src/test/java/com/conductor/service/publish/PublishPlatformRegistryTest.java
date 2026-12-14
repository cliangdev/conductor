package com.conductor.service.publish;

import com.conductor.entity.PublishLane;
import com.conductor.workflow.lifecycle.Statechart;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Pins the registry to the literal values the eleven per-platform tables it replaced used to carry, so a
 * refactor that changes an action id, a label or a lane fails here rather than at a platform.
 */
class PublishPlatformRegistryTest {

    private final PublishPlatformRegistry registry = new PublishPlatformRegistry();

    @Test
    void listsThePlatformsInPickerOrder() {
        assertThat(registry.ids()).containsExactly("facebook", "instagram", "youtube", "tiktok", "pinterest");
        assertThat(registry.all()).extracting(PublishPlatform::label)
                .containsExactly("Facebook", "Instagram", "YouTube", "TikTok", "Pinterest");
        assertThat(registry.all()).extracting(PublishPlatform::manualLabel)
                .containsExactly("Facebook (manual)", "Instagram (manual)", "YouTube (manual)", "TikTok (manual)",
                        "Pinterest (manual)");
        assertThat(registry.all()).extracting(PublishPlatform::assetType)
                .containsExactly("facebook_post", "instagram_post", "youtube_video", "tiktok_post", "pinterest_pin");
    }

    @Test
    void lanesAndConnectorsMatchThePipeline() {
        assertThat(registry.require("facebook").automatedLane()).isEqualTo(PublishLane.NATIVE);
        assertThat(registry.require("youtube").automatedLane()).isEqualTo(PublishLane.NATIVE);
        assertThat(registry.require("instagram").automatedLane()).isEqualTo(PublishLane.APP_MANAGED);
        assertThat(registry.require("tiktok").automatedLane()).isEqualTo(PublishLane.APP_MANAGED);
        assertThat(registry.nativePlatforms()).extracting(PublishPlatform::id).containsExactly("facebook", "youtube");
        assertThat(registry.require("facebook").connectorId()).isEqualTo("meta");
        assertThat(registry.require("instagram").connectorId()).isEqualTo("meta");
        assertThat(registry.require("youtube").connectorId()).isEqualTo("youtube");
        assertThat(registry.require("tiktok").connectorId()).isEqualTo("tiktok");
    }

    @Test
    void publishActionsCarryTheConnectorsOwnVocabulary() {
        PublishPlatform.PublishAction facebook = registry.require("facebook").publish();
        assertThat(facebook.actionId()).isEqualTo("publish_facebook_post");
        assertThat(facebook.captionParam()).isEqualTo("message");
        assertThat(facebook.postIdOutputKey()).isEqualTo("post_id");
        assertThat(facebook.scheduleParam()).isEqualTo("scheduled_publish_time");

        PublishPlatform.PublishAction instagram = registry.require("instagram").publish();
        assertThat(instagram.actionId()).isEqualTo("publish_instagram_media");
        assertThat(instagram.captionParam()).isEqualTo("caption");
        assertThat(instagram.postIdOutputKey()).isEqualTo("media_id");
        assertThat(instagram.scheduleParam()).isNull();

        PublishPlatform.PublishAction youtube = registry.require("youtube").publish();
        assertThat(youtube.actionId()).isEqualTo("publish_video");
        assertThat(youtube.captionParam()).isEqualTo("description");
        assertThat(youtube.extras()).containsExactlyEntriesOf(Map.of("privacy_status", "private"));
        assertThat(youtube.postIdOutputKey()).isEqualTo("video_id");
        assertThat(youtube.scheduleParam()).isEqualTo("publish_at");

        PublishPlatform.PublishAction tiktok = registry.require("tiktok").publish();
        assertThat(tiktok.actionId()).isEqualTo("publish_video");
        assertThat(tiktok.captionParam()).isEqualTo("title");
        assertThat(tiktok.copyAliases()).containsEntry("description", PublishPlatform.CopySource.CAPTION)
                .containsEntry("headline", PublishPlatform.CopySource.TITLE);
        assertThat(tiktok.postIdOutputKey()).isEqualTo("post_id");
    }

    @Test
    void pinterestIsAnAppManagedFeedOnlyPlatformWithItsOwnVocabulary() {
        PublishPlatform pinterest = registry.require("pinterest");
        assertThat(pinterest.connectorId()).isEqualTo("pinterest");
        assertThat(pinterest.automatedLane()).isEqualTo(PublishLane.APP_MANAGED);
        assertThat(pinterest.isNative()).isFalse();
        assertThat(pinterest.publish().actionId()).isEqualTo("publish_pin");
        assertThat(pinterest.publish().captionParam()).isEqualTo("description");
        assertThat(pinterest.publish().copyAliases()).containsExactlyEntriesOf(
                Map.of("title", PublishPlatform.CopySource.TITLE));
        assertThat(pinterest.publish().postIdOutputKey()).isEqualTo("pin_id");
        assertThat(pinterest.publish().scheduleParam()).isNull();
        assertThat(pinterest.revoke()).isNull();
        assertThat(pinterest.confirm()).isNull();
        // One analytics call per Pin against a 60/min budget: 20 Pins an action call, never more.
        assertThat(pinterest.metrics().actionId()).isEqualTo("get_pin_metrics");
        assertThat(pinterest.metrics().maxBatch()).isEqualTo(20);
        assertThat(pinterest.gates()).containsExactly(PublishPlatform.Gate.BOARD_REQUIRED);
        assertThat(pinterest.formats()).containsExactly(PostFormat.FEED);
        assertThat(pinterest.minLead()).isEqualTo(PublishPlatformRegistry.APP_MANAGED_MIN_LEAD);
        assertThat(pinterest.optionParams()).containsExactly(
                Map.entry("boardId", "board_id"),
                Map.entry("link", "link"),
                Map.entry("altText", "alt_text"),
                Map.entry("aiModified", "ai_modified"));
        // No slideshow video exists for Pinterest yet, so carouselAs has no meaning there.
        assertThat(PublishPlatformRegistry.acceptsConductorOnlyOption("pinterest",
                PublishPlatformRegistry.OPTION_CAROUSEL_AS)).isFalse();
    }

    @Test
    void nativePlatformsCarryRevokeAndConfirmActions() {
        PublishPlatform facebook = registry.require("facebook");
        assertThat(facebook.revoke().actionId()).isEqualTo("delete_facebook_post");
        assertThat(facebook.revoke().idParam()).isEqualTo("post_id");
        assertThat(facebook.revoke().clearedOnRevoke()).isEmpty();
        assertThat(facebook.confirm().actionId()).isEqualTo("get_facebook_post");
        assertThat(facebook.confirm().postIdParam()).isEqualTo("post_id");
        assertThat(facebook.confirm().liveness().apply(Map.of("is_published", true))).isTrue();
        assertThat(facebook.confirm().liveness().apply(Map.of("is_published", false))).isFalse();
        assertThat(facebook.confirm().liveness().apply(Map.of())).isNull();

        PublishPlatform youtube = registry.require("youtube");
        assertThat(youtube.revoke().actionId()).isEqualTo("unpublish_video");
        assertThat(youtube.revoke().extras()).containsExactlyEntriesOf(Map.of("privacy_status", "private"));
        assertThat(youtube.revoke().clearedOnRevoke()).containsExactly("publish_at");
        assertThat(youtube.confirm().actionId()).isEqualTo("get_video_status");
        assertThat(youtube.confirm().liveness().apply(Map.of("privacy_status", "public"))).isTrue();
        assertThat(youtube.confirm().liveness().apply(Map.of("privacy_status", "private"))).isFalse();
        assertThat(youtube.confirm().liveness().apply(Map.of("status", "processing"))).isFalse();
        assertThat(youtube.confirm().liveness().apply(Map.of("status", "who knows"))).isNull();

        assertThat(registry.require("instagram").revoke()).isNull();
        assertThat(registry.require("instagram").confirm()).isNull();
        assertThat(registry.require("tiktok").revoke()).isNull();
        assertThat(registry.require("tiktok").confirm()).isNull();
    }

    @Test
    void tiktokOptionParamsKeepTheSpecsOrder() {
        assertThat(registry.require("tiktok").optionParams()).containsExactly(
                Map.entry("privacyLevel", "privacy_level"),
                Map.entry("disableComment", "disable_comment"),
                Map.entry("disableDuet", "disable_duet"),
                Map.entry("disableStitch", "disable_stitch"),
                Map.entry("brandContentToggle", "brand_content_toggle"),
                Map.entry("brandOrganicToggle", "brand_organic_toggle"),
                Map.entry("isAigc", "is_aigc"),
                Map.entry("videoCoverTimestampMs", "video_cover_timestamp_ms"),
                Map.entry("autoAddMusic", "auto_add_music"),
                Map.entry("photoCoverIndex", "photo_cover_index"));
        assertThat(registry.require("facebook").optionParams()).isEmpty();
        // Instagram's and YouTube's keys are pinned, in order, by optionKeys_coverEveryPlatformsOptions_inSpecOrder.
    }

    @Test
    void gatesAreDeclaredPerPlatform_tiktokOwnsTheCreatorGatesAndPinterestTheBoardGate() {
        PublishPlatform tiktok = registry.require("tiktok");
        assertThat(tiktok.has(PublishPlatform.Gate.PRIVACY_LEVEL)).isTrue();
        assertThat(tiktok.has(PublishPlatform.Gate.CREATOR_CONSENT)).isTrue();
        assertThat(tiktok.has(PublishPlatform.Gate.CREATOR_DURATION_CAP)).isTrue();
        assertThat(tiktok.has(PublishPlatform.Gate.BOARD_REQUIRED)).isFalse();
        assertThat(registry.require("pinterest").has(PublishPlatform.Gate.BOARD_REQUIRED)).isTrue();
        assertThat(registry.require("pinterest").has(PublishPlatform.Gate.PRIVACY_LEVEL)).isFalse();
        for (String other : List.of("facebook", "instagram", "youtube")) {
            assertThat(registry.require(other).gates()).as(other).isEmpty();
        }
    }

    @Test
    void leadsAndWindowsMatchTheNativeHandoff() {
        PublishPlatform facebook = registry.require("facebook");
        assertThat(facebook.minLead()).isEqualTo(Duration.ofMinutes(10));
        assertThat(facebook.maxLead()).isEqualTo(Duration.ofDays(75));
        assertThat(registry.require("youtube").minLead()).isEqualTo(Duration.ZERO);
        assertThat(registry.require("youtube").maxLead()).isEqualTo(Duration.ofHours(24));
        assertThat(registry.require("instagram").minLead()).isEqualTo(Duration.ofMinutes(1));
        assertThat(registry.require("tiktok").minLead()).isEqualTo(Duration.ofMinutes(1));
        assertThat(facebook.minLead(PublishLane.MANUAL)).isEqualTo(Duration.ZERO);

        OffsetDateTime now = OffsetDateTime.of(2026, 9, 4, 12, 0, 0, 0, ZoneOffset.UTC);
        PublishPlatform.HandoffWindow window = facebook.window();
        assertThat(window.accepts(now, now.plusMinutes(9))).isFalse();
        assertThat(window.tooSoon(now, now.plusMinutes(9))).isTrue();
        assertThat(window.accepts(now, now.plusMinutes(10))).isTrue();
        assertThat(window.accepts(now, now.plusDays(75))).isTrue();
        assertThat(window.tooFarOut(now, now.plusDays(76))).isTrue();
        // A reel has a shorter ceiling on Facebook's side than a feed post.
        assertThat(facebook.windowFor(PostFormat.REEL).accepts(now, now.plusDays(29))).isTrue();
        assertThat(facebook.windowFor(PostFormat.REEL).tooFarOut(now, now.plusDays(30))).isTrue();
        // YouTube schedules any distance ahead, but the upload waits until the day before (upload cap).
        assertThat(registry.require("youtube").window().accepts(now, now.plusHours(24))).isTrue();
        assertThat(registry.require("youtube").window().tooFarOut(now, now.plusHours(25))).isTrue();
        assertThat(window.accepts(now, null)).isFalse();
    }

    @Test
    void lookupIsCaseAndWhitespaceInsensitive() {
        assertThat(registry.find(" TikTok ")).map(PublishPlatform::id).contains("tiktok");
        assertThat(registry.find(null)).isEmpty();
        assertThat(registry.find("   ")).isEmpty();
        assertThat(registry.find("mastodon")).isEmpty();
        assertThat(registry.labelOf("youtube")).isEqualTo("YouTube");
        assertThat(registry.labelOf("mastodon")).isEqualTo("mastodon");
        assertThat(registry.labelOf(null)).isNull();
        assertThatThrownBy(() -> registry.require("mastodon")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void anAssetTypeNamesAPlatformByItsHead() throws Exception {
        assertThat(registry.namesPlatform("instagram_post")).isTrue();
        assertThat(registry.namesPlatform("youtube")).isTrue();
        assertThat(registry.namesPlatform("YouTube_Video")).isTrue();
        assertThat(registry.namesPlatform("github_pr")).isFalse();
        assertThat(registry.namesPlatform(null)).isFalse();
        assertThat(registry.namesPlatform("")).isFalse();

        ObjectMapper mapper = new ObjectMapper();
        Statechart marketing = Statechart.parse(mapper.readTree(
                getClass().getResourceAsStream("/schema/examples/marketing.workflow.json")));
        Statechart engineering = Statechart.parse(mapper.readTree(
                getClass().getResourceAsStream("/schema/examples/engineering.workflow.json")));
        assertThat(registry.declaresPublishing(marketing)).isTrue();
        assertThat(registry.declaresPublishing(engineering)).isFalse();
        assertThat(registry.declaresPublishing(null)).isFalse();
    }

    // ---- formats: which shapes each platform publishes, on which lane, with which ceiling ----

    @Test
    void metaPlatformsOfferReelsAndStories_othersFeedOnly() {
        assertThat(registry.require("facebook").formats())
                .containsExactlyInAnyOrder(PostFormat.FEED, PostFormat.REEL, PostFormat.STORY);
        assertThat(registry.require("instagram").formats())
                .containsExactlyInAnyOrder(PostFormat.FEED, PostFormat.REEL, PostFormat.STORY);
        assertThat(registry.require("youtube").formats()).containsExactly(PostFormat.FEED);
        assertThat(registry.require("tiktok").formats()).containsExactly(PostFormat.FEED);
        assertThat(registry.require("tiktok").supports(PostFormat.STORY)).isFalse();
    }

    @Test
    void facebookStory_isHeldByConductor_becauseFacebookCannotScheduleOne() {
        PublishPlatform facebook = registry.require("facebook");
        assertThat(facebook.laneFor(PostFormat.FEED)).isEqualTo(PublishLane.NATIVE);
        assertThat(facebook.laneFor(PostFormat.REEL)).isEqualTo(PublishLane.NATIVE);
        assertThat(facebook.laneFor(PostFormat.STORY)).isEqualTo(PublishLane.APP_MANAGED);
        assertThat(registry.require("instagram").laneFor(PostFormat.STORY)).isEqualTo(PublishLane.APP_MANAGED);
    }

    @Test
    void aHeldFacebookStory_needsOnlyTheDispatchLead_notFacebooksNativeFloor() {
        PublishPlatform facebook = registry.require("facebook");
        assertThat(facebook.minLead(PublishLane.NATIVE)).isEqualTo(Duration.ofMinutes(10));
        assertThat(facebook.minLead(PublishLane.APP_MANAGED)).isEqualTo(PublishPlatform.HELD_MIN_LEAD);
        assertThat(facebook.minLead(PublishLane.MANUAL)).isEqualTo(Duration.ZERO);
        // Instagram is app-managed by nature: its own one-minute lead stands.
        assertThat(registry.require("instagram").minLead(PublishLane.APP_MANAGED)).isEqualTo(Duration.ofMinutes(1));
    }

    @Test
    void facebookReels_scheduleAtMost29DaysOut_feedPosts75() {
        PublishPlatform facebook = registry.require("facebook");
        assertThat(facebook.maxLeadFor(PostFormat.FEED)).isEqualTo(Duration.ofDays(75));
        assertThat(facebook.maxLeadFor(PostFormat.REEL)).isEqualTo(Duration.ofDays(29));
        assertThat(facebook.windowFor(PostFormat.REEL).maxLead()).isEqualTo(Duration.ofDays(29));
        assertThat(facebook.windowFor(null).maxLead()).isEqualTo(Duration.ofDays(75));
    }

    @Test
    void optionKeys_coverEveryPlatformsOptions_inSpecOrder() {
        assertThat(registry.require("instagram").optionParams().keySet())
                .containsExactly("shareToFeed", "collaborators", "altText", "coverAssetId", "audioName");
        assertThat(registry.require("youtube").optionParams().keySet())
                .containsExactly("notifySubscribers", "madeForKids", "containsSyntheticMedia", "playlistIds",
                        "thumbnailAssetId");
        assertThat(registry.require("tiktok").optionParams())
                .containsEntry("isAigc", "is_aigc")
                .containsEntry("videoCoverTimestampMs", "video_cover_timestamp_ms")
                .containsEntry("autoAddMusic", "auto_add_music")
                .containsEntry("photoCoverIndex", "photo_cover_index");
        assertThat(registry.require("facebook").optionParams()).isEmpty();
    }

    @Test
    void carouselAs_isAConductorOnlyOptionOnFourPlatformsAndNeverAConnectorParam() {
        for (String platform : List.of("tiktok", "instagram", "facebook", "youtube")) {
            assertThat(PublishPlatformRegistry.acceptsConductorOnlyOption(platform, "carouselAs")).isTrue();
            // Not an optionParams entry, so PublishInputBuilder (which iterates optionParams) never sends it.
            assertThat(registry.require(platform).optionParams()).doesNotContainKey("carouselAs");
        }
        assertThat(PublishPlatformRegistry.acceptsConductorOnlyOption("linkedin", "carouselAs")).isFalse();
        assertThat(PublishPlatformRegistry.acceptsConductorOnlyOption("tiktok", "autoAddMusic")).isFalse();
    }

    @Test
    void postFormat_parsesLeniently_andRejectsUnknown() {
        assertThat(PostFormat.parse(null)).isEqualTo(PostFormat.FEED);
        assertThat(PostFormat.parse("  ")).isEqualTo(PostFormat.FEED);
        assertThat(PostFormat.parse("story")).isEqualTo(PostFormat.STORY);
        assertThat(PostFormat.parse("Reel")).isEqualTo(PostFormat.REEL);
        assertThat(PostFormat.REEL.wire()).isEqualTo("reel");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> PostFormat.parse("live"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
