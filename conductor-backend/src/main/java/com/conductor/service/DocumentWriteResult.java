package com.conductor.service;

import java.time.OffsetDateTime;

/**
 * What a Work Item document write answers with, built from the entity inside the write's own transaction so it
 * can never carry another writer's hash. {@code updatedAt} is the flushed value, and for an identical-content
 * no-op it is the row's unchanged one.
 * {@code contentType} and {@code createdAt} let the HTTP layer answer without re-reading the row.
 */
public record DocumentWriteResult(String id, String contentHash, OffsetDateTime updatedAt, boolean created,
                                  String contentType, OffsetDateTime createdAt) {
}
