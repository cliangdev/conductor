package com.conductor.service.view;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * A document with its content and (optionally) a freshly-minted signed storage URL. Assembled inside the service
 * transaction — the signed URL is generated there — so controllers can map it to their API DTO directly.
 */
public record DocumentView(
        String id,
        String workItemId,
        String filename,
        String contentType,
        OffsetDateTime createdAt,
        String content,
        String storagePath,
        String storageUrl,
        OffsetDateTime storageUrlExpiresAt,
        OffsetDateTime updatedAt,
        String contentHash,
        List<String> pastFilenames) {

    /** A view without past names: everything but the list endpoint. */
    public DocumentView(String id, String workItemId, String filename, String contentType, OffsetDateTime createdAt,
                        String content, String storagePath, String storageUrl, OffsetDateTime storageUrlExpiresAt,
                        OffsetDateTime updatedAt, String contentHash) {
        this(id, workItemId, filename, contentType, createdAt, content, storagePath, storageUrl, storageUrlExpiresAt,
                updatedAt, contentHash, List.of());
    }
}
