-- N18-T4 and N18-T9: the flows and custom actions a portal role may run
-- through the customer bot, given one by one; a role has none by default.
-- A signed-in customer runs what their role was given, a visitor what the
-- portal's visitor role was given. `kind` is 'flow' (a published workflow
-- definition's logical name) or 'custom_action' (a published custom action's
-- id, `custom.<name>`). Changed through the portal admin API, audited.
CREATE TABLE IF NOT EXISTS webportal_role_flow (
    role_id uuid NOT NULL REFERENCES webportal_role (id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('flow', 'custom_action')),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (role_id, kind, name)
);

GRANT SELECT, INSERT, DELETE ON webportal_role_flow TO attome_runtime;
GRANT SELECT ON webportal_role_flow TO attome_readonly;
