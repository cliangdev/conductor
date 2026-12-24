-- "Changed since you reviewed" (COND-174). A verdict records the content hash of every live document of its Work Item,
-- so a later listing can tell whether any of them changed (by hash, so every save source counts). Expand only.
--
-- reviews.documents_snapshot_at says a snapshot was taken: null on every verdict given before this ships, which are
-- never reported stale. A snapshot of an item with no documents has no rows, so the column (not the row count) is what
-- tells "nothing to compare" from "never snapshotted".
ALTER TABLE reviews ADD COLUMN documents_snapshot_at TIMESTAMP WITH TIME ZONE;

-- document_id has no foreign key on purpose: a document that was later hard-deleted must still read as "removed".
CREATE TABLE review_document_snapshots (
    id             VARCHAR(36)  PRIMARY KEY,
    review_id      VARCHAR(36)  NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    document_id    VARCHAR(36)  NOT NULL,
    filename       VARCHAR(255) NOT NULL,
    content_hash   VARCHAR(64),
    version_number INTEGER,
    CONSTRAINT uq_review_document_snapshot UNIQUE (review_id, document_id)
);
