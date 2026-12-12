package com.conductor.repository;

import com.conductor.entity.ProjectDoc;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;

@Repository
public interface ProjectDocRepository extends JpaRepository<ProjectDoc, String> {

    // LEFT JOIN FETCH, not JOIN FETCH: an agent-authored doc has no createdBy/updatedBy user, and an
    // inner join would silently drop it from every listing.
    @Query("SELECT DISTINCT d FROM ProjectDoc d LEFT JOIN FETCH d.createdBy LEFT JOIN FETCH d.updatedBy WHERE d.project.id = :projectId AND d.folder IS NULL AND d.deletedAt IS NULL")
    List<ProjectDoc> findByProjectIdAndFolderIsNull(@Param("projectId") String projectId);

    @Query("SELECT DISTINCT d FROM ProjectDoc d LEFT JOIN FETCH d.createdBy LEFT JOIN FETCH d.updatedBy WHERE d.project.id = :projectId AND d.folder.id = :folderId AND d.deletedAt IS NULL")
    List<ProjectDoc> findByProjectIdAndFolderId(@Param("projectId") String projectId, @Param("folderId") String folderId);

    @Query("SELECT DISTINCT d FROM ProjectDoc d LEFT JOIN FETCH d.createdBy LEFT JOIN FETCH d.updatedBy WHERE d.project.id = :projectId AND d.deletedAt IS NULL")
    List<ProjectDoc> findAllByProjectId(@Param("projectId") String projectId);

    /** A project doc without its {@code content}, plus the author names the list shows. */
    interface Summary {
        String getId();
        String getProjectId();
        String getFolderId();
        String getTitle();
        OffsetDateTime getCreatedAt();
        OffsetDateTime getUpdatedAt();
        String getCreatedByLabel();
        String getCreatedByDisplayName();
        String getCreatedByName();
        String getCreatedByEmail();
        String getUpdatedByLabel();
        String getUpdatedByDisplayName();
        String getUpdatedByName();
        String getUpdatedByEmail();
    }

    String SUMMARY_SELECT = """
            SELECT d.id AS id, d.project.id AS projectId, f.id AS folderId, d.title AS title,
                   d.createdAt AS createdAt, d.updatedAt AS updatedAt,
                   d.createdByLabel AS createdByLabel, cb.displayName AS createdByDisplayName,
                   cb.name AS createdByName, cb.email AS createdByEmail,
                   d.updatedByLabel AS updatedByLabel, ub.displayName AS updatedByDisplayName,
                   ub.name AS updatedByName, ub.email AS updatedByEmail
            FROM ProjectDoc d LEFT JOIN d.folder f LEFT JOIN d.createdBy cb LEFT JOIN d.updatedBy ub
            """;

    @Query(SUMMARY_SELECT + " WHERE d.project.id = :projectId AND d.folder IS NULL AND d.deletedAt IS NULL")
    List<Summary> findSummariesByProjectIdAndFolderIsNull(@Param("projectId") String projectId);

    @Query(SUMMARY_SELECT + " WHERE d.project.id = :projectId AND d.folder.id = :folderId AND d.deletedAt IS NULL")
    List<Summary> findSummariesByProjectIdAndFolderId(@Param("projectId") String projectId, @Param("folderId") String folderId);

    @Query(SUMMARY_SELECT + " WHERE d.project.id = :projectId AND d.deletedAt IS NULL")
    List<Summary> findSummariesByProjectId(@Param("projectId") String projectId);

    boolean existsByIdAndProjectIdAndDeletedAtIsNull(String id, String projectId);

    Optional<ProjectDoc> findByIdAndDeletedAtIsNull(String id);

    /** The Workspace trash: a project's trashed docs, newest first. */
    @Query("SELECT d FROM ProjectDoc d LEFT JOIN FETCH d.folder LEFT JOIN FETCH d.deletedBy "
            + "WHERE d.project.id = :projectId AND d.deletedAt IS NOT NULL ORDER BY d.deletedAt DESC")
    List<ProjectDoc> findTrashedByProjectId(@Param("projectId") String projectId);

