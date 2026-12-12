package com.conductor.trash;

import com.conductor.entity.DocFolder;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.User;
import com.conductor.service.DocFolderService;
import com.conductor.service.ProjectDocService;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Project Docs in the trash. */
@Component
public class ProjectDocTrashSource implements TrashSource {

    public static final String KIND = "project_doc";
    private static final String ROOT = "Docs";

    private final ProjectDocService docs;
    private final DocFolderService folders;

    public ProjectDocTrashSource(ProjectDocService docs, DocFolderService folders) {
        this.docs = docs;
        this.folders = folders;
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
            return new TrashItem(KIND, doc.getId(), doc.getTitle(), locationOf(doc, paths),
                    by == null ? null : by.getId(), deletedByName(doc),
                    doc.getDeletedAt(), TrashService.daysLeft(doc.getDeletedAt(), now));
        }).toList();
    }

    @Override
    public TrashRestored restore(String projectId, String id) {
        ProjectDoc doc = docs.restoreDoc(projectId, id);
        return new TrashRestored(KIND, doc.getId(), doc.getTitle(), locationOf(doc, folderPaths(projectId)));
    }

    private static String deletedByName(ProjectDoc doc) {
        User by = doc.getDeletedBy();
        if (by == null) {
            return doc.getDeletedByLabel() != null ? doc.getDeletedByLabel() : "Unknown";
        }
        if (by.getDisplayName() != null && !by.getDisplayName().isBlank()) {
            return by.getDisplayName();
        }
        return by.getName() != null && !by.getName().isBlank() ? by.getName() : by.getEmail();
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
}
