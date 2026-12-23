-- Which version of the word rules each indexed text was prepared with
-- (`attome_search::project::TEXT_VERSION`).
--
-- A query finds a record only when both were cut into words by the same rules,
-- and a row is otherwise written again only when its record changes. So the
-- search drain rewrites the rows below the current version in the background,
-- and new rules reach a record nobody edits. 0 is every row written before the
-- version was kept.
--
-- Only the search drain writes these tables, so the short write lock of a
-- plain CREATE INDEX holds back nothing a user waits on.
SET LOCAL lock_timeout = '5s';

ALTER TABLE search_index
    ADD COLUMN IF NOT EXISTS text_version smallint NOT NULL DEFAULT 0;
ALTER TABLE record_chunk
    ADD COLUMN IF NOT EXISTS text_version smallint NOT NULL DEFAULT 0;
ALTER TABLE knowledge_chunk
    ADD COLUMN IF NOT EXISTS text_version smallint NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS search_index_text_version_idx ON search_index (text_version);
CREATE INDEX IF NOT EXISTS record_chunk_text_version_idx ON record_chunk (text_version);
CREATE INDEX IF NOT EXISTS knowledge_chunk_text_version_idx ON knowledge_chunk (text_version);
