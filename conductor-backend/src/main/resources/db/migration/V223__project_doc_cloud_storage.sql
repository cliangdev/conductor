-- Project Doc content in cloud storage (COND-149). A save stores the doc's text as an immutable object named by its
-- SHA-256 ({projectId}/docs/{docId}/{hash}); the doc row and each version row point at it (storage_path) and hold the
-- hash and size. The rows' own content becomes an optional copy that the application writes while
-- conductor.project-docs.row-copy.enabled is on, so an older backend still reads it.
--
-- Additive only, nothing is dropped. Every new column is nullable so the previous backend revision, which knows none
-- of them, keeps inserting rows on this schema. Rows written before this keep their text and have no storage_path; the
-- reader serves them from the row. Existing version numbers are untouched.
--
-- project_docs.search_vector (V126) is generated from content: a doc with no row copy has an empty vector there.
-- Nothing reads it since COND-143 moved search to document_search_index; it stays for the older backend.
ALTER TABLE project_docs ADD COLUMN content_hash VARCHAR(64);
ALTER TABLE project_docs ADD COLUMN storage_path TEXT;
ALTER TABLE project_docs ADD COLUMN size_bytes BIGINT;

-- Version history fields, as document_versions (V213): who and how a version arrived, an optional name, and the
-- version number a restore came from (same doc). source is null for rows written before this; a backfill (COND-151)
-- fills it. content_hash / storage_path / size_bytes are null on those rows too.
ALTER TABLE doc_versions ALTER COLUMN content DROP NOT NULL;
ALTER TABLE doc_versions ADD COLUMN content_hash VARCHAR(64);
ALTER TABLE doc_versions ADD COLUMN storage_path TEXT;
ALTER TABLE doc_versions ADD COLUMN size_bytes BIGINT;
ALTER TABLE doc_versions ADD COLUMN source VARCHAR(20);
ALTER TABLE doc_versions ADD COLUMN name VARCHAR(255);
ALTER TABLE doc_versions ADD COLUMN restored_from INTEGER;
-- NOT VALID: adding a validated constraint scans the whole table under a strong lock. Existing rows hold NULL in the new
-- column(s), so validation would be moot; new and updated rows are still checked.
ALTER TABLE doc_versions ADD CONSTRAINT chk_doc_versions_source
    CHECK (source IS NULL OR source IN ('web', 'api', 'agent', 'suggestion', 'restore', 'migration')) NOT VALID;
