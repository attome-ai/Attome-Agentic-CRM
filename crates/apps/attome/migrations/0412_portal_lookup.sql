-- N18-T9: a portal grant may name 2 to 4 fields that, given together and all
-- matching, look up one record (an order by its number and phone) within the
-- grant's conditions. Empty allows no lookup.
ALTER TABLE webportal_grant
    ADD COLUMN IF NOT EXISTS lookup_fields text[] NOT NULL DEFAULT '{}';

-- Failed lookups, to limit guessing per chat and per looked-up value. The
-- value is kept only as a hash. Rows older than a day are removed as new
-- ones are written.
CREATE TABLE IF NOT EXISTS portal_lookup_miss (
    agent_session_id uuid NOT NULL,
    entity text NOT NULL,
    key_hash text NOT NULL,
    missed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portal_lookup_miss_session
    ON portal_lookup_miss (agent_session_id, missed_at);
CREATE INDEX IF NOT EXISTS portal_lookup_miss_key
    ON portal_lookup_miss (entity, key_hash, missed_at);

GRANT SELECT, INSERT, DELETE ON portal_lookup_miss TO attome_runtime;
GRANT SELECT ON portal_lookup_miss TO attome_readonly;
