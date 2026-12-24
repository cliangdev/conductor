package com.conductor.repository;

import com.conductor.entity.WorkItem;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface WorkItemRepository extends JpaRepository<WorkItem, String> {

    /**
     * List a project's Work Items with optional, independent filters on type, current status, bound
     * Workflow slug, and tag. A null filter is ignored, so every combination is served by one query
     * (avoids a combinatorial set of derived finders). Workflow filtering backs per-Workflow view pages;
     * tag filtering is what makes a freeform label worth applying rather than decoration.
     *
     * <p>The hierarchy filters: {@code parentId} keeps only the direct children of that item, and
     * {@code topLevelOnly} keeps only items with no parent (pass {@code false} and a null {@code parentId}
     * to include children too). {@code milestoneId}, {@code priority} (0..3) and {@code assigneeId} narrow
     * further. Rows come back unordered; the caller sorts.
     */
    @Query("""
            SELECT i FROM WorkItem i
            JOIN FETCH i.project
            LEFT JOIN FETCH i.assignee
            LEFT JOIN FETCH i.milestone
            WHERE i.project.id = :projectId
              AND (:type IS NULL OR i.type = :type)
              AND (:status IS NULL OR i.currentStatus = :status)
              AND (:workflow IS NULL OR i.workflow = :workflow)
              AND (:tag IS NULL OR :tag MEMBER OF i.tags)
              AND (:parentId IS NULL OR i.parentWorkItemId = :parentId)
              AND (:topLevelOnly = false OR i.parentWorkItemId IS NULL)
              AND (:milestoneId IS NULL OR i.milestone.id = :milestoneId)
              AND (:priority IS NULL OR i.priority = :priority)
              AND (:assigneeId IS NULL OR i.assignee.id = :assigneeId)
            """)
    List<WorkItem> findByProjectFiltered(@Param("projectId") String projectId,
                                      @Param("type") String type,
                                      @Param("status") String status,
                                      @Param("workflow") String workflow,
                                      @Param("tag") String tag,
                                      @Param("parentId") String parentId,
                                      @Param("topLevelOnly") boolean topLevelOnly,
                                      @Param("milestoneId") String milestoneId,
                                      @Param("priority") Integer priority,
                                      @Param("assigneeId") String assigneeId);

    /**
     * {@link #findByProjectFiltered} plus a text search and a page, for the parent picker. {@code pattern} is
     * a lower-cased SQL LIKE pattern (see {@code WorkItemService#likePattern}) matched against the title and
     * the display id ({@code KEY-123}); null skips the search. The item whose display id is exactly the
     * search text comes first ({@code COND-1} also matches {@code COND-10} and later), then newest-updated.
     */
    @Query("""
            SELECT i FROM WorkItem i
            JOIN FETCH i.project
            LEFT JOIN FETCH i.assignee
            LEFT JOIN FETCH i.milestone
            WHERE i.project.id = :projectId
              AND (:type IS NULL OR i.type = :type)
              AND (:status IS NULL OR i.currentStatus = :status)
              AND (:workflow IS NULL OR i.workflow = :workflow)
              AND (:tag IS NULL OR :tag MEMBER OF i.tags)
              AND (:parentId IS NULL OR i.parentWorkItemId = :parentId)
              AND (:topLevelOnly = false OR i.parentWorkItemId IS NULL)
              AND (:milestoneId IS NULL OR i.milestone.id = :milestoneId)
              AND (:priority IS NULL OR i.priority = :priority)
              AND (:assigneeId IS NULL OR i.assignee.id = :assigneeId)
              AND (:pattern IS NULL
                   OR LOWER(i.title) LIKE :pattern ESCAPE '\\'
                   OR LOWER(CONCAT(i.project.key, '-', CAST(i.sequenceNumber AS string))) LIKE :pattern ESCAPE '\\')
            ORDER BY CASE WHEN :pattern = CONCAT('%', LOWER(CONCAT(i.project.key, '-', CAST(i.sequenceNumber AS string))), '%')
                          THEN 0 ELSE 1 END,
                     i.updatedAt DESC, i.id
            """)
    List<WorkItem> searchByProjectFiltered(@Param("projectId") String projectId,
                                           @Param("type") String type,
                                           @Param("status") String status,
                                           @Param("workflow") String workflow,
                                           @Param("tag") String tag,
                                           @Param("parentId") String parentId,
                                           @Param("topLevelOnly") boolean topLevelOnly,
                                           @Param("milestoneId") String milestoneId,
                                           @Param("priority") Integer priority,
                                           @Param("assigneeId") String assigneeId,
                                           @Param("pattern") String pattern,
                                           Pageable page);

    /**
     * The items delivery tracking can care about: anything inside a tree (has a parent), any item with
     * sub-items, and any top-level item of {@code prdType}. Plain childless top-level items (Posts, standalone
     * issues) are left unloaded. Same fetch shape as {@link #findByProjectFiltered}; rows come back unordered.
     */
    @Query("""
            SELECT i FROM WorkItem i
            JOIN FETCH i.project
            LEFT JOIN FETCH i.assignee
            LEFT JOIN FETCH i.milestone
            WHERE i.project.id = :projectId
              AND (i.parentWorkItemId IS NOT NULL
                   OR i.type = :prdType
                   OR EXISTS (SELECT 1 FROM WorkItem c WHERE c.parentWorkItemId = i.id))
            """)
    List<WorkItem> findDeliveryCandidates(@Param("projectId") String projectId,
                                          @Param("prdType") String prdType);

    /**
     * The ids of an item and everything beneath it, the item itself first. A recursive CTE rather than lazy
     * walks, depth-capped at 10 (the service allows 5; the slack is only a guard against a corrupt cycle
     * looping forever).
     */
    @Query(value = """
            WITH RECURSIVE subtree(id, depth) AS (
                SELECT id, 0 FROM work_items WHERE id = :rootId
                UNION ALL
                SELECT w.id, s.depth + 1
                FROM work_items w JOIN subtree s ON w.parent_work_item_id = s.id
                WHERE s.depth < 10
            )
            SELECT id FROM subtree ORDER BY depth, id
            """, nativeQuery = true)
    List<String> findSubtreeIds(@Param("rootId") String rootId);

    /**
     * {@link #findSubtreeIds} for many roots in one walk, as {@code [rootId, id]} rows: every id beneath each
     * root, the root itself included, parents before children within a root. A root that does not exist yields
     * no rows. An item under two of the roots appears once for each.
     */
    @Query(value = """
            WITH RECURSIVE subtree(root_id, id, depth) AS (
                SELECT id, id, 0 FROM work_items WHERE id IN (:rootIds)
                UNION ALL
                SELECT s.root_id, w.id, s.depth + 1
                FROM work_items w JOIN subtree s ON w.parent_work_item_id = s.id
                WHERE s.depth < 10
            )
            SELECT root_id, id FROM subtree ORDER BY root_id, depth, id
            """, nativeQuery = true)
    List<Object[]> findSubtreeIdsFor(@Param("rootIds") Collection<String> rootIds);

    /** Direct-child counts for a batch of parents, as {@code [parentId, count]} rows; childless ids are absent. */
    @Query("SELECT i.parentWorkItemId, COUNT(i) FROM WorkItem i WHERE i.parentWorkItemId IN :ids "
            + "GROUP BY i.parentWorkItemId")
    List<Object[]> countChildrenGrouped(@Param("ids") Collection<String> ids);

    /** The direct children of one item. */
    @Query("SELECT i FROM WorkItem i JOIN FETCH i.project LEFT JOIN FETCH i.assignee "
            + "WHERE i.parentWorkItemId = :parentId ORDER BY i.sequenceNumber")
    List<WorkItem> findChildren(@Param("parentId") String parentId);

    /** Items by id with the project, assignee and milestone resolved, for building a tree in one read. */
    @Query("SELECT i FROM WorkItem i JOIN FETCH i.project LEFT JOIN FETCH i.assignee LEFT JOIN FETCH i.milestone "
            + "WHERE i.id IN :ids")
    List<WorkItem> findAllWithAssociationsByIdIn(@Param("ids") Collection<String> ids);

    /** Every item grouped under any of these milestones, for milestone progress. */
    @Query("SELECT i FROM WorkItem i WHERE i.milestone.id IN :milestoneIds")
    List<WorkItem> findByMilestoneIds(@Param("milestoneIds") Collection<String> milestoneIds);

    /**
     * Same filters as {@link #findByProjectFiltered}, capped at the query level via a native {@code
     * LIMIT} rather than fetched-then-truncated in application code -- backs the coordinator's
     * {@code list_work_items} tool, mirroring {@code ProjectDocRepository#searchByProjectIdAndQuery}'s
     * query-level limit for the same reason (an agent's already-clamped cap should bound what the DB
     * returns, not just what's kept after). Native rather than JPQL because standard JPQL has no
     * {@code LIMIT} clause. Ordered by sequence number descending so a capped result favors the most
     * recently created items over whatever order an unindexed scan would otherwise return.
     */
    @Query(value = """
            SELECT * FROM work_items
            WHERE project_id = :projectId
              AND (:type IS NULL OR item_type = :type)
              AND (:status IS NULL OR current_status = :status)
              AND (:workflow IS NULL OR workflow = :workflow)
            ORDER BY sequence_number DESC
            LIMIT :limit
            """, nativeQuery = true)
    List<WorkItem> findByProjectFilteredLimited(@Param("projectId") String projectId,
                                      @Param("type") String type,
                                      @Param("status") String status,
                                      @Param("workflow") String workflow,
                                      @Param("limit") int limit);

    /**
     * The marketing change log behind a report, in one query: every item of the Workflow in one of the open
     * statuses, plus those in {@code reviewedStatus} reviewed in {@code [reviewedSince, reviewedUntil)}: when the item
     * entered its terminal status ({@code completed_at}), or, for one with no completion time, when it was last
     * edited. The project and assignee ride along so building a display id and an assignee never costs another query.
     */
    @Query("""
            SELECT i FROM WorkItem i
            JOIN FETCH i.project
            LEFT JOIN FETCH i.assignee
            WHERE i.project.id = :projectId
              AND i.workflow = :workflow
              AND (i.currentStatus IN :openStatuses
                   OR (i.currentStatus = :reviewedStatus
                       AND COALESCE(i.completedAt, i.updatedAt) >= :reviewedSince
                       AND COALESCE(i.completedAt, i.updatedAt) < :reviewedUntil))
            ORDER BY i.dueOn ASC NULLS LAST, i.sequenceNumber DESC
            """)
    List<WorkItem> findChangeLog(@Param("projectId") String projectId,
                                 @Param("workflow") String workflow,
                                 @Param("openStatuses") Collection<String> openStatuses,
                                 @Param("reviewedStatus") String reviewedStatus,
                                 @Param("reviewedSince") java.time.OffsetDateTime reviewedSince,
                                 @Param("reviewedUntil") java.time.OffsetDateTime reviewedUntil);

    @Query("SELECT COALESCE(MAX(i.sequenceNumber), 0) FROM WorkItem i WHERE i.project.id = :projectId")
    Integer findMaxSequenceNumberByProjectId(@Param("projectId") String projectId);

    @Query("SELECT i FROM WorkItem i JOIN i.project p WHERE p.key = :projectKey AND i.sequenceNumber = :sequenceNumber")
    Optional<WorkItem> findByProjectKeyAndSequenceNumber(@Param("projectKey") String projectKey, @Param("sequenceNumber") Integer sequenceNumber);

    /**
     * Resolve a Work Item by its project-scoped sequence number, used by the v2 by-display lookup. The
     * derived property path is valid on {@link WorkItem}: {@code project} (ManyToOne) → {@code project.id}
     * plus {@code sequenceNumber}.
     */
    @Query("SELECT i FROM WorkItem i JOIN FETCH i.project LEFT JOIN FETCH i.assignee "
            + "WHERE i.project.id = :projectId AND i.sequenceNumber = :sequenceNumber")
    Optional<WorkItem> findByProjectIdAndSequenceNumber(@Param("projectId") String projectId,
                                                        @Param("sequenceNumber") Integer sequenceNumber);

    @Query("SELECT COUNT(i) FROM WorkItem i WHERE i.workflow = :slug")
    long countByWorkflowSlug(@Param("slug") String slug);

    @Query("SELECT i.workflow, COUNT(i) FROM WorkItem i WHERE i.project.id = :projectId "
            + "AND i.workflow IN :slugs GROUP BY i.workflow")
    List<Object[]> countGroupedByWorkflowSlug(@Param("projectId") String projectId,
                                              @Param("slugs") Collection<String> slugs);

    @Query("SELECT COUNT(i) FROM WorkItem i WHERE i.workflow = :slug AND i.workflowVersion = :version")
    long countByWorkflowSlugAndVersion(@Param("slug") String slug, @Param("version") int version);

    /**
     * Single Work Item with its {@code project} and {@code assignee} eagerly resolved -- both are
     * {@code FetchType.LAZY}, so a naive {@code findById} would cost 2 extra selects (or throw
     * {@code LazyInitializationException} once the loading session closes) the moment a caller reads
     * either. Backs {@link com.conductor.service.WorkItemSnapshotService}, which needs both up front.
     */
    @Query("SELECT i FROM WorkItem i LEFT JOIN FETCH i.project LEFT JOIN FETCH i.assignee WHERE i.id = :workItemId")
    Optional<WorkItem> findByIdWithProjectAndAssignee(@Param("workItemId") String workItemId);

    /**
     * Completion and start stamps, as {@code [completedAt, startedAt]}, of the finished leaf TASK items among
     * {@code ids} that completed at or after {@code since}. Cancelled-style statuses are left out: abandoning
     * work is not throughput.
     */
    @Query("""
            SELECT i.completedAt, i.startedAt FROM WorkItem i
            WHERE i.id IN :ids AND i.type = 'TASK' AND i.completedAt >= :since
              AND i.currentStatus NOT IN :cancelled
              AND NOT EXISTS (SELECT 1 FROM WorkItem c WHERE c.parentWorkItemId = i.id)
            """)
    List<Object[]> findLeafCompletionStamps(@Param("ids") Collection<String> ids,
                                            @Param("since") java.time.OffsetDateTime since,
                                            @Param("cancelled") Collection<String> cancelled);

    /** {@link #findLeafCompletionStamps} across a whole project. */
    @Query("""
            SELECT i.completedAt, i.startedAt FROM WorkItem i
            WHERE i.project.id = :projectId AND i.type = 'TASK' AND i.completedAt >= :since
              AND i.currentStatus NOT IN :cancelled
              AND NOT EXISTS (SELECT 1 FROM WorkItem c WHERE c.parentWorkItemId = i.id)
            """)
    List<Object[]> findProjectLeafCompletionStamps(@Param("projectId") String projectId,
                                                   @Param("since") java.time.OffsetDateTime since,
                                                   @Param("cancelled") Collection<String> cancelled);

    /**
     * The Work Items of one project that hold a frame of any render of one Creative, oldest sequence number
     * first: one query however many frames the Creative has produced or Posts use it. Each Work Item's
     * project is fetched, for the display id.
     */
    @Query("SELECT w FROM WorkItem w JOIN FETCH w.project WHERE w.project.id = :projectId AND w.id IN "
            + "(SELECT a.workItem.id FROM Asset a WHERE a.creativeFrameId IN "
            + "(SELECT f.id FROM CreativeRenderFrame f WHERE f.creativeId = :creativeId)) "
            + "ORDER BY w.sequenceNumber ASC NULLS LAST, w.id ASC")
    List<WorkItem> findAllUsingCreative(@Param("projectId") String projectId, @Param("creativeId") String creativeId);
}
