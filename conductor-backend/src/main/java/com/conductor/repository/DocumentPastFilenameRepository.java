package com.conductor.repository;

import com.conductor.entity.Document;
import com.conductor.entity.DocumentPastFilename;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;

@Repository
public interface DocumentPastFilenameRepository extends JpaRepository<DocumentPastFilename, String> {

    /**
     * Stores {@code filename} as a past name of the document, or moves its time forward when it is one already (a
     * document renamed a -> b -> a -> c has one row for a). One statement, so two renames cannot collide.
     */
    @Modifying
    @Query(value = """
            insert into document_past_filenames (id, document_id, work_item_id, filename, renamed_at)
            values (:id, :documentId, :workItemId, :filename, :at)
            on conflict (document_id, filename) do update set renamed_at = excluded.renamed_at""",
            nativeQuery = true)
    int remember(@Param("id") String id, @Param("documentId") String documentId,
                 @Param("workItemId") String workItemId, @Param("filename") String filename,
                 @Param("at") OffsetDateTime at);

    /**
     * The live documents of the Work Item that once had {@code filename}, the one renamed away from it most recently
     * first. A trashed document is not returned, so its past names resolve again only once it is restored.
     */
    @Query("""
            select d from DocumentPastFilename p join Document d on d.id = p.documentId
            where p.workItemId = :workItemId and p.filename = :filename and d.deletedAt is null
            order by p.renamedAt desc""")
    List<Document> findLiveDocumentsByPastName(@Param("workItemId") String workItemId,
                                               @Param("filename") String filename, Pageable page);

    /** Past names of the Work Item's live documents, newest rename first. One query for the whole list. */
    @Query("""
            select p from DocumentPastFilename p join Document d on d.id = p.documentId
            where p.workItemId = :workItemId and d.deletedAt is null
            order by p.renamedAt desc, p.filename""")
    List<DocumentPastFilename> findLiveByWorkItemId(@Param("workItemId") String workItemId);
}
