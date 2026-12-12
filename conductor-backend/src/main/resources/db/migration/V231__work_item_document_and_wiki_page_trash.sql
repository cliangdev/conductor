-- Trash for Work Item documents and wiki pages (COND-162), as V230 did for Project Docs. Expand only: an item is
-- trashed by stamping deleted_at, so its row, versions/revisions, comments and stored objects stay until a purge
-- (COND-163) removes them. All new columns are nullable. Older backend revisions that run during the rolling deploy do
-- not know them: for those minutes they still list and read a trashed document, and may hard-delete it (harmless: the
-- cascade removes the row like any other). A trashed wiki page also has deleted = true (see KnowledgePageService), so
-- an older revision hides it; it may revive the row on a write to its path, which is the only behaviour it has.

ALTER TABLE documents ADD COLUMN deleted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE documents ADD COLUMN deleted_by VARCHAR(36);
ALTER TABLE documents ADD COLUMN deleted_by_label VARCHAR(255);

ALTER TABLE knowledge_pages ADD COLUMN deleted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE knowledge_pages ADD COLUMN deleted_by VARCHAR(36);
ALTER TABLE knowledge_pages ADD COLUMN deleted_by_label VARCHAR(255);

-- NOT VALID: no scan of the table under a lock; every new write is checked, which is all these columns need.
ALTER TABLE documents
    ADD CONSTRAINT fk_documents_deleted_by FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE knowledge_pages
    ADD CONSTRAINT fk_knowledge_pages_deleted_by FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;

-- A trashed item frees its name: uniqueness now holds among live rows only. The new index is created before the old
-- constraint goes, so there is never a moment without protection. A wiki page tombstoned before this (deleted = true,
-- deleted_at NULL) is "live" for uniqueness, so a write to its path still revives that row, as before.
CREATE UNIQUE INDEX idx_documents_live_filename ON documents (work_item_id, filename) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_knowledge_pages_live_path ON knowledge_pages (project_id, path) WHERE deleted_at IS NULL;

-- The unique constraints were created unnamed (V4, V90); find them by their columns instead of guessing the names.
DO $$
DECLARE
    c RECORD;
BEGIN
    FOR c IN
        SELECT con.conrelid::regclass AS tbl, con.conname
        FROM pg_constraint con
        WHERE con.contype = 'u'
          AND con.conrelid IN ('documents'::regclass, 'knowledge_pages'::regclass)
          AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
               FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey))
              IN (ARRAY['filename', 'work_item_id'], ARRAY['path', 'project_id'])
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
    END LOOP;
END $$;

-- The Trash page lists a Workspace's trashed items.
CREATE INDEX idx_documents_trashed ON documents (work_item_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX idx_knowledge_pages_trashed ON knowledge_pages (project_id, deleted_at) WHERE deleted_at IS NOT NULL;
