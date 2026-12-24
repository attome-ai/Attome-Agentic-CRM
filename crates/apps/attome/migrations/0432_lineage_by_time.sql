-- L5: the lineage graph is read as it stood on a day, not at a version number.
-- Only queries, flows and links made by hand ever got a number, so a dashboard,
-- a metric, a form or a view had no past, and two people who published at the
-- same moment refused each other over the next one. A link now says since when
-- it is there (`metadata_reference.created_at`), a replaced one until when.
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
    -- What a metadata object does with its target stood in a column of its own,
    -- which the graph never read.
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'metadata_reference'
                  AND column_name = 'mode') THEN
        UPDATE metadata_reference SET edge_kind = mode
         WHERE mode <> 'reads' AND edge_kind = 'reads';
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'lineage_edge_history'
                  AND column_name = 'valid_from') THEN
        ALTER TABLE lineage_edge_history
            ADD COLUMN IF NOT EXISTS written_at timestamptz,
            ADD COLUMN IF NOT EXISTS replaced_at timestamptz;
        -- Version 0 stood for "before there were versions".
        UPDATE lineage_edge_history h
           SET written_at = COALESCE(
                   (SELECT v.published_at FROM lineage_version v WHERE v.version = h.valid_from),
                   'epoch'),
               replaced_at = COALESCE(
                   (SELECT v.published_at FROM lineage_version v WHERE v.version = h.valid_to),
                   now());
    END IF;
END $$;

ALTER TABLE lineage_edge_history
    ALTER COLUMN written_at SET NOT NULL,
    ALTER COLUMN replaced_at SET NOT NULL,
    DROP COLUMN IF EXISTS valid_from,
    DROP COLUMN IF EXISTS valid_to;

CREATE INDEX IF NOT EXISTS lineage_edge_history_replaced_idx
    ON lineage_edge_history (replaced_at, written_at);

ALTER TABLE metadata_reference
    DROP COLUMN IF EXISTS mode,
    DROP COLUMN IF EXISTS graph_version;

DROP TABLE IF EXISTS lineage_version;
