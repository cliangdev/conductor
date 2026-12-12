package com.conductor.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "doc_versions")
public class DocVersion {

    @Id
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "doc_id", nullable = false)
    private ProjectDoc doc;

    @Column(name = "version_number", nullable = false)
    private Integer versionNumber;

    /** The text while the row copy is on, and for versions from before cloud storage; otherwise null. */
    @Column(name = "content", columnDefinition = "TEXT")
    private String content;

    /** SHA-256 hex of the text; null for a version from before cloud storage. */
    @Column(name = "content_hash", length = 64)
    private String contentHash;

    /** The hash-named object holding the text; null for a version from before cloud storage. */
    @Column(name = "storage_path")
    private String storagePath;

    @Column(name = "size_bytes")
    private Long sizeBytes;

    /** How the save arrived: web, api, agent, suggestion, restore, migration. Null before history fields existed. */
    @Column(name = "source", length = 20)
    private String source;

    @Column(name = "name", length = 255)
    private String name;

    /** The version number this one restored, within the same doc. */
    @Column(name = "restored_from")
    private Integer restoredFrom;

    /** Null when a machine actor wrote this version — {@link #authorLabel} carries its identity instead. */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "author_id")
    private User author;

    @Column(name = "author_label", length = 255)
    private String authorLabel;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @PrePersist
    protected void onCreate() {
        if (id == null) {
            id = UUID.randomUUID().toString();
        }
        createdAt = OffsetDateTime.now();
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public ProjectDoc getDoc() { return doc; }
    public void setDoc(ProjectDoc doc) { this.doc = doc; }

    public Integer getVersionNumber() { return versionNumber; }
    public void setVersionNumber(Integer versionNumber) { this.versionNumber = versionNumber; }

    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }

    public String getContentHash() { return contentHash; }
    public void setContentHash(String contentHash) { this.contentHash = contentHash; }

    public String getStoragePath() { return storagePath; }
    public void setStoragePath(String storagePath) { this.storagePath = storagePath; }

    public Long getSizeBytes() { return sizeBytes; }
    public void setSizeBytes(Long sizeBytes) { this.sizeBytes = sizeBytes; }

    public String getSource() { return source; }
    public void setSource(String source) { this.source = source; }

    public String getName() { return name; }
    public void setName(String name) { this.name = name; }

    public Integer getRestoredFrom() { return restoredFrom; }
    public void setRestoredFrom(Integer restoredFrom) { this.restoredFrom = restoredFrom; }

    public User getAuthor() { return author; }
    public void setAuthor(User author) { this.author = author; }

    public String getAuthorLabel() { return authorLabel; }
    public void setAuthorLabel(String authorLabel) { this.authorLabel = authorLabel; }

    public OffsetDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(OffsetDateTime createdAt) { this.createdAt = createdAt; }
}
