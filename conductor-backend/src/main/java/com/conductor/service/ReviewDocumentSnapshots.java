package com.conductor.service;

import com.conductor.entity.Review;
import com.conductor.entity.ReviewDocumentSnapshot;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.DocumentVersionRepository;
import com.conductor.repository.ReviewDocumentSnapshotRepository;
import com.conductor.service.view.ReviewWithUser.ChangedDocument;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * "Changed since you reviewed" (COND-174): records what a Work Item's documents looked like when a verdict was
 * cast, and later says which of them differ. Compares content hashes, so every save source (web, agent,
 * suggestion, restore) counts and an edit that was undone does not. Reads a fixed number of queries however many
 * documents or reviewers there are.
 */
@Component
public class ReviewDocumentSnapshots {

    public static final String CHANGED = "changed";
    public static final String ADDED = "added";
    public static final String REMOVED = "removed";

    private final DocumentRepository documentRepository;
    private final DocumentVersionRepository documentVersionRepository;
    private final ReviewDocumentSnapshotRepository snapshotRepository;

    public ReviewDocumentSnapshots(DocumentRepository documentRepository,
                                   DocumentVersionRepository documentVersionRepository,
                                   ReviewDocumentSnapshotRepository snapshotRepository) {
        this.documentRepository = documentRepository;
        this.documentVersionRepository = documentVersionRepository;
        this.snapshotRepository = snapshotRepository;
    }

    /** Replaces the review's snapshot with the item's live documents as they are now. {@code review} must be saved. */
    public void record(Review review, String workItemId) {
        List<DocumentRepository.Summary> documents = documentRepository.findSummariesByWorkItemId(workItemId);
        Map<String, Integer> versions = latestVersions(documents.stream().map(DocumentRepository.Summary::getId).toList());
        snapshotRepository.deleteByReviewId(review.getId());
        snapshotRepository.saveAll(documents.stream()
                .map(d -> new ReviewDocumentSnapshot(review.getId(), d.getId(), d.getFilename(), d.getContentHash(),
                        versions.get(d.getId())))
                .toList());
        review.setDocumentsSnapshotAt(OffsetDateTime.now());
    }

    /**
     * The changed documents of each review that has a snapshot, keyed by review id; a review with none changed maps
     * to an empty list and one without a snapshot (given before this shipped) is absent, so it is never stale.
     */
    public Map<String, List<ChangedDocument>> changedSince(List<Review> reviews, String workItemId) {
        List<String> snapshotted = reviews.stream().filter(r -> r.getDocumentsSnapshotAt() != null)
                .map(Review::getId).toList();
        if (snapshotted.isEmpty()) {
            return Map.of();
        }
        Map<String, List<ReviewDocumentSnapshot>> byReview = new HashMap<>();
        snapshotRepository.findByReviewIdIn(snapshotted)
                .forEach(s -> byReview.computeIfAbsent(s.getReviewId(), k -> new ArrayList<>()).add(s));
        List<DocumentRepository.Summary> current = documentRepository.findSummariesByWorkItemId(workItemId);
        Set<String> ids = new HashSet<>(current.stream().map(DocumentRepository.Summary::getId).toList());
        byReview.values().forEach(l -> l.forEach(s -> ids.add(s.getDocumentId())));
        Map<String, Integer> versions = latestVersions(ids);

        Map<String, List<ChangedDocument>> result = new HashMap<>();
        for (String reviewId : snapshotted) {
            result.put(reviewId, diff(byReview.getOrDefault(reviewId, List.of()), current, versions));
        }
        return result;
    }

    private static List<ChangedDocument> diff(List<ReviewDocumentSnapshot> then,
                                              List<DocumentRepository.Summary> now, Map<String, Integer> versions) {
        Map<String, ReviewDocumentSnapshot> thenById = new HashMap<>();
        then.forEach(s -> thenById.put(s.getDocumentId(), s));
        List<ChangedDocument> changed = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (DocumentRepository.Summary doc : now) {
            seen.add(doc.getId());
            ReviewDocumentSnapshot before = thenById.get(doc.getId());
            if (before == null) {
                changed.add(new ChangedDocument(doc.getId(), doc.getFilename(), ADDED, null, versions.get(doc.getId())));
            } else if (!Objects.equals(before.getContentHash(), doc.getContentHash())) {
                changed.add(new ChangedDocument(doc.getId(), doc.getFilename(), CHANGED, before.getVersionNumber(),
                        versions.get(doc.getId())));
            }
        }
        for (ReviewDocumentSnapshot before : then) {
            if (!seen.contains(before.getDocumentId())) {
                changed.add(new ChangedDocument(before.getDocumentId(), before.getFilename(), REMOVED,
                        before.getVersionNumber(), null));
            }
        }
        changed.sort(Comparator.comparing(ChangedDocument::filename));
        return changed;
    }

    private Map<String, Integer> latestVersions(Collection<String> documentIds) {
        Map<String, Integer> latest = new HashMap<>();
        if (documentIds.isEmpty()) {
            return latest;
        }
        for (Object[] row : documentVersionRepository.findLatestNumbers(documentIds)) {
            latest.put((String) row[0], ((Number) row[1]).intValue());
        }
        return latest;
    }
}
