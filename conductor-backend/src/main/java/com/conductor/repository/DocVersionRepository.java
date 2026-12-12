package com.conductor.repository;

import com.conductor.entity.DocVersion;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;

@Repository
public interface DocVersionRepository extends JpaRepository<DocVersion, String> {

    // LEFT JOIN FETCH on the author: a version written by an agent has none, and an inner join would
    // hide it from the history panel entirely.
    @Query("SELECT v FROM DocVersion v LEFT JOIN FETCH v.author WHERE v.doc.id = :docId ORDER BY v.versionNumber DESC")
    List<DocVersion> findByDocIdOrderByVersionNumberDesc(@Param("docId") String docId);

    /** A version without its {@code content}: the history panel lists many and shows none of them. */
    interface Summary {
        String getId();
        String getDocId();
        int getVersionNumber();
        String getAuthorId();
        String getAuthorLabel();
        String getAuthorDisplayName();
        String getAuthorName();
        String getAuthorEmail();
        String getContentHash();
        Long getSizeBytes();
        String getSource();
        String getName();
        Integer getRestoredFrom();
        OffsetDateTime getCreatedAt();
    }

    @Query("""
            SELECT v.id AS id, v.doc.id AS docId, v.versionNumber AS versionNumber, a.id AS authorId,
                   v.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail, v.contentHash AS contentHash, v.sizeBytes AS sizeBytes,
                   v.source AS source, v.name AS name, v.restoredFrom AS restoredFrom, v.createdAt AS createdAt
            FROM DocVersion v LEFT JOIN v.author a
            WHERE v.doc.id = :docId
              AND (v.sizeBytes IS NULL OR v.sizeBytes > 0)
              AND (v.contentHash IS NOT NULL OR v.storagePath IS NOT NULL OR (v.content IS NOT NULL AND v.content <> ''))
            ORDER BY v.versionNumber DESC""")
    List<Summary> findSummariesByDocId(@Param("docId") String docId);

    /** Newest first; {@code before} is exclusive (pass Integer.MAX_VALUE for the first page). */
    @Query("""
            SELECT v.id AS id, v.doc.id AS docId, v.versionNumber AS versionNumber, a.id AS authorId,
                   v.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail, v.contentHash AS contentHash, v.sizeBytes AS sizeBytes,
                   v.source AS source, v.name AS name, v.restoredFrom AS restoredFrom, v.createdAt AS createdAt
            FROM DocVersion v LEFT JOIN v.author a
            WHERE v.doc.id = :docId AND v.versionNumber < :before
              AND (v.sizeBytes IS NULL OR v.sizeBytes > 0)
              AND (v.contentHash IS NOT NULL OR v.storagePath IS NOT NULL OR (v.content IS NOT NULL AND v.content <> '')) ORDER BY v.versionNumber DESC""")
    List<Summary> findPage(@Param("docId") String docId, @Param("before") int before, Pageable page);

    /** Like {@link #findPage} but only versions that have a name, so a page is always full. */
    @Query("""
            SELECT v.id AS id, v.doc.id AS docId, v.versionNumber AS versionNumber, a.id AS authorId,
                   v.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail, v.contentHash AS contentHash, v.sizeBytes AS sizeBytes,
                   v.source AS source, v.name AS name, v.restoredFrom AS restoredFrom, v.createdAt AS createdAt
            FROM DocVersion v LEFT JOIN v.author a
            WHERE v.doc.id = :docId AND v.versionNumber < :before AND v.name IS NOT NULL
              AND (v.sizeBytes IS NULL OR v.sizeBytes > 0)
              AND (v.contentHash IS NOT NULL OR v.storagePath IS NOT NULL OR (v.content IS NOT NULL AND v.content <> ''))
            ORDER BY v.versionNumber DESC""")
    List<Summary> findNamedPage(@Param("docId") String docId, @Param("before") int before, Pageable page);

    @Query("""
            SELECT v.id AS id, v.doc.id AS docId, v.versionNumber AS versionNumber, a.id AS authorId,
                   v.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail, v.contentHash AS contentHash, v.sizeBytes AS sizeBytes,
                   v.source AS source, v.name AS name, v.restoredFrom AS restoredFrom, v.createdAt AS createdAt
            FROM DocVersion v LEFT JOIN v.author a
            WHERE v.id = :id""")
    Optional<Summary> findSummaryById(@Param("id") String id);

    /** One UPDATE of the name column: never touches content, and takes no document lock. Returns rows changed. */
    @Modifying
    @Query("UPDATE DocVersion v SET v.name = :name WHERE v.id = :id")
    int updateName(@Param("id") String id, @Param("name") String name);

    @Query("SELECT v FROM DocVersion v LEFT JOIN FETCH v.author JOIN FETCH v.doc WHERE v.id = :id")
    Optional<DocVersion> findByIdWithAuthor(@Param("id") String id);

    int countByDocId(String docId);


    Optional<DocVersion> findTopByDocIdOrderByVersionNumberDesc(String docId);
}
