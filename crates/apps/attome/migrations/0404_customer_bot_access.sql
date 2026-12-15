-- N18-T2..T9: what a customer-facing bot may do for the person it talks to.
-- An administrator sets it while the server runs; every message reads it again.
SET LOCAL lock_timeout = '5s';

-- The role of a portal's visitors, people who are not signed in. At most one
-- per portal, fixed when the role is created, and never given to an account.
ALTER TABLE webportal_role ADD COLUMN IF NOT EXISTS is_visitor boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS webportal_role_one_visitor_idx
    ON webportal_role (webportal_id) WHERE is_visitor;

-- One row per agent definition; no row means knowledge answers only.
CREATE TABLE IF NOT EXISTS customer_bot_access (
    agent_definition_ref uuid        PRIMARY KEY,
    webportal_id         uuid        NOT NULL,
    visitor_level        text        NOT NULL DEFAULT 'knowledge'
                         CHECK (visitor_level IN ('knowledge', 'read', 'full')),
    signed_in_level      text        NOT NULL DEFAULT 'knowledge'
                         CHECK (signed_in_level IN ('knowledge', 'read', 'full')),
    blocked_entities     text[]      NOT NULL DEFAULT '{}',
    blocked_actions      text[]      NOT NULL DEFAULT '{}',
    updated_at           timestamptz NOT NULL DEFAULT now(),
    updated_by           uuid        NOT NULL,
    row_version          bigint      NOT NULL DEFAULT 1
);
GRANT SELECT, INSERT, UPDATE, DELETE ON customer_bot_access TO attome_runtime;

-- The portal account a bot session speaks for. The sign-in it came from
-- (family and epoch) is checked again on every use, so signing out, a password
-- change or a disabled account ends it.
CREATE TABLE IF NOT EXISTS agent_session_customer (
    agent_session_id  uuid        PRIMARY KEY REFERENCES agent_session(id) ON DELETE CASCADE,
    webportal_id      uuid        NOT NULL,
    webportal_user_id uuid        NOT NULL,
    auth_epoch        integer     NOT NULL,
    family_id         uuid        NOT NULL,
    verified_at       timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_session_customer TO attome_runtime;

-- Single-use codes a signed-in portal page hands to the chat widget.
CREATE TABLE IF NOT EXISTS webportal_assistant_code (
    id                uuid        PRIMARY KEY,
    secret_hash       text        NOT NULL,
    webportal_id      uuid        NOT NULL,
    webportal_user_id uuid        NOT NULL,
    auth_epoch        integer     NOT NULL,
    family_id         uuid        NOT NULL,
    expires_at        timestamptz NOT NULL,
    used_at           timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webportal_assistant_code_user_idx
    ON webportal_assistant_code (webportal_user_id);
CREATE INDEX IF NOT EXISTS webportal_assistant_code_expires_idx
    ON webportal_assistant_code (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON webportal_assistant_code TO attome_runtime;
