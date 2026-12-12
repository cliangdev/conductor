-- Trash for Project Docs (COND-161). Expand only: a doc is trashed by stamping deleted_at, so its row, versions,
-- comments and stored objects stay until a purge (COND-163) removes them. Older backend revisions that run during the
-- rolling deploy do not know these columns: for those minutes they still list and read a trashed doc and may
-- hard-delete it, which is harmless (the cascade removes the trashed row like any other).

ALTER TABLE project_docs ADD COLUMN deleted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE project_docs ADD COLUMN deleted_by VARCHAR(36);
ALTER TABLE project_docs ADD COLUMN deleted_by_label VARCHAR(255);

-- NOT VALID: no scan of the table under a lock; every new write is checked, which is all this column needs.
ALTER TABLE project_docs
    ADD CONSTRAINT fk_project_docs_deleted_by FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;

-- A trashed doc frees its title: uniqueness now holds among live docs only (V46 held it among all rows).
CREATE UNIQUE INDEX idx_project_docs_live_title_in_folder
    ON project_docs (project_id, folder_id, title)
    WHERE folder_id IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX idx_project_docs_live_title_at_root
    ON project_docs (project_id, title)
    WHERE folder_id IS NULL AND deleted_at IS NULL;
DROP INDEX idx_project_docs_unique_title_in_folder;
DROP INDEX idx_project_docs_unique_title_at_root;

-- The Trash page lists a Workspace's trashed docs.
CREATE INDEX idx_project_docs_trashed ON project_docs (project_id, deleted_at) WHERE deleted_at IS NOT NULL;
