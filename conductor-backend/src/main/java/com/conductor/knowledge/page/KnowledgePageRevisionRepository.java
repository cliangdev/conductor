package com.conductor.knowledge.page;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface KnowledgePageRevisionRepository extends JpaRepository<KnowledgePageRevision, String> {

    List<KnowledgePageRevision> findByPage_IdOrderByVersionDesc(String pageId);

    /** {@code JOIN FETCH}: the log view reads every revision's page path, so fetch it eagerly instead of
     *  lazily walking {@code revision.getPage()} once per row (see {@code KnowledgePageService#buildVirtualLog}). */
    @Query("SELECT r FROM KnowledgePageRevision r JOIN FETCH r.page WHERE r.page.projectId = :projectId "
            + "ORDER BY r.createdAt DESC")
    List<KnowledgePageRevision> findByPage_ProjectIdOrderByCreatedAtDesc(@Param("projectId") String projectId, Pageable pageable);

    /** Count of revisions in a recent window -- {@code PipelineHealthService}'s PAGES_WRITTEN stage. */
    long countByPage_ProjectIdAndCreatedAtAfter(String projectId, OffsetDateTime after);

    /**
     * {@code flushAutomatically}: native DML doesn't participate in Hibernate's flush-before-query
     * ordering, so without it this can race the revision insert it's referencing (FK violation on
     * {@code revision_id} if the just-saved {@link KnowledgePageRevision} hasn't hit the DB yet).
     */
    @Modifying(flushAutomatically = true)
    @Query(value = "INSERT INTO knowledge_revision_sources (revision_id, source_id) VALUES (:revisionId, :sourceId)",
            nativeQuery = true)
    void linkSource(@Param("revisionId") String revisionId, @Param("sourceId") String sourceId);

    /**
     * Source refs (for display) provenance-linked to a batch of revisions in one round trip, insertion
     * order not guaranteed -- callers group by {@code revisionId} themselves. Replaces a per-revision
     * query that made {@code buildVirtualLog}/{@code getRevisions} N+1 (see {@code KnowledgePageService}).
     */
    @Query(value = "SELECT rs.revision_id AS revisionId, s.source_ref AS sourceRef FROM knowledge_sources s "
            + "JOIN knowledge_revision_sources rs ON rs.source_id = s.id "
            + "WHERE rs.revision_id IN :revisionIds", nativeQuery = true)
    List<RevisionSourceRef> findSourceRefsByRevisionIds(@Param("revisionIds") Collection<String> revisionIds);

    /** Revision metadata for the log view: no body, no frontmatter. */
    interface LogRow {
        String getId();
        KnowledgePageRevision.ChangeKind getChangeKind();
        OffsetDateTime getCreatedAt();
        String getPagePath();
    }

    @Query("SELECT r.id AS id, r.changeKind AS changeKind, r.createdAt AS createdAt, p.path AS pagePath "
            + "FROM KnowledgePageRevision r JOIN r.page p WHERE p.projectId = :projectId ORDER BY r.createdAt DESC")
    List<LogRow> findLogRowsByProjectId(@Param("projectId") String projectId, Pageable pageable);

    /** Revision metadata for the history list: everything but {@code body}/{@code frontmatter}. */
    interface HistoryRow {
        String getId();
        int getVersion();
        KnowledgePageRevision.ChangeKind getChangeKind();
        java.util.Map<String, Object> getActor();
        OffsetDateTime getCreatedAt();
        String getSource();
        Long getSizeBytes();
        String getName();
        Integer getRestoredFrom();
        String getContentHash();
        String getAuthorId();
        String getAuthorLabel();
        String getAuthorDisplayName();
        String getAuthorName();
        String getAuthorEmail();
    }

    // LEFT JOIN on the author: a revision written by an agent, a workflow or before history fields existed has none.
    @Query("""
            SELECT r.id AS id, r.version AS version, r.changeKind AS changeKind, r.actor AS actor,
                   r.createdAt AS createdAt, r.source AS source, r.sizeBytes AS sizeBytes, r.name AS name,
                   r.restoredFrom AS restoredFrom, r.contentHash AS contentHash, a.id AS authorId,
                   r.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail
            FROM KnowledgePageRevision r LEFT JOIN User a ON a.id = r.authorId
            WHERE r.page.id = :pageId AND (r.changeKind = com.conductor.knowledge.page.KnowledgePageRevision.ChangeKind.DELETE
                 OR ((r.sizeBytes IS NULL OR r.sizeBytes > 0)
                     AND (r.contentHash IS NOT NULL OR r.storagePath IS NOT NULL OR (r.body IS NOT NULL AND r.body <> '')
                          OR (r.frontmatter IS NOT NULL AND CAST(r.frontmatter AS string) NOT IN ('{}', 'null')))))
            ORDER BY r.version DESC""")
    List<HistoryRow> findHistoryByPageId(@Param("pageId") String pageId);

    /** Newest first; {@code before} is exclusive (pass Integer.MAX_VALUE for the first page). */
    @Query("""
            SELECT r.id AS id, r.version AS version, r.changeKind AS changeKind, r.actor AS actor,
                   r.createdAt AS createdAt, r.source AS source, r.sizeBytes AS sizeBytes, r.name AS name,
                   r.restoredFrom AS restoredFrom, r.contentHash AS contentHash, a.id AS authorId,
                   r.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail
            FROM KnowledgePageRevision r LEFT JOIN User a ON a.id = r.authorId
            WHERE r.page.id = :pageId AND r.version < :before AND (r.changeKind = com.conductor.knowledge.page.KnowledgePageRevision.ChangeKind.DELETE
                 OR ((r.sizeBytes IS NULL OR r.sizeBytes > 0)
                     AND (r.contentHash IS NOT NULL OR r.storagePath IS NOT NULL OR (r.body IS NOT NULL AND r.body <> '')
                          OR (r.frontmatter IS NOT NULL AND CAST(r.frontmatter AS string) NOT IN ('{}', 'null')))))
            ORDER BY r.version DESC""")
    List<HistoryRow> findHistoryPage(@Param("pageId") String pageId, @Param("before") int before, Pageable page);

    /** Like {@link #findHistoryPage} but only revisions that have a name, so a page is always full. */
    @Query("""
            SELECT r.id AS id, r.version AS version, r.changeKind AS changeKind, r.actor AS actor,
                   r.createdAt AS createdAt, r.source AS source, r.sizeBytes AS sizeBytes, r.name AS name,
                   r.restoredFrom AS restoredFrom, r.contentHash AS contentHash, a.id AS authorId,
                   r.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail
            FROM KnowledgePageRevision r LEFT JOIN User a ON a.id = r.authorId
            WHERE r.page.id = :pageId AND r.version < :before AND r.name IS NOT NULL AND (r.changeKind = com.conductor.knowledge.page.KnowledgePageRevision.ChangeKind.DELETE
                 OR ((r.sizeBytes IS NULL OR r.sizeBytes > 0)
                     AND (r.contentHash IS NOT NULL OR r.storagePath IS NOT NULL OR (r.body IS NOT NULL AND r.body <> '')
                          OR (r.frontmatter IS NOT NULL AND CAST(r.frontmatter AS string) NOT IN ('{}', 'null')))))
            ORDER BY r.version DESC""")
    List<HistoryRow> findNamedHistoryPage(@Param("pageId") String pageId, @Param("before") int before, Pageable page);

    @Query("""
            SELECT r.id AS id, r.version AS version, r.changeKind AS changeKind, r.actor AS actor,
                   r.createdAt AS createdAt, r.source AS source, r.sizeBytes AS sizeBytes, r.name AS name,
                   r.restoredFrom AS restoredFrom, r.contentHash AS contentHash, a.id AS authorId,
                   r.authorLabel AS authorLabel, a.displayName AS authorDisplayName, a.name AS authorName,
                   a.email AS authorEmail
            FROM KnowledgePageRevision r LEFT JOIN User a ON a.id = r.authorId
            WHERE r.page.id = :pageId AND r.version = :version""")
    Optional<HistoryRow> findHistoryRow(@Param("pageId") String pageId, @Param("version") int version);

    /** One revision of one page (the page is the project scope: callers resolve it from project + path first). */
    Optional<KnowledgePageRevision> findByPage_IdAndVersion(String pageId, int version);

    /** One UPDATE of the name column: never touches content. Returns rows changed. */
    @Modifying
    @Query("UPDATE KnowledgePageRevision r SET r.name = :name WHERE r.page.id = :pageId AND r.version = :version")
    int updateName(@Param("pageId") String pageId, @Param("version") int version, @Param("name") String name);

    interface RevisionSourceRef {
        String getRevisionId();
        String getSourceRef();
    }

    /**
     * Distinct source ids provenance-linked to any revision of one page -- the backward edge from a
     * wiki page to the sources that produced it ({@code PipelineTraceService}, issue #342). Bounded
     * ({@code LIMIT 20}) as a backstop against a page with an unusually long revision history.
     */
    @Query(value = "SELECT DISTINCT rs.source_id FROM knowledge_revision_sources rs "
            + "JOIN knowledge_page_revisions r ON r.id = rs.revision_id "
            + "WHERE r.page_id = :pageId LIMIT 20", nativeQuery = true)
    List<String> findSourceIdsByPageId(@Param("pageId") String pageId);

    /**
     * Distinct pages whose revisions cite this source -- the forward edge from a source to the wiki
     * page(s) it produced ({@code PipelineTraceService}, issue #342). Bounded ({@code LIMIT 20}) for
     * the same reason as {@link #findSourceIdsByPageId}.
     */
    @Query(value = "SELECT DISTINCT p.id AS pageId, p.path AS path FROM knowledge_pages p "
            + "JOIN knowledge_page_revisions r ON r.page_id = p.id "
            + "JOIN knowledge_revision_sources rs ON rs.revision_id = r.id "
            + "WHERE rs.source_id = :sourceId LIMIT 20", nativeQuery = true)
    List<PageRef> findPagesBySourceId(@Param("sourceId") String sourceId);

    interface PageRef {
        String getPageId();
        String getPath();
    }
}
