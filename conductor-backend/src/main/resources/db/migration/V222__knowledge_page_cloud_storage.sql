-- Wiki page content in cloud storage (COND-146). A page write stores the rendered page (frontmatter + body) as an
-- immutable object named by its SHA-256 ({projectId}/knowledge/{pageId}/{hash}); the page and revision rows point
-- at it (storage_path) and hold the hash and size. The row's own frontmatter/body become an optional copy that the
-- application writes while conductor.knowledge.row-copy.enabled is on, so an older backend still reads them.
--
-- Additive only, nothing is dropped. Every new column is nullable (or defaulted) so the previous backend revision,
-- which knows none of them, keeps inserting rows on this schema. Rows written before this keep their text and have
-- no storage_path; the reader serves them from the row.
--
-- knowledge_pages.search_vector (V90) is generated from body: a page with no row copy has a NULL vector there.
-- Nothing reads it since COND-143 moved search to document_search_index; it stays for the older backend.
ALTER TABLE knowledge_pages ALTER COLUMN frontmatter DROP NOT NULL;
ALTER TABLE knowledge_pages ALTER COLUMN body DROP NOT NULL;
ALTER TABLE knowledge_pages ADD COLUMN storage_path TEXT;
ALTER TABLE knowledge_pages ADD COLUMN size_bytes BIGINT;

-- Revision history fields, as document_versions (V213): who and how a version arrived, an optional name, and the
-- version number a restore came from (same page). source is null for rows written before this; a backfill (COND-151)
-- fills it. author_id/author_label say "a user or a label"; the actor JSON stays as written.
ALTER TABLE knowledge_page_revisions ADD COLUMN storage_path TEXT;
ALTER TABLE knowledge_page_revisions ADD COLUMN size_bytes BIGINT;
ALTER TABLE knowledge_page_revisions ADD COLUMN source VARCHAR(20);
ALTER TABLE knowledge_page_revisions ADD COLUMN name VARCHAR(255);
ALTER TABLE knowledge_page_revisions ADD COLUMN restored_from INTEGER;
ALTER TABLE knowledge_page_revisions ADD COLUMN author_id VARCHAR(36);
ALTER TABLE knowledge_page_revisions ADD COLUMN author_label VARCHAR(255);
-- NOT VALID: adding a validated constraint scans the whole table under a strong lock. Existing rows hold NULL in the new
-- column(s), so validation would be moot; new and updated rows are still checked.
ALTER TABLE knowledge_page_revisions ADD CONSTRAINT fk_knowledge_page_revisions_author
    FOREIGN KEY (author_id) REFERENCES users (id) NOT VALID;
ALTER TABLE knowledge_page_revisions ADD CONSTRAINT chk_knowledge_page_revisions_source
    CHECK (source IS NULL OR source IN ('web', 'api', 'agent', 'suggestion', 'restore', 'migration')) NOT VALID;
