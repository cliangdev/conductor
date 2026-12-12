-- Version history of Work Item documents (COND-142). Every content-changing save adds one row here in the same
-- transaction as the documents row update. A version points at its content (storage_path, a hash-named immutable
-- object) and never holds the text.
--
-- Additive only: the older backend revision ignores this table, so a rollback needs no schema change.
--
-- Authorship is "a user or a label" exactly as doc_versions (V109): the CHECK keeps a byline from rendering blank.
-- source says how the save arrived; name (COND-153) and restored_from (COND-147) are created now so those tasks add
-- no migration. restored_from is the version number restored from, within the same document.
-- content_hash / size_bytes / storage_path are nullable only for rows made before history existed whose content
-- cannot be known without reading storage (no hash on the row, no text on the row).
CREATE TABLE document_versions (
    id             VARCHAR(36)  PRIMARY KEY,
    document_id    VARCHAR(36)  NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    version_number INTEGER      NOT NULL,
    content_hash   VARCHAR(64),
    size_bytes     BIGINT,
    content_type   VARCHAR(255),
    storage_path   TEXT,
    author_id      VARCHAR(36)  REFERENCES users (id),
    author_label   VARCHAR(255),
    source         VARCHAR(20)  NOT NULL,
    name           VARCHAR(255),
    restored_from  INTEGER,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT uq_document_versions_number UNIQUE (document_id, version_number),
    CONSTRAINT chk_document_versions_attribution CHECK (author_id IS NOT NULL OR author_label IS NOT NULL),
    CONSTRAINT chk_document_versions_source
        CHECK (source IN ('web', 'api', 'agent', 'suggestion', 'restore', 'migration'))
);

-- "Before history": one version per existing document, from the row alone (no storage read). The hash is the row's
-- content_hash, or the SHA-256 of its text when it has none (built in since PostgreSQL 11). The size is the
-- text's UTF-8 length when the row holds the text; a storage-only row's size stays null (shortcut: filled by a later
-- storage-reading step if a UI needs it). created_at is the document's last update: when that content was saved.
INSERT INTO document_versions (id, document_id, version_number, content_hash, size_bytes, content_type, storage_path,
                               author_label, source, name, created_at)
SELECT gen_random_uuid()::text, d.id, 1,
       COALESCE(d.content_hash, CASE WHEN d.content IS NOT NULL
                                     THEN encode(sha256(convert_to(d.content, 'UTF8')), 'hex') END),
       CASE WHEN d.content IS NOT NULL THEN octet_length(convert_to(d.content, 'UTF8')) END,
       d.content_type, d.storage_path,
       'Conductor', 'migration', 'Before history', COALESCE(d.updated_at, d.created_at, now())
FROM documents d;
