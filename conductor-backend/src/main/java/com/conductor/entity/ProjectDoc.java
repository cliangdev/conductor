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
import jakarta.persistence.Table;
import jakarta.persistence.Transient;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@EntityListeners(com.conductor.search.SearchIndexEntityListener.class)
@Table(name = "project_docs")
public class ProjectDoc {

    @Id
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "project_id", nullable = false)
    private Project project;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "folder_id", nullable = true)
    private DocFolder folder;

    @Column(name = "title", length = 255, nullable = false)
    private String title;

    /**
     * The doc's text while the row copy is on (conductor.project-docs.row-copy.enabled), and for docs saved before
     * cloud storage. Null once the object at {@link #storagePath} is the only copy: read through
     * {@code ProjectDocContentReader}, never this getter, when the text matters.
     */
    @Column(name = "content", columnDefinition = "TEXT")
    private String content;

    /** SHA-256 hex of the text; null for a doc saved before cloud storage (the hash is then of {@link #content}). */
    @Column(name = "content_hash", length = 64)
    private String contentHash;

    /** The hash-named object holding the text, {@code {projectId}/docs/{docId}/{hash}}; null before cloud storage. */
    @Column(name = "storage_path")
    private String storagePath;

    @Column(name = "size_bytes")
    private Long sizeBytes;

    /** Text for the search index listener when the row keeps no copy of it; never persisted. */
    @Transient
    private String searchText;

    /** Null when a machine actor authored this doc — {@link #createdByLabel} carries its identity instead. */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "created_by")
    private User createdBy;

    @Column(name = "created_by_label", length = 255)
    private String createdByLabel;

    /** Null when a machine actor made the last edit — see {@link #updatedByLabel}. */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "updated_by")
    private User updatedBy;

    @Column(name = "updated_by_label", length = 255)
    private String updatedByLabel;

    /** Set while the doc is in the Workspace trash (COND-161); null for a live doc. Every read path excludes a set one. */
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
        createdAt = OffsetDateTime.now();
        updatedAt = OffsetDateTime.now();
    }

    @PreUpdate
    protected void onUpdate() {
        updatedAt = OffsetDateTime.now();
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public Project getProject() { return project; }
    public void setProject(Project project) { this.project = project; }

    public DocFolder getFolder() { return folder; }
    public void setFolder(DocFolder folder) { this.folder = folder; }

    public String getTitle() { return title; }
    public void setTitle(String title) { this.title = title; }

    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }

    public String getContentHash() { return contentHash; }
    public void setContentHash(String contentHash) { this.contentHash = contentHash; }

    public String getStoragePath() { return storagePath; }
    public void setStoragePath(String storagePath) { this.storagePath = storagePath; }

    public Long getSizeBytes() { return sizeBytes; }
    public void setSizeBytes(Long sizeBytes) { this.sizeBytes = sizeBytes; }

    public String getSearchText() { return searchText; }
    public void setSearchText(String searchText) { this.searchText = searchText; }

    public User getCreatedBy() { return createdBy; }
    public void setCreatedBy(User createdBy) { this.createdBy = createdBy; }

    public String getCreatedByLabel() { return createdByLabel; }
    public void setCreatedByLabel(String createdByLabel) { this.createdByLabel = createdByLabel; }

    public User getUpdatedBy() { return updatedBy; }
    public void setUpdatedBy(User updatedBy) { this.updatedBy = updatedBy; }

    public String getUpdatedByLabel() { return updatedByLabel; }
    public void setUpdatedByLabel(String updatedByLabel) { this.updatedByLabel = updatedByLabel; }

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
