package com.conductor.exception;

/** 428 — a document that already exists was written without the base hash of the version the caller read. */
public class DocumentBaseHashRequiredException extends PreconditionRequiredException {

    public DocumentBaseHashRequiredException() {
        super("This document already exists. Read it first, then send its contentHash as baseContentHash.");
    }
}
