package com.conductor.repository;

import com.conductor.entity.DocumentVersion;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;

public interface DocumentVersionRepository extends JpaRepository<DocumentVersion, String> {

    /**
     * Adds the next version of a document in one statement (the number is computed in it, so recording costs one
     * query). Run it only while holding the document row's lock: the lock is what makes the number safe, and the
     * unique (document_id, version_number) constraint is the backstop.
     */
    @Modifying
    @Query(nativeQuery = true, value = """
            INSERT INTO document_versions (id, document_id, version_number, content_hash, size_bytes, content_type,
                                           storage_path, author_id, author_label, source, restored_from, created_at)
            SELECT :id, :documentId, COALESCE(MAX(version_number), 0) + 1, :contentHash, :sizeBytes, :contentType,
                   :storagePath, :authorId, :authorLabel, :source, :restoredFrom, :createdAt
            FROM document_versions WHERE document_id = :documentId
            """)
    void insertNext(@Param("id") String id, @Param("documentId") String documentId,
                    @Param("contentHash") String contentHash, @Param("sizeBytes") Long sizeBytes,
                    @Param("contentType") String contentType, @Param("storagePath") String storagePath,
                    @Param("authorId") String authorId, @Param("authorLabel") String authorLabel,
                    @Param("source") String source, @Param("restoredFrom") Integer restoredFrom,
                    @Param("createdAt") java.time.OffsetDateTime createdAt);

    /** Newest first; {@code before} is exclusive (pass Integer.MAX_VALUE for the first page). Hides contentless and
     * empty versions (0 bytes, or no hash and no storage object: V213 gave every row with content a hash). */
    @Query("select v from DocumentVersion v where v.documentId = :documentId and v.versionNumber < :before "
            + "and (v.sizeBytes is null or v.sizeBytes > 0) and (v.contentHash is not null or v.storagePath is not null) "
            + "order by v.versionNumber desc")
    List<DocumentVersion> findPage(@Param("documentId") String documentId, @Param("before") int before,
                                   Pageable page);

    /** Like {@link #findPage} but only versions that have a name, so a page is always full. */
    @Query("select v from DocumentVersion v where v.documentId = :documentId and v.versionNumber < :before "
            + "and (v.sizeBytes is null or v.sizeBytes > 0) and (v.contentHash is not null or v.storagePath is not null) and v.name is not null order by v.versionNumber desc")
    List<DocumentVersion> findNamedPage(@Param("documentId") String documentId, @Param("before") int before,
                                        Pageable page);

    /** One UPDATE of the name column: never touches content, and takes no document lock. Returns rows changed. */
    @Modifying
    @Query("update DocumentVersion v set v.name = :name where v.documentId = :documentId "
            + "and v.versionNumber = :number")
    int updateName(@Param("documentId") String documentId, @Param("number") int number,
                   @Param("name") String name);

    /**
     * Points every version of {@code hash} that is not at its hash-named object (a null or mutable path) at
     * {@code hashNamedPath}. Run it in the save's locked commit, after the object is written.
     */
    @Modifying
    @Query("update DocumentVersion v set v.storagePath = :path where v.documentId = :documentId "
            + "and v.contentHash = :hash and (v.storagePath is null or v.storagePath <> :path)")
    int pointAtHashNamed(@Param("documentId") String documentId, @Param("hash") String hash,
                         @Param("path") String path);

    Optional<DocumentVersion> findByDocumentIdAndVersionNumber(String documentId, int versionNumber);

    /** Latest version number per document, for many documents in one statement: rows of {documentId, number}. */
    @Query("select v.documentId, max(v.versionNumber) from DocumentVersion v where v.documentId in :documentIds "
            + "group by v.documentId")
    List<Object[]> findLatestNumbers(@Param("documentIds") java.util.Collection<String> documentIds);
}
