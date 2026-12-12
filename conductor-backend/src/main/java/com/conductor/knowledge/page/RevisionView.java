package com.conductor.knowledge.page;

import com.conductor.knowledge.Actor;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * One revision as the API shows it. {@code author} is the byline (a person's name, a key's name, or "key (owner)");
 * {@code authorId} is the user behind it, null for a machine. {@code source} is never null: a row from before history
 * fields existed reads as {@code migration}.
 */
public record RevisionView(
        int version,
        KnowledgePageRevision.ChangeKind changeKind,
        Actor actor,
        OffsetDateTime createdAt,
        List<String> sourceRefs,
        String source,
        Long sizeBytes,
        String name,
        Integer restoredFrom,
        String contentHash,
        String authorId,
        String author
) {
}
