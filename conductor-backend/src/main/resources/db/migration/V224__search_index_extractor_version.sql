-- Which text extractor produced plain_text. The V220 backfill copied stored text as-is (version 0); the
-- application writes the current version. The reconciler re-extracts rows below the current version.
ALTER TABLE document_search_index ADD COLUMN extractor_version INT NOT NULL DEFAULT 0;
