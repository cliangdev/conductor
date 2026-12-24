package com.conductor.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.OffsetDateTime;

/**
 * A name a document had before a rename (V234). Read through the repository; rows are written by
 * {@code DocumentPastFilenameRepository#remember}.
 */
@Entity
@Table(name = "document_past_filenames")
public class DocumentPastFilename {

    @Id
    @Column(name = "id", length = 36, nullable = false, updatable = false)
    private String id;

    @Column(name = "document_id", length = 36, nullable = false, updatable = false)
    private String documentId;

    @Column(name = "work_item_id", length = 36, nullable = false, updatable = false)
    private String workItemId;

    @Column(name = "filename", length = 255, nullable = false, updatable = false)
    private String filename;

    @Column(name = "renamed_at", nullable = false)
    private OffsetDateTime renamedAt;

    protected DocumentPastFilename() {
    }

    public String getDocumentId() { return documentId; }
    public String getFilename() { return filename; }
    public OffsetDateTime getRenamedAt() { return renamedAt; }
}
