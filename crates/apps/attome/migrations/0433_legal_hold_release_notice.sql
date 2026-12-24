-- R4-T1: whoever keeps something for a legal matter is asked to do so "until
-- you are told the hold is released". This says that they were told.
SET LOCAL lock_timeout = '5s';

ALTER TABLE legal_hold_custodian
    ADD COLUMN IF NOT EXISTS release_told_at timestamptz;
