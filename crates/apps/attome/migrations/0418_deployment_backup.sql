-- A backup the server made (or an operator recorded) before a configuration
-- change. On the production profile a changeset apply names one by id, and the
-- server checks the row: finished, checked, recent, and newer than the last
-- change that ran without it (attome_api::changeset::backup).
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS deployment_backup (
    id            uuid        PRIMARY KEY DEFAULT uuidv7(),
    -- `server`: pg_dump run by this deployment's worker.
    -- `external`: made by other means (pgBackRest, the database host), named
    -- by `label`; the server cannot check it and says so.
    source        text        NOT NULL CHECK (source IN ('server', 'external')),
    status        text        NOT NULL DEFAULT 'requested'
                              CHECK (status IN ('requested', 'running', 'ready', 'failed')),
    label         text        CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 500),
    archive       text,
    size_bytes    bigint      CHECK (size_bytes IS NULL OR size_bytes > 0),
    sha256        text        CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
    -- When the dump began: what it is sure to hold is everything before this.
    started_at    timestamptz,
    finished_at   timestamptz,
    error_message text,
    requested_by  uuid,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT ck_deployment_backup_external CHECK (source <> 'external' OR label IS NOT NULL),
    CONSTRAINT ck_deployment_backup_ready CHECK (
        status <> 'ready' OR (started_at IS NOT NULL
            AND (source = 'external' OR (archive IS NOT NULL AND sha256 IS NOT NULL
                 AND size_bytes IS NOT NULL))))
);

CREATE INDEX IF NOT EXISTS idx_deployment_backup_created
    ON deployment_backup (created_at DESC);

GRANT SELECT, INSERT, UPDATE ON deployment_backup TO attome_runtime;
