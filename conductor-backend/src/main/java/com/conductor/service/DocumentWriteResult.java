package com.conductor.service;

import java.time.OffsetDateTime;

/**
 * What a Work Item document write answers with, built from the entity inside the write's own transaction so it
 * can never carry another writer's hash. {@code updatedAt} is the flushed value, and for an identical-content
 * no-op it is the row's unchanged one.
 * {@code contentType} and {@code createdAt} let the HTTP layer answer without re-reading the row.
 */
public record DocumentWriteResult(String id, String contentHash, OffsetDateTime updatedAt, boolean created,
                                  String contentType, OffsetDateTime createdAt, boolean legacyOverwrite,
                                  DocumentVersionService.Summary recorded) {

    public DocumentWriteResult(String id, String contentHash, OffsetDateTime updatedAt, boolean created,
                               String contentType, OffsetDateTime createdAt, boolean legacyOverwrite) {
        this(id, contentHash, updatedAt, created, contentType, createdAt, legacyOverwrite, null);
    }

    public DocumentWriteResult(String id, String contentHash, OffsetDateTime updatedAt, boolean created,
                               String contentType, OffsetDateTime createdAt) {
        this(id, contentHash, updatedAt, created, contentType, createdAt, false, null);
    }

    /** The version this very write recorded, read in the write's own transaction; null when none was added. */
    public DocumentWriteResult withRecorded(DocumentVersionService.Summary version) {
        return new DocumentWriteResult(id, contentHash, updatedAt, created, contentType, createdAt, legacyOverwrite,
                version);
    }

    /** Set when an existing document was overwritten by a client that sent no base hash (the transition). */
    public DocumentWriteResult asLegacyOverwrite() {
        return new DocumentWriteResult(id, contentHash, updatedAt, created, contentType, createdAt, true, recorded);
    }
}