    /**
     * Moves one live doc to the trash with an UPDATE of the three trash columns alone. Saving the loaded entity would
     * write every column from what this transaction read, so an edit that committed in between would be overwritten
     * with the text it replaced. Waits for a concurrent edit's row lock, then stamps the row as that edit left it.
     *
     * @return 0 when the doc is gone or already trashed
     */
    @org.springframework.data.jpa.repository.Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE ProjectDoc d SET d.deletedAt = :at, d.deletedBy = :by, d.deletedByLabel = :label "
            + "WHERE d.id = :docId AND d.deletedAt IS NULL")
    int trash(@Param("docId") String docId, @Param("at") OffsetDateTime at,
              @Param("by") com.conductor.entity.User by, @Param("label") String label);

    @Query("SELECT d FROM ProjectDoc d LEFT JOIN FETCH d.folder WHERE d.id = :docId AND d.deletedAt IS NOT NULL")
    Optional<ProjectDoc> findTrashedById(@Param("docId") String docId);


    boolean existsByProjectIdAndFolderIsNullAndTitleAndDeletedAtIsNull(String projectId, String title);

    boolean existsByProjectIdAndFolderIdAndTitleAndDeletedAtIsNull(String projectId, String folderId, String title);

    // ...AndIdNot variants: a relocate re-checks uniqueness for a doc that may not be moving, so the
    // doc must not collide with itself.
    boolean existsByProjectIdAndFolderIsNullAndTitleAndIdNotAndDeletedAtIsNull(String projectId, String title, String id);

    boolean existsByProjectIdAndFolderIdAndTitleAndIdNotAndDeletedAtIsNull(String projectId, String folderId, String title, String id);

    /**
     * Locks the doc's row (SELECT ... FOR UPDATE) until the transaction ends, so concurrent updates, with or
     * without a base hash, run one after the other. No fetch joins: Postgres cannot lock the nullable side of an
     * outer join. The caller reads the doc normally afterwards and ignores this result.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT d FROM ProjectDoc d WHERE d.id = :docId")
    Optional<ProjectDoc> lockById(@Param("docId") String docId);

    @Query("SELECT d FROM ProjectDoc d LEFT JOIN FETCH d.createdBy LEFT JOIN FETCH d.updatedBy WHERE d.id = :docId AND d.deletedAt IS NULL")
    Optional<ProjectDoc> findByIdWithUsers(@Param("docId") String docId);

    /**
     * Ranked full-text search over the derived {@code document_search_index} (native -- the generated tsvector column and
     * the {@code websearch_to_tsquery}/{@code ts_rank} functions have no JPQL equivalent; see
     * {@code KnowledgePageRepository#search} for the same pattern). Returns entities rather than a
     * projection: the controller's snippet extraction needs {@link ProjectDoc#getContent()} run through
     * {@code DocImageMarkers.summarize} first (collapsing embedded image markers to {@code [image]})
     * before a substring is cut -- a {@code ts_headline} snippet straight off the raw {@code content}
     * column would leak internal GCS storage paths into search results instead.
     *
     * <p>A blank/whitespace-only {@code query} parses to an empty {@code tsquery}, which matches no
     * rows -- safe (no SQL error), just an empty result rather than the old LIKE query's "matches
     * everything" behavior. Neither caller passes a blank query today: the REST endpoint's only consumer
     * (the doc search UI) requires 3+ typed characters, and {@code CoordinatorToolProvider} rejects a
     * blank {@code q} before this is ever called.
     */
    @Query(value = """
            SELECT d.* FROM project_docs d
            JOIN document_search_index i ON i.kind = 'project_doc' AND i.document_id = d.id
            WHERE i.project_id = :projectId
              AND d.project_id = :projectId
              AND d.deleted_at IS NULL
              AND i.search_vector @@ websearch_to_tsquery('english', :q)
            ORDER BY ts_rank(i.search_vector, websearch_to_tsquery('english', :q)) DESC
            LIMIT :limit
            """, nativeQuery = true)
    List<ProjectDoc> searchByProjectIdAndQuery(@Param("projectId") String projectId, @Param("q") String query,
                                               @Param("limit") int limit);
}
