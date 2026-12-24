-- What is written about a record is searched with it: its notes and their
-- replies, its emails, calls and messages, and its tasks and meetings
-- (`attome_search::corpus::timeline`). They were kept here only when they were
-- long, and nothing looked in them. Now each one is, however short.
--
-- Only the search drain writes record_chunk, so the short write lock of a plain
-- CREATE INDEX holds back nothing a user waits on.
SET LOCAL lock_timeout = '5s';

-- The organization of the item itself. A role that reads the notes of its own
-- organization is checked against this and not against the organization of the
-- record they are about.
ALTER TABLE record_chunk ADD COLUMN IF NOT EXISTS source_organization uuid;

-- What was kept before has the name of its field among its words and no
-- organization. Below the current version, the drain writes it again.
UPDATE record_chunk SET text_version = 0
 WHERE source_entity IN
       ('note', 'note_reply', 'communication', 'activity', 'tag_item', 'follow', 'reminder');

-- Nothing reads a vector of an item of the timeline, so it gets none, and it
-- must not be passed over again every few seconds by the search for passages
-- that still need theirs. The second index finds the ones another model made.
DROP INDEX IF EXISTS record_chunk_unembedded_idx;
CREATE INDEX IF NOT EXISTS record_chunk_to_embed_idx ON record_chunk (id)
    WHERE embedding IS NULL
      AND source_entity NOT IN ('note', 'note_reply', 'communication', 'activity');
CREATE INDEX IF NOT EXISTS record_chunk_embedding_model_idx ON record_chunk (embedding_model)
    WHERE embedding IS NOT NULL;
