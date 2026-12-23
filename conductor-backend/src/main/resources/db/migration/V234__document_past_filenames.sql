-- Names a document had before a rename (COND-193), so an old ?doc= link or an editor that opened the old name
-- still finds it. Expand only: a new table, no change to documents, so the previous backend runs against it
-- (it never reads or writes the table, and renames simply leave no past name).
--
-- One row per (document, name): renaming a -> b -> a keeps a single row for a and b, each with the time of its
-- latest rename. work_item_id is kept on the row so a past name is only ever looked up inside one Work Item.
-- Both foreign keys cascade: purging a document or deleting its Work Item removes its past names. A past name
-- never blocks a new document from taking it, so there is deliberately no uniqueness across documents.
CREATE TABLE document_past_filenames (
    id           VARCHAR(36)  PRIMARY KEY,
    document_id  VARCHAR(36)  NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    work_item_id VARCHAR(36)  NOT NULL REFERENCES work_items (id) ON DELETE CASCADE,
    filename     VARCHAR(255) NOT NULL,
    renamed_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT uq_document_past_filenames UNIQUE (document_id, filename)
);

CREATE INDEX idx_document_past_filenames_lookup ON document_past_filenames (work_item_id, filename);
