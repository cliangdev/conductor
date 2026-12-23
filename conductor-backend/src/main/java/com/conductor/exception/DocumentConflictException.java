package com.conductor.exception;

/**
 * 409 for a document write whose base hash is not the document's current hash. The body carries
 * {@code currentContentHash} (never the content) so the caller can read, merge and retry; null when the document
 * no longer exists or the hash cannot be read. When the filename in the request is a past name of a renamed document,
 * {@code currentFilename} is its name now (COND-193).
 */
public class DocumentConflictException extends ConflictException {

    private final String currentContentHash;
    private final String currentFilename;

    public DocumentConflictException(String message, String currentContentHash) {
        this(message, currentContentHash, null);
    }

    public DocumentConflictException(String message, String currentContentHash, String currentFilename) {
        super(message);
        this.currentContentHash = currentContentHash;
        this.currentFilename = currentFilename;
    }

    public String currentFilename() {
        return currentFilename;
    }

    public String currentContentHash() {
        return currentContentHash;
    }
}
