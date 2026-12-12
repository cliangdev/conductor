package com.conductor.repository;

import com.conductor.entity.Document;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import java.time.OffsetDateTime;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface DocumentRepository extends JpaRepository<Document, String> {

    List<Document> findByWorkItemId(String workItemId);

    /** Everything but {@code content}: the list never selects the TEXT body. */
    interface Summary {
        String getId();
        String getWorkItemId();
        String getFilename();
        String getContentType();
        String getStoragePath();
        String getContentHash();
        OffsetDateTime getCreatedAt();
        OffsetDateTime getUpdatedAt();
    }

    @Query("""
            select d.id as id, d.workItem.id as workItemId, d.filename as filename, d.contentType as contentType,
                   d.storagePath as storagePath, d.contentHash as contentHash, d.createdAt as createdAt,
                   d.updatedAt as updatedAt
            from Document d where d.workItem.id = :workItemId order by d.createdAt, d.filename""")
    List<Summary> findSummariesByWorkItemId(@Param("workItemId") String workItemId);

    Optional<Document> findByIdAndWorkItemId(String id, String workItemId);

    /** The document's content hash alone (null when unknown); never selects the TEXT body. */
    @Query("select d.contentHash from Document d where d.id = :id")
    String findContentHashById(@Param("id") String id);

    /** The document's storage path alone (null when it has none or the row is gone). */
    @Query("select d.storagePath from Document d where d.id = :id")
    String findStoragePathById(@Param("id") String id);

    Optional<Document> findByWorkItemIdAndFilename(String workItemId, String filename);

    /**
     * The same row, locked (SELECT ... FOR UPDATE) until the transaction ends. The upsert takes this before it
     * compares {@code baseContentHash}, so two writers of one document run one after the other and the second
     * sees the first's hash instead of both passing the check against the old one.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select d from Document d where d.workItem.id = :workItemId and d.filename = :filename")
    Optional<Document> findForUpdateByWorkItemIdAndFilename(@Param("workItemId") String workItemId,
                                                            @Param("filename") String filename);

    /**
     * One edit's first read: the document (unlocked) together with this caller's idempotency-key row for it, if any,
     * and the check that the Work Item belongs to the project, in a single statement. Empty when the Work Item is not
     * in the project or has no such document.
     */
    @Query("""
            select d, k from Document d
              left join DocumentEditKey k on k.documentId = d.id and k.userId = :userId
                                          and k.idempotencyKey = :idempotencyKey
            where d.workItem.id = :workItemId and d.workItem.project.id = :projectId and d.filename = :filename""")
    List<Object[]> findForEdit(@Param("projectId") String projectId, @Param("workItemId") String workItemId,
                               @Param("filename") String filename, @Param("userId") String userId,
                               @Param("idempotencyKey") String idempotencyKey);

    /** The row locked until the transaction ends; the storage backfill re-checks it under this lock. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select d from Document d where d.id = :id")
    Optional<Document> findForUpdateById(@Param("id") String id);

    /** Ids of rows still holding their text, in random order so a row that keeps failing cannot starve the rest. */
    @Query(value = """
            select d.id from documents d where d.content is not null order by random() limit :limit""",
            nativeQuery = true)
    List<String> findBackfillCandidateIds(@Param("limit") int limit);

    @Query(value = """
            select d.id from documents d join work_items w on w.id = d.work_item_id
            where d.content is not null and w.project_id = :projectId order by random() limit :limit""",
            nativeQuery = true)
    List<String> findBackfillCandidateIdsInProject(@Param("projectId") String projectId, @Param("limit") int limit);

    @Query("select count(d) from Document d where d.content is not null")
    long countHoldingText();

    @Query("select count(d) from Document d where d.content is not null and d.workItem.project.id = :projectId")
    long countHoldingTextInProject(@Param("projectId") String projectId);
}
