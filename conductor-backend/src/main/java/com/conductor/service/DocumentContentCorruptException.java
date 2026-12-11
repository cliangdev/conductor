package com.conductor.service;

/** A document's stored object does not hash to the row's content hash: it is never returned to a caller. */
public class DocumentContentCorruptException extends RuntimeException {

    public DocumentContentCorruptException(String documentId, String storagePath) {
        super("The stored content of document " + documentId + " does not match its hash (" + storagePath + ")");
    }
}
