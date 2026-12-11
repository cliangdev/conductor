package com.conductor.exception;

import org.springframework.http.HttpStatus;

/**
 * A refusal with a stable machine-readable {@code code} the frontend maps to its own message. Rendered as
 * problem+json: the HTTP status, a plain {@code detail} and the {@code code} member.
 */
public class CodedException extends RuntimeException {

    private final HttpStatus status;
    private final String code;

    public CodedException(HttpStatus status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public HttpStatus status() { return status; }

    public String code() { return code; }
}
