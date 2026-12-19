package com.conductor.integration.media;

import java.util.List;

/**
 * How a publisher turns a Work Item handle into media a platform can fetch.
 *
 * <p><b>Every URL this returns must be minted by the call itself.</b> The publish payload carries a
 * {@code work_item_id}, never a media URL, precisely so the signed read URL is created at fire time:
 * the platform fetches the bytes during the publish call, and a URL signed when a human
 * approved the post — possibly days earlier — would have expired by then.
 */
public interface PublishMediaResolver {

    /** This Work Item's uploaded media, in upload order, each with a freshly signed read URL. */
    List<PublishMedia> resolve(String workItemId);

    /**
     * Exactly {@code assetIds}, in that order — what one destination chose to publish. Falls back to
     * {@link #resolve(String)} when the list is empty, which is how an inheriting target reaches the
     * Post's whole set.
     *
     * <p>Order is preserved because the caller's order is the post's order: Instagram crops every
     * carousel item to the first one's aspect ratio.
     */
    default List<PublishMedia> resolve(String workItemId, List<String> assetIds) {
        return resolve(workItemId);
    }

    /** The raw bytes behind a resolved item, for the upload paths that send content instead of a URL. */
    default byte[] download(PublishMedia media) {
        throw new IllegalStateException("This resolver cannot read media bytes for upload");
    }
}
