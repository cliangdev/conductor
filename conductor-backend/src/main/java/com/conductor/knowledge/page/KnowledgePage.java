package com.conductor.knowledge.page;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EntityListeners;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;

/**
 * One page of the LLM-maintained wiki (OKF format: markdown body + YAML frontmatter, {@code path} is
 * identity within a project). {@code title}/{@code description}/{@code pageType} are denormalized out
 * of {@code frontmatter} at write time for listing/search; {@code frontmatter} and {@code body} remain
 * the row copy of the page (null once the row copy is off; the text is then in cloud storage at {@code storagePath}). {@code searchVector} (full-text index) is DB-generated and deliberately not
 * mapped here -- {@link KnowledgePageRepository#search} queries it natively.
 */
@Entity
@EntityListeners(com.conductor.search.SearchIndexEntityListener.class)
@Table(name = "knowledge_pages",
        indexes = {
            @Index(name = "idx_knowledge_pages_project_type", columnList = "project_id, page_type")
        })
public class KnowledgePage {

    @Id
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @Column(name = "project_id", length = 36, nullable = false)
    private String projectId;

    @Column(name = "path", length = 512, nullable = false)
    private String path;

    @Column(name = "page_type", length = 64, nullable = false)
    private String pageType;

    @Column(name = "title", length = 255)
    private String title;

    @Column(name = "description", columnDefinition = "TEXT")
    private String description;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "frontmatter", columnDefinition = "jsonb")
    private Map<String, Object> frontmatter;

    @Column(name = "body", columnDefinition = "TEXT")
    private String body;

    /** Hash-named object holding the rendered page; null for a page written before cloud storage. */
    @Column(name = "storage_path", columnDefinition = "TEXT")
    private String storagePath;

    @Column(name = "size_bytes")
    private Long sizeBytes;

    /** Text for the search index listener when the row keeps no copy of it; never persisted. */
    @Transient
    private String searchText;

    @Column(name = "content_hash", length = 64, nullable = false)
    private String contentHash;

    @Column(name = "version", nullable = false)
    private int version;

    @Column(name = "deleted", nullable = false)
    private boolean deleted;

    /**
     * Set while the page is in the Workspace trash (COND-162). A trashed page also has {@code deleted = true}, so every
     * query that hides tombstones hides it too (and an older backend revision does); only {@code deletedAt} tells it
     * from a tombstone left by a delete before the trash existed, which is not restorable and is revived by a write.
     */
    @Column(name = "deleted_at")
    private OffsetDateTime deletedAt;

    /** Who trashed it; null when a machine actor did (see {@link #deletedByLabel}). */
    @Column(name = "deleted_by", length = 36)
    private String deletedBy;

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
        if (version == 0) {
            version = 1;
        }
        OffsetDateTime now = OffsetDateTime.now();
        createdAt = now;
        updatedAt = now;
    }

    @PreUpdate
    protected void onUpdate() {
        updatedAt = OffsetDateTime.now();
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public String getProjectId() { return projectId; }
    public void setProjectId(String projectId) { this.projectId = projectId; }

    public String getPath() { return path; }
    public void setPath(String path) { this.path = path; }

    public String getPageType() { return pageType; }
    public void setPageType(String pageType) { this.pageType = pageType; }

    public String getTitle() { return title; }
    public void setTitle(String title) { this.title = title; }

    public String getDescription() { return description; }
    public void setDescription(String description) { this.description = description; }

    public Map<String, Object> getFrontmatter() { return frontmatter; }
    public void setFrontmatter(Map<String, Object> frontmatter) { this.frontmatter = frontmatter; }

    public String getBody() { return body; }
    public void setBody(String body) { this.body = body; }

    public String getStoragePath() { return storagePath; }
    public void setStoragePath(String storagePath) { this.storagePath = storagePath; }

    public Long getSizeBytes() { return sizeBytes; }
    public void setSizeBytes(Long sizeBytes) { this.sizeBytes = sizeBytes; }

    public String getSearchText() { return searchText; }
    public void setSearchText(String searchText) { this.searchText = searchText; }

    public String getContentHash() { return contentHash; }
    public void setContentHash(String contentHash) { this.contentHash = contentHash; }

    public int getVersion() { return version; }
    public void setVersion(int version) { this.version = version; }

    public boolean isDeleted() { return deleted; }
    public void setDeleted(boolean deleted) { this.deleted = deleted; }

    public OffsetDateTime getDeletedAt() { return deletedAt; }
    public void setDeletedAt(OffsetDateTime deletedAt) { this.deletedAt = deletedAt; }

    public String getDeletedBy() { return deletedBy; }
    public void setDeletedBy(String deletedBy) { this.deletedBy = deletedBy; }

    public String getDeletedByLabel() { return deletedByLabel; }
    public void setDeletedByLabel(String deletedByLabel) { this.deletedByLabel = deletedByLabel; }

    public OffsetDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(OffsetDateTime createdAt) { this.createdAt = createdAt; }

    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(OffsetDateTime updatedAt) { this.updatedAt = updatedAt; }
}
