package com.conductor.repository;

import com.conductor.entity.DocumentEditKey;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.OffsetDateTime;
import java.util.Optional;

public interface DocumentEditKeyRepository extends JpaRepository<DocumentEditKey, String> {

    Optional<DocumentEditKey> findByDocumentIdAndUserIdAndIdempotencyKey(String documentId, String userId,
                                                                         String idempotencyKey);

    /**
     * One statement that removes up to 100 expired keys (any document) and stores this one. {@code SKIP LOCKED}
     * means two edits purging at once never wait for each other. A row under the same (document, user, key) that has
     * expired but not yet been purged is replaced. Returns 1 when the key was stored and 0 when a live one already
     * exists: the edit it belongs to has committed, so the caller replays it.
     * Run it only inside the edit's commit transaction: the key then commits or rolls back with the save.
     */
    @Modifying
    @Query(nativeQuery = true, value = """
            WITH purged AS (
                DELETE FROM document_edit_keys
                WHERE id IN (SELECT id FROM document_edit_keys
                             WHERE expires_at < :now
                               AND NOT (document_id = :documentId AND user_id = :userId
                                        AND idempotency_key = :idempotencyKey)
                             ORDER BY expires_at
                             LIMIT 100
                             FOR UPDATE SKIP LOCKED)
            )
            INSERT INTO document_edit_keys
                (id, document_id, user_id, idempotency_key, request_fingerprint, response, created_at, expires_at)
            VALUES (:id, :documentId, :userId, :idempotencyKey, :fingerprint, :response, :now, :expiresAt)
            ON CONFLICT (document_id, user_id, idempotency_key) DO UPDATE
                SET request_fingerprint = EXCLUDED.request_fingerprint, response = EXCLUDED.response,
                    created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
                WHERE document_edit_keys.expires_at < :now""")
    int insertIfAbsent(@Param("id") String id, @Param("documentId") String documentId,
                       @Param("userId") String userId, @Param("idempotencyKey") String idempotencyKey,
                       @Param("fingerprint") String fingerprint, @Param("response") String response,
                       @Param("now") OffsetDateTime now, @Param("expiresAt") OffsetDateTime expiresAt);
}
