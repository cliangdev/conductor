package com.conductor.knowledge.page;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface KnowledgePageRepository extends JpaRepository<KnowledgePage, String> {

    /** Looks up a page regardless of {@code deleted} -- the row identity for a path is unique whether live or tombstoned. */
    Optional<KnowledgePage> findByProjectIdAndPath(String projectId, String path);

    boolean existsByStoragePath(String storagePath);

    Optional<KnowledgePage> findByProjectIdAndPathAndDeletedFalse(String projectId, String path);

    List<KnowledgePage> findByProjectIdAndPathInAndDeletedFalse(String projectId, Collection<String> paths);

    List<KnowledgePage> findByProjectIdAndDeletedFalseOrderByPath(String projectId);

    /** What the virtual index lists about a page: never the body or frontmatter. */
    interface IndexRow {
        String getPath();
        String getTitle();
        String getDescription();
        String getPageType();
    }

    @org.springframework.data.jpa.repository.Query("SELECT p.path AS path, p.title AS title, p.description AS description, "
            + "p.pageType AS pageType FROM KnowledgePage p WHERE p.projectId = :projectId AND p.deleted = false ORDER BY p.path")
    List<IndexRow> findIndexRowsByProjectId(@org.springframework.data.repository.query.Param("projectId") String projectId);

    List<KnowledgePage> findByProjectIdAndPageTypeAndDeletedFalseOrderByPath(String projectId, String pageType);

    /**
     * Full-text search over the derived {@code document_search_index} (native -- the tsvector column and the
     * {@code websearch_to_tsquery}/{@code ts_rank}/{@code ts_headline} functions have no JPQL equivalent).
     * {@code typeFilter}/{@code pathPrefix} are optional; pass null to skip either filter.
     */
    @Query(value = """
            SELECT p.path AS path, p.page_type AS type, p.title AS title, p.description AS description,
                   ts_headline('english', i.plain_text, websearch_to_tsquery('english', :q),
                               'MaxFragments=1, MaxWords=35, MinWords=15') AS snippet,
                   ts_rank(i.search_vector, websearch_to_tsquery('english', :q)) AS rank
            FROM document_search_index i
            JOIN knowledge_pages p ON p.id = i.document_id
            WHERE i.kind = 'wiki_page'
              AND i.project_id = :projectId
              AND p.project_id = :projectId
              AND p.deleted = false
              AND i.search_vector @@ websearch_to_tsquery('english', :q)
              AND (:typeFilter IS NULL OR p.page_type = :typeFilter)
              AND (:pathPrefix IS NULL OR p.path LIKE :pathPrefix || '%')
            ORDER BY rank DESC, p.path
            LIMIT :limit
            """, nativeQuery = true)
    List<SearchRow> search(@Param("projectId") String projectId, @Param("q") String query,
                            @Param("typeFilter") String typeFilter, @Param("pathPrefix") String pathPrefix,
                            @Param("limit") int limit);

    interface SearchRow {
        String getPath();
        String getType();
        String getTitle();
        String getDescription();
        String getSnippet();
        Double getRank();
    }
}
