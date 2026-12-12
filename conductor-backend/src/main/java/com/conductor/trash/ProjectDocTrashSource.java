package com.conductor.trash;

import com.conductor.entity.DocFolder;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.User;
import com.conductor.service.DocFolderService;
import com.conductor.service.ProjectDocService;
import org.springframework.jdbc.core.JdbcTemplate;
import com.conductor.search.SearchIndexWriter;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.Map;

/** Project Docs in the trash. */
@Component
public class ProjectDocTrashSource implements TrashSource {

    public static final String KIND = "project_doc";
    private static final String ROOT = "Docs";

    private final ProjectDocService docs;
    private final DocFolderService folders;
    private final JdbcTemplate jdbc;
    private final SearchIndexWriter searchIndex;
    private final TrashPurger purger;

    public ProjectDocTrashSource(ProjectDocService docs, DocFolderService folders, JdbcTemplate jdbc,
                                 SearchIndexWriter searchIndex, TrashPurger purger) {
        this.docs = docs;
        this.folders = folders;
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
        List<ProjectDoc> trashed = docs.getTrashedDocs(projectId);
        if (trashed.isEmpty()) {
            return List.of();
        }
        Map<String, String> paths = folderPaths(projectId);
        OffsetDateTime now = OffsetDateTime.now();
        return trashed.stream().map(doc -> {
            User by = doc.getDeletedBy();
            return new TrashItem(KIND, doc.getId(), doc.getTitle(), locationOf(doc, paths), null,
                    by == null ? null : by.getId(), TrashActors.name(by, doc.getDeletedByLabel()),
                    doc.getDeletedAt(), TrashService.daysLeft(doc.getDeletedAt(), now));
        }).toList();
    }

    @Override
    public TrashRestored restore(String projectId, String id) {
        ProjectDoc doc = docs.restoreDoc(projectId, id);
        return new TrashRestored(KIND, doc.getId(), doc.getTitle(), locationOf(doc, folderPaths(projectId)));
    }

    private static String locationOf(ProjectDoc doc, Map<String, String> paths) {
        String folder = doc.getFolder() == null ? null : paths.get(doc.getFolder().getId());
        return folder == null ? ROOT : ROOT + "/" + folder;
    }

    private Map<String, String> folderPaths(String projectId) {
        List<DocFolder> all = folders.getFolders(projectId);
        Map<String, DocFolder> byId = new HashMap<>();
        all.forEach(f -> byId.put(f.getId(), f));
        Map<String, String> paths = new HashMap<>();
        for (DocFolder folder : all) {
            List<String> names = new ArrayList<>();
            DocFolder current = folder;
            for (int depth = 0; current != null && depth < 64; depth++) {
                names.add(0, current.getName());
                current = current.getParent() == null ? null : byId.get(current.getParent().getId());
            }
            paths.put(folder.getId(), String.join("/", names));
        }
        return paths;
    }

    /**
     * A doc's content and version objects live under {projectId}/docs/{id}/ and go with it. Its uploaded images live
     * under projects/{projectId}/docs/{id}/images/ and are deliberately kept: another doc, or an old version of one,
     * may hold a marker that points at them (copy and paste between docs), and that text is in storage, so a purge
     * cannot check references.
     * shortcut: images of a purged doc are never removed; sweep unreferenced images when bucket growth from them
     * matters or when someone asks for a deleted doc's images to go.
     */
    @Override
    public TrashPurgeService.Result purgeOlderThan(OffsetDateTime cutoff, int limit) {
        List<TrashPurger.Expired> batch = jdbc.query(
                "SELECT id, project_id FROM project_docs WHERE deleted_at IS NOT NULL AND deleted_at <= ? "
                        + "ORDER BY deleted_at LIMIT ?",
                (rs, n) -> new TrashPurger.Expired(rs.getString("id"), List.of(
                        rs.getString("project_id") + "/docs/" + rs.getString("id") + "/")),
                cutoff, limit);
        return purger.purgeBatch(KIND, batch,
                id -> locked("SELECT 1 FROM project_docs WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ? FOR UPDATE", id, cutoff),
                id -> {
                    // Versions, comments and their replies go with the row (ON DELETE CASCADE).
                    boolean deleted = jdbc.update(
                            "DELETE FROM project_docs WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?", id, cutoff) == 1;
                    if (deleted) {
                        searchIndex.remove(SearchIndexWriter.KIND_PROJECT_DOC, id);
                    }
                    return deleted;
                },
                () -> count("SELECT count(*) FROM project_docs WHERE deleted_at IS NOT NULL AND deleted_at <= ?", cutoff));
    }

    @Override
    public void purgeNow(String projectId, String id) {
        Optional<TrashPurger.Expired> item = jdbc.query(
                "SELECT id, project_id FROM project_docs WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL",
                (rs, n) -> new TrashPurger.Expired(rs.getString("id"), List.of(
                        rs.getString("project_id") + "/docs/" + rs.getString("id") + "/")),
                id, projectId).stream().findFirst();
        purger.purgeNow(KIND, id, item,
                docId -> locked("SELECT 1 FROM project_docs WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL FOR UPDATE",
                        docId, projectId),
                docId -> {
                    boolean deleted = jdbc.update(
                            "DELETE FROM project_docs WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL",
                            docId, projectId) == 1;
                    if (deleted) {
                        searchIndex.remove(SearchIndexWriter.KIND_PROJECT_DOC, docId);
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
