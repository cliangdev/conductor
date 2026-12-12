package com.conductor.search;

import com.conductor.entity.ProjectDoc;
import com.conductor.knowledge.page.KnowledgePage;
import jakarta.persistence.PostPersist;
import jakarta.persistence.PostRemove;
import jakarta.persistence.PostUpdate;
import org.springframework.stereotype.Component;

/**
 * Keeps {@code document_search_index} in step with every Project Doc and wiki page write, inside the
 * writer's own transaction. Hooking the entities (rather than each service) covers every writer,
 * including ones added later. A tombstoned wiki page leaves the index.
 */
@Component
public class SearchIndexEntityListener {

    private final SearchIndexWriter writer;

    public SearchIndexEntityListener(SearchIndexWriter writer) {
        this.writer = writer;
    }

    @PostPersist
    @PostUpdate
    public void saved(Object entity) {
        if (entity instanceof ProjectDoc doc) {
            String text = doc.getContent() != null ? doc.getContent() : doc.getSearchText();
            if (text == null && doc.getStoragePath() != null) {
                // A rename or move of a doc whose row keeps no copy of its text: the text is only in storage, so
                // the index row keeps the text it has and takes the new title.
                writer.retitle(SearchIndexWriter.KIND_PROJECT_DOC, doc.getId(), doc.getTitle(), doc.getUpdatedAt());
                return;
            }
            writer.upsert(SearchIndexWriter.KIND_PROJECT_DOC, doc.getId(), doc.getProject().getId(),
                    doc.getTitle(), null, text, doc.getUpdatedAt());
        } else if (entity instanceof KnowledgePage page) {
            if (page.isDeleted()) {
                writer.remove(SearchIndexWriter.KIND_WIKI_PAGE, page.getId());
            } else {
                writer.upsert(SearchIndexWriter.KIND_WIKI_PAGE, page.getId(), page.getProjectId(),
                        page.getTitle(), page.getDescription(),
                        page.getBody() != null ? page.getBody() : page.getSearchText(), page.getUpdatedAt());
            }
        }
    }

    @PostRemove
    public void removed(Object entity) {
        if (entity instanceof ProjectDoc doc) {
            writer.remove(SearchIndexWriter.KIND_PROJECT_DOC, doc.getId());
        } else if (entity instanceof KnowledgePage page) {
            writer.remove(SearchIndexWriter.KIND_WIKI_PAGE, page.getId());
        }
    }
}
