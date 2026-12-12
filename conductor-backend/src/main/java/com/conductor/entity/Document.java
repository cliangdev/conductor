package com.conductor.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EntityListeners;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Transient;
import jakarta.persistence.Table;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@EntityListeners(com.conductor.search.SearchIndexEntityListener.class)
@Table(name = "documents")
public class Document {

    @Id
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "work_item_id", nullable = false)
    private WorkItem workItem;

    @Column(name = "filename", length = 255, nullable = false)
    private String filename;

    @Column(name = "content_type", length = 100, nullable = false)
    private String contentType;

    @Column(name = "content", columnDefinition = "TEXT")
    private String content;

    @Column(name = "storage_path", columnDefinition = "TEXT")
    private String storagePath;

    /** SHA-256 hex of the UTF-8 {@link #content}; null when the document has no inline content. */
    @Column(name = "content_hash", length = 64)
    private String contentHash;

    /** Text for the search index listener when the row keeps no copy of it; never persisted. */
    @Transient
    private String searchText;

    /**
     * Set while the document is in the Workspace trash (COND-162); null for a live one. Every read path excludes a
     * set one, and uniqueness of {@code (work_item_id, filename)} holds among live rows only.
     */
    @Column(name = "deleted_at")
    private OffsetDateTime deletedAt;

    /** Who trashed it; null when a machine actor did (see {@link #deletedByLabel}). */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "deleted_by")
    private User deletedBy;

    @Column(name = "deleted_by_label", length = 255)
    private String deletedByLabel;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    @PrePersist
    protected void onCreate() {
        if (id == null) {
            id = UUID.randomUUID().toString();
        }
        if (contentType == null) {
            contentType = "text/markdown";
        }
        OffsetDateTime now = storedPrecision(OffsetDateTime.now());
        createdAt = now;
        updatedAt = now;
    }

    @PreUpdate
    protected void onUpdate() {
        updatedAt = storedPrecision(OffsetDateTime.now());
    }

    /**
     * PostgreSQL keeps microseconds and the driver rounds a finer value when binding it, so an in-memory
     * nanosecond clock reading could differ by 1 µs from what a later read returns. Truncating where the value
     * is set makes the in-memory value the stored one.
     */
    static OffsetDateTime storedPrecision(OffsetDateTime time) {
        return time.truncatedTo(java.time.temporal.ChronoUnit.MICROS);
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public WorkItem getWorkItem() { return workItem; }
    public void setWorkItem(WorkItem workItem) { this.workItem = workItem; }

    public String getFilename() { return filename; }
    public void setFilename(String filename) { this.filename = filename; }

    public String getContentType() { return contentType; }
    public void setContentType(String contentType) { this.contentType = contentType; }

    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }

    public String getContentHash() { return contentHash; }
    public void setContentHash(String contentHash) { this.contentHash = contentHash; }

    public String getStoragePath() { return storagePath; }
    public void setStoragePath(String storagePath) { this.storagePath = storagePath; }

    public String getSearchText() { return searchText; }
    public void setSearchText(String searchText) { this.searchText = searchText; }

    public OffsetDateTime getDeletedAt() { return deletedAt; }
    public void setDeletedAt(OffsetDateTime deletedAt) { this.deletedAt = deletedAt; }

    public User getDeletedBy() { return deletedBy; }
    public void setDeletedBy(User deletedBy) { this.deletedBy = deletedBy; }

    public String getDeletedByLabel() { return deletedByLabel; }
    public void setDeletedByLabel(String deletedByLabel) { this.deletedByLabel = deletedByLabel; }

    public OffsetDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(OffsetDateTime createdAt) { this.createdAt = createdAt; }

    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(OffsetDateTime updatedAt) { this.updatedAt = updatedAt; }
}
