-- L5: the lineage graph is read as it stood on a day, not at a version number.
-- Only queries, flows and links made by hand ever got a number, so a dashboard,
-- a metric, a form or a view had no past, and two people who published at the
-- same moment refused each other over the next one. A link now says since when
-- it is there (`metadata_reference.created_at`), a replaced one until when.
--
-- Nothing fills the numbers, their table `lineage_version` or
-- `metadata_reference.mode` any more. They stay for a return to the release
-- before this one, until contract/0436 takes them away.
SET LOCAL lock_timeout = '5s';

-- What a metadata object does with its target stood in a column of its own,
-- which the graph never read.
UPDATE metadata_reference SET edge_kind = mode
 WHERE mode <> 'reads' AND edge_kind = 'reads';

ALTER TABLE lineage_edge_history
    ADD COLUMN IF NOT EXISTS written_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS replaced_at timestamptz NOT NULL DEFAULT now(),
    ALTER COLUMN valid_from DROP NOT NULL,
    ALTER COLUMN valid_to DROP NOT NULL;

-- Version 0 stood for "before there were versions".
UPDATE lineage_edge_history h
   SET written_at = COALESCE(
           (SELECT v.published_at FROM lineage_version v WHERE v.version = h.valid_from),
           'epoch'),
       replaced_at = COALESCE(
           (SELECT v.published_at FROM lineage_version v WHERE v.version = h.valid_to),
           h.replaced_at)
 WHERE h.valid_to IS NOT NULL;

CREATE INDEX IF NOT EXISTS lineage_edge_history_replaced_idx
    ON lineage_edge_history (replaced_at, written_at);
