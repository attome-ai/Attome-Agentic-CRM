-- N18-T5: a customer signs in on WhatsApp or SMS with a one-time code sent
-- to the number their message came from (attome_ai::customer_access).
SET LOCAL lock_timeout = '5s';

-- Off until an administrator allows it for the agent.
ALTER TABLE customer_bot_access
    ADD COLUMN IF NOT EXISTS channel_sign_in boolean NOT NULL DEFAULT false;

-- True for a sign-in the chat opened itself, from a code: its refresh family
-- ends when the chat signs out. A sign-in handed over from the portal page
-- belongs to the page.
ALTER TABLE agent_session_customer
    ADD COLUMN IF NOT EXISTS own_family boolean NOT NULL DEFAULT false;

-- The account a code was sent to for this thread, until when a reply is read
-- as that code, and how many codes the thread was sent since sign_in_window_at
-- (a thread is sent a few codes an hour at most).
ALTER TABLE bot_thread
    ADD COLUMN IF NOT EXISTS sign_in_user_id uuid,
    ADD COLUMN IF NOT EXISTS sign_in_until timestamptz,
    ADD COLUMN IF NOT EXISTS sign_in_sends integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS sign_in_window_at timestamptz;
