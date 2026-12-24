-- A move from another system goes into many record types, each named by its
-- model mapping (0307), so its project names none. A file's project still
-- names the one the file goes into.
SET LOCAL lock_timeout = '5s';

ALTER TABLE migration_project ALTER COLUMN target_entity DROP NOT NULL;

ALTER TABLE migration_project DROP CONSTRAINT IF EXISTS migration_project_target_check;
ALTER TABLE migration_project ADD CONSTRAINT migration_project_target_check
    CHECK (target_entity IS NOT NULL OR source_kind = 'connector');

-- What a load writes after its imports (a link that had to wait, a file)
-- carries the import's ledger along, found by the record.
CREATE INDEX IF NOT EXISTS import_row_record_idx ON import_row (record_id);
