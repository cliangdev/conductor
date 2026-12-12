package com.conductor.trash;

import com.conductor.entity.Document;
import com.conductor.entity.User;
import com.conductor.search.DocumentSearchService;
import com.conductor.service.DocumentService;
import org.springframework.jdbc.core.JdbcTemplate;
import com.conductor.search.SearchIndexWriter;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;

/** Work Item documents in the trash. */
@Component
public class WorkItemDocumentTrashSource implements TrashSource {

    public static final String KIND = "work_item_document";

    private final DocumentService documents;
    private final DocumentSearchService search;
    private final JdbcTemplate jdbc;
    private final SearchIndexWriter searchIndex;
    private final TrashPurger purger;

    public WorkItemDocumentTrashSource(DocumentService documents, DocumentSearchService search, JdbcTemplate jdbc,
                                       SearchIndexWriter searchIndex, TrashPurger purger) {
        this.documents = documents;
        this.search = search;
        this.jdbc = jdbc;
        this.searchIndex = searchIndex;
        this.purger = purger;
    }

    @Override
    public String kind() {
        return KIND;
    }

    @Override
    public List<TrashItem> list(String projectId) {
        OffsetDateTime now = OffsetDateTime.now();
        return documents.getTrashedDocuments(projectId).stream().map(doc -> {
            User by = doc.getDeletedBy();
            DocumentSearchService.WorkItemRef item = search.workItemRef(projectId, doc.getWorkItem());
            return new TrashItem(KIND, doc.getId(), doc.getFilename(), locationOf(item, doc), item.link(),
                    by == null ? null : by.getId(), TrashActors.name(by, doc.getDeletedByLabel()),
                    doc.getDeletedAt(), TrashService.daysLeft(doc.getDeletedAt(), now));
        }).toList();
    }

    @Override
    public TrashRestored restore(String projectId, String id) {
        Document doc = documents.restoreDocument(projectId, id);
        return new TrashRestored(KIND, doc.getId(), doc.getFilename(),
                locationOf(search.workItemRef(projectId, doc.getWorkItem().getId()), doc));
    }

    private static String locationOf(DocumentSearchService.WorkItemRef item, Document doc) {
        String label = item.displayId() != null ? item.displayId() : doc.getWorkItem().getId();
        return label + " / " + doc.getFilename();
    }

    /** Only the document's own folder, {projectId}/issues/{workItemId}/{documentId}/, never the Work Item's whole prefix. */
    @Override
    public TrashPurgeService.Result purgeOlderThan(OffsetDateTime cutoff, int limit) {
        List<TrashPurger.Expired> batch = jdbc.query(
                "SELECT d.id, d.work_item_id, w.project_id FROM documents d JOIN work_items w ON w.id = d.work_item_id "
                        + "WHERE d.deleted_at IS NOT NULL AND d.deleted_at <= ? ORDER BY d.deleted_at LIMIT ?",
                (rs, n) -> new TrashPurger.Expired(rs.getString("id"), List.of(
                        rs.getString("project_id") + "/issues/" + rs.getString("work_item_id") + "/"
                                + rs.getString("id") + "/")),
                cutoff, limit);
        return purger.purgeBatch(KIND, batch,
                id -> locked("SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ? FOR UPDATE",
                        id, cutoff),
                id -> {
                    // Versions, edit keys, comments and their replies go with the row (ON DELETE CASCADE).
                    boolean deleted = jdbc.update(
                            "DELETE FROM documents WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?", id, cutoff) == 1;
                    if (deleted) {
                        searchIndex.remove(SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, id);
                    }
                    return deleted;
                },
                () -> count("SELECT count(*) FROM documents WHERE deleted_at IS NOT NULL AND deleted_at <= ?", cutoff));
    }

    @Override
    public void purgeNow(String projectId, String id) {
        Optional<TrashPurger.Expired> item = jdbc.query(
                "SELECT d.id, d.work_item_id, w.project_id FROM documents d JOIN work_items w ON w.id = d.work_item_id "
                        + "WHERE d.id = ? AND w.project_id = ? AND d.deleted_at IS NOT NULL",
                (rs, n) -> new TrashPurger.Expired(rs.getString("id"), List.of(
                        rs.getString("project_id") + "/issues/" + rs.getString("work_item_id") + "/"
                                + rs.getString("id") + "/")),
                id, projectId).stream().findFirst();
        // FOR UPDATE OF d: Postgres cannot also lock the joined work item, which a purge must not block.
        String inProject = "SELECT 1 FROM documents d JOIN work_items w ON w.id = d.work_item_id "
                + "WHERE d.id = ? AND w.project_id = ? AND d.deleted_at IS NOT NULL FOR UPDATE OF d";
        purger.purgeNow(KIND, id, item,
                docId -> locked(inProject, docId, projectId),
                docId -> {
                    boolean deleted = jdbc.update("DELETE FROM documents WHERE id = ? AND deleted_at IS NOT NULL "
                            + "AND work_item_id IN (SELECT id FROM work_items WHERE project_id = ?)", docId, projectId) == 1;
                    if (deleted) {
                        searchIndex.remove(SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, docId);
                    }
                    return deleted;
                });
    }

    /** Locks the matching row until the purge's transaction ends; false when nothing matches. */
    private boolean locked(String sql, Object... args) {
        return !jdbc.queryForList(sql, Integer.class, args).isEmpty();
    }

    private long count(String sql, Object... args) {
        Long n = jdbc.queryForObject(sql, Long.class, args);
        return n == null ? 0 : n;
    }
}
