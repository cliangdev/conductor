-- Idempotency keys of edit_document (COND-127). A retried edit carries the key of its first attempt; the key row is
-- written in the same transaction as the save, so the key and the edit commit or roll back together, and a retry
-- that finds the key returns the stored response instead of applying the edit again.
--
-- Scope: one key per (document, caller). user_id holds a user id or, for a project key or run token, the credential's
-- project id; it is not a foreign key because machine credentials are not users. The unique constraint is the
-- backstop for two requests with the same key racing: the second one's insert finds the first's row.
-- request_fingerprint is the SHA-256 (hex) of the canonical request, so a key reused with different edits is refused.
-- response is the JSON body the first call returned. Keys expire after 24 hours; each edit removes up to 100 expired
-- ones (any document), so the table needs no job.
CREATE TABLE document_edit_keys (
    id                  VARCHAR(36)  PRIMARY KEY,
    document_id         VARCHAR(36)  NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    user_id             VARCHAR(64)  NOT NULL,
    idempotency_key     VARCHAR(128) NOT NULL,
    request_fingerprint VARCHAR(64)  NOT NULL,
    response            TEXT         NOT NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    expires_at          TIMESTAMPTZ  NOT NULL,
    CONSTRAINT uq_document_edit_keys_scope UNIQUE (document_id, user_id, idempotency_key)
);

CREATE INDEX idx_document_edit_keys_expires_at ON document_edit_keys (expires_at);
