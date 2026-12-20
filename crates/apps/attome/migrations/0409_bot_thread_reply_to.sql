-- N18-T6: a channel bot can tell a customer later what staff decided about a
-- change they confirmed, so a thread keeps the number the person last wrote
-- from and when (WhatsApp allows free text for 24 hours after it).
SET LOCAL lock_timeout = '5s';

ALTER TABLE bot_thread
    ADD COLUMN IF NOT EXISTS last_from text,
    ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz;
