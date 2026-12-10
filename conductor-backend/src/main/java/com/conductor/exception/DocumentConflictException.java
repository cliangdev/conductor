package com.conductor.exception;

/**
 * 409 for a document write whose base hash is not the document's current hash. The body carries
 * {@code currentContentHash} (never the content) so the caller can read, merge and retry; null when the document
 * no longer exists or the hash cannot be read.
 */
public class DocumentConflictException extends ConflictException {

    private final String currentContentHash;

    public DocumentConflictException(String message, String currentContentHash) {
        super(message);
        this.currentContentHash = currentContentHash;
    }

    public String currentContentHash() {
        return currentContentHash;
    }
}
