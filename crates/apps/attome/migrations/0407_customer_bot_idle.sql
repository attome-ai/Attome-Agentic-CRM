-- N18-T7: a customer's sign-in to a bot chat ends after a time without a
-- message (attome_ai::customer_access::resolve).
SET LOCAL lock_timeout = '5s';

ALTER TABLE customer_bot_access
    ADD COLUMN IF NOT EXISTS signed_in_idle_minutes integer NOT NULL DEFAULT 30;
ALTER TABLE customer_bot_access DROP CONSTRAINT IF EXISTS customer_bot_access_idle_range;
ALTER TABLE customer_bot_access ADD CONSTRAINT customer_bot_access_idle_range
    CHECK (signed_in_idle_minutes BETWEEN 5 AND 1440);

-- When the signed-in customer last wrote to the chat.
ALTER TABLE agent_session_customer
    ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();
