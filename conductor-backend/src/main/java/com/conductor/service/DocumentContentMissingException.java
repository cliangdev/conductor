package com.conductor.service;

/**
 * A document row points at a hash-named storage object that is not there and the row holds no text of its own.
 * The row and the object are written so that this cannot happen; seeing it means storage lost an object, or a
 * newer version replaced this one between the row read and the download (the caller re-reads once for that).
 */
public class DocumentContentMissingException extends RuntimeException {

    private final String documentId;
    private final String storagePath;

    public DocumentContentMissingException(String documentId, String storagePath, Throwable cause) {
        super("The stored content of document " + documentId + " is missing (" + storagePath + ")", cause);
        this.documentId = documentId;
        this.storagePath = storagePath;
    }

    public String documentId() {
        return documentId;
    }

    public String storagePath() {
        return storagePath;
    }
}
