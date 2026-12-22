-- What a changeset replaced, so it can be undone.
--
-- `changeset_undo` holds, for one applied phase, each configuration object it
-- changed as it was before and after, and the reference records it changed as
-- they were before. Record values a data step or a type change replaced go to
-- the recovery archive (encrypted, kept as long as every archived value), with
-- a digest of what replaced them: a value that no longer has it was edited
-- since, and an undo leaves it alone.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS changeset_undo (
    apply_id   uuid        PRIMARY KEY REFERENCES changeset_apply (id) ON DELETE CASCADE,
    -- Object key -> its definition, null when it was not there. While the
    -- phase runs `before` is the whole configuration and `after` is null.
    before     jsonb       NOT NULL,
    after      jsonb,
    -- [{seq, entity, key, before: {field: value} | null}]
    records    jsonb       NOT NULL DEFAULT '[]'::jsonb,
    -- The changeset that undid it, once that one applied.
    undone_by  uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON changeset_undo TO attome_runtime;

ALTER TABLE recovery_archive ADD COLUMN IF NOT EXISTS new_digest text;

ALTER TABLE recovery_archive DROP CONSTRAINT IF EXISTS ck_core_recovery_archive_reason;
ALTER TABLE recovery_archive ADD CONSTRAINT ck_core_recovery_archive_reason CHECK (
    reason = ANY (ARRAY['field_deleted', 'conversion_nulled', 'value_replaced'])
);

CREATE INDEX IF NOT EXISTS recovery_archive_changeset_idx
    ON recovery_archive (changeset_id, op_seq, id) WHERE changeset_id IS NOT NULL;

ALTER TABLE data_step_run DROP CONSTRAINT IF EXISTS ck_core_data_step_run_kind;
ALTER TABLE data_step_run ADD CONSTRAINT ck_core_data_step_run_kind CHECK (
    kind = ANY (ARRAY['copy', 'convert', 'map_values', 'set_default', 'retype', 'archive',
                      'orphan_scan', 'partition', 'split', 'extract_child',
                      'link_copy', 'restore'])
);

ALTER TABLE package_install DROP CONSTRAINT IF EXISTS package_install_data_choice_check;
ALTER TABLE package_install ADD CONSTRAINT package_install_data_choice_check CHECK (
    data_choice IN ('keep', 'export', 'delete', 'upgraded', 'undone')
);
