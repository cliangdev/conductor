package com.conductor.integration.media;

import com.conductor.entity.Asset;
import com.conductor.repository.AssetRepository;
import com.conductor.service.AssetService;
import com.conductor.service.StorageService;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The production resolver: confirmed file uploads on the Work Item, signed for reading now. Only
 * {@code UPLOADED} assets with a stored {@code gcs_path} qualify — a {@code PENDING} row names an
 * object that may not exist, and handing a platform a URL to nothing fails the post at fire time.
 *
 * <p>Shared by every connector that hands a platform signed read URLs (Meta, Pinterest), so the asset
 * filtering and the signing live in one place.
 */
public final class AssetPublishMediaResolver implements PublishMediaResolver {

    /**
     * Signed-read lifetime. Longer than the 15-minute preview URL because a platform may still be pulling a
     * large video minutes after the call, and short enough that the URL is useless by the next
     * scheduled post.
     */
    static final int MEDIA_URL_EXPIRY_MINUTES = 60;

    private final AssetRepository assetRepository;
    private final StorageService storageService;

    public AssetPublishMediaResolver(AssetRepository assetRepository, StorageService storageService) {
        this.assetRepository = assetRepository;
        this.storageService = storageService;
    }

    @Override
    public List<PublishMedia> resolve(String workItemId) {
        return resolve(workItemId, List.of());
    }

    @Override
    public List<PublishMedia> resolve(String workItemId, List<String> assetIds) {
        if (workItemId == null || workItemId.isBlank()) {
            return List.of();
        }
        List<Asset> publishable = assetRepository.findAllByWorkItemId(workItemId).stream()
                .filter(AssetService::isUploadedFile)
                .filter(asset -> asset.getGcsPath() != null && !asset.getGcsPath().isBlank())
                .sorted(AssetService.PUBLISH_ORDER)
                .toList();
        if (assetIds != null && !assetIds.isEmpty()) {
            // The caller's order, not upload order: this is the destination's chosen sequence, and
            // Instagram crops the whole carousel to whatever comes first.
            Map<String, Asset> byId = new LinkedHashMap<>();
            publishable.forEach(asset -> byId.put(asset.getId(), asset));
            publishable = assetIds.stream().map(byId::get).filter(java.util.Objects::nonNull).toList();
        }
        return publishable.stream()
                .map(asset -> new PublishMedia(
                        storageService.generateSignedUrl(asset.getGcsPath(), MEDIA_URL_EXPIRY_MINUTES),
                        asset.getGcsPath(), asset.getContentType(), asset.getSizeBytes()))
                .filter(media -> media.url() != null && !media.url().isBlank())
                .toList();
    }

    @Override
    public byte[] download(PublishMedia media) {
        return storageService.download(media.gcsPath());
    }
}
