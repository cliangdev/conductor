package com.conductor.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;

import java.util.UUID;

/** One document of a Work Item as it stood when a verdict was cast: its content hash and latest version number. */
@Entity
@Table(name = "review_document_snapshots")
public class ReviewDocumentSnapshot {

    @Id
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @Column(name = "review_id", length = 36, nullable = false, updatable = false)
    private String reviewId;

    @Column(name = "document_id", length = 36, nullable = false, updatable = false)
    private String documentId;

    @Column(name = "filename", length = 255, nullable = false, updatable = false)
    private String filename;

    /** Null when the document had no hash then (no content); compared null-safe. */
    @Column(name = "content_hash", length = 64, updatable = false)
    private String contentHash;

    /** Null when the document had no recorded version then. */
    @Column(name = "version_number", updatable = false)
    private Integer versionNumber;

    protected ReviewDocumentSnapshot() {
    }

    public ReviewDocumentSnapshot(String reviewId, String documentId, String filename, String contentHash,
                                  Integer versionNumber) {
        this.reviewId = reviewId;
        this.documentId = documentId;
        this.filename = filename;
        this.contentHash = contentHash;
        this.versionNumber = versionNumber;
    }

    @PrePersist
    protected void onCreate() {
        if (id == null) {
            id = UUID.randomUUID().toString();
        }
    }

    public String getReviewId() { return reviewId; }
    public String getDocumentId() { return documentId; }
    public String getFilename() { return filename; }
    public String getContentHash() { return contentHash; }
    public Integer getVersionNumber() { return versionNumber; }
}
