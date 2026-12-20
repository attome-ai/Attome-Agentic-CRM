-- N18-T9: the records a chat created through its customer bot, so a visitor
-- (who has no account to own them) may change or remove those, and only
-- those, later in the same chat. Gone with the chat's session.
CREATE TABLE IF NOT EXISTS agent_session_created_record (
    agent_session_id uuid NOT NULL REFERENCES agent_session(id) ON DELETE CASCADE,
    entity text NOT NULL,
    record_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_session_id, entity, record_id)
);

GRANT SELECT, INSERT ON agent_session_created_record TO attome_runtime;
GRANT SELECT ON agent_session_created_record TO attome_readonly;
