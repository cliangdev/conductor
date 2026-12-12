-- Derived search index: one row per searchable document of any kind, written by the application in the
-- same transaction as every save (see SearchIndexEntityListener). Search reads this table, never the
-- document's own columns, so content can move out of those columns later without breaking search.
-- Expand only: project_docs.search_vector and knowledge_pages.search_vector stay for older backends.
-- kind: 'project_doc', 'wiki_page' (later 'work_item_document'). Same A/B/C weights as the old vectors.

CREATE TABLE document_search_index (
    kind          VARCHAR(32)  NOT NULL,
    document_id   VARCHAR(36)  NOT NULL,
    project_id    VARCHAR(36)  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title         TEXT,
    description   TEXT,
    plain_text    TEXT         NOT NULL DEFAULT '',
    search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
        setweight(to_tsvector('english', plain_text), 'C')
    ) STORED,
    updated_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    PRIMARY KEY (kind, document_id)
);

CREATE INDEX idx_document_search_index_vector ON document_search_index USING GIN (search_vector);
CREATE INDEX idx_document_search_index_project_kind ON document_search_index (project_id, kind);

-- The backfill copies stored text as-is and stamps each row with its source's updated_at; the
-- SearchIndexReconciler job re-extracts and repairs rows an older backend revision left stale.
INSERT INTO document_search_index (kind, document_id, project_id, title, description, plain_text, updated_at)
SELECT 'project_doc', id, project_id, title, NULL, coalesce(content, ''), updated_at
FROM project_docs;

INSERT INTO document_search_index (kind, document_id, project_id, title, description, plain_text, updated_at)
SELECT 'wiki_page', id, project_id, title, description, body, updated_at
FROM knowledge_pages
WHERE deleted = false;
