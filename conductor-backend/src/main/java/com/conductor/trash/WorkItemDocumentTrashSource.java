package com.conductor.trash;

import com.conductor.entity.Document;
import com.conductor.entity.User;
import com.conductor.search.DocumentSearchService;
import com.conductor.service.DocumentService;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.List;

/** Work Item documents in the trash. */
@Component
public class WorkItemDocumentTrashSource implements TrashSource {

    public static final String KIND = "work_item_document";

    private final DocumentService documents;
    private final DocumentSearchService search;

    public WorkItemDocumentTrashSource(DocumentService documents, DocumentSearchService search) {
        this.documents = documents;
        this.search = search;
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
}
