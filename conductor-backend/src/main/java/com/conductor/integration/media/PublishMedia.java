package com.conductor.integration.media;

import java.util.Locale;

/**
 * One piece of publishable media, with a read URL the platform can fetch. {@code gcsPath} is kept alongside
 * it because Facebook's resumable video upload sends bytes rather than a URL.
 */
public record PublishMedia(String url, String gcsPath, String contentType, Long sizeBytes) {

    public boolean isVideo() {
        return contentType != null && contentType.toLowerCase(Locale.ROOT).startsWith("video/");
    }

    public boolean isImage() {
        return contentType != null && contentType.toLowerCase(Locale.ROOT).startsWith("image/");
    }
}
