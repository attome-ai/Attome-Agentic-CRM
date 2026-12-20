-- AE2-T4: the most linear memory each extension run held, beside its time
-- and fuel. Runs logged before it read 0.
SET LOCAL lock_timeout = '5s';

ALTER TABLE extension_run
    ADD COLUMN IF NOT EXISTS memory_peak_bytes bigint NOT NULL DEFAULT 0
    CHECK (memory_peak_bytes >= 0);
