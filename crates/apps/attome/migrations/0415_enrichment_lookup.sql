-- D24-T7: when each record was last asked of each enrichment provider,
-- whether or not the provider knew anything. The refresh rules re-ask a
-- record whose last lookup is older than their interval; a record never
-- looked up is a backfill, which a person queues with its cost estimate.
CREATE TABLE IF NOT EXISTS enrichment_lookup (
    entity_logicalname text NOT NULL,
    record_id uuid NOT NULL,
    provider text NOT NULL,
    looked_up_at timestamptz NOT NULL,
    PRIMARY KEY (entity_logicalname, provider, record_id)
);

CREATE INDEX IF NOT EXISTS enrichment_lookup_due_idx
    ON enrichment_lookup (entity_logicalname, provider, looked_up_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON enrichment_lookup TO attome_runtime;
GRANT SELECT ON enrichment_lookup TO attome_readonly;
