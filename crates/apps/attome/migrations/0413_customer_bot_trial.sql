-- N18-T7: an agent in testing (AH6) may answer real customers on its chats in
-- trial mode, recording every change for staff instead of making it. Off by
-- default: an agent in testing then answers nobody.
ALTER TABLE customer_bot_access
    ADD COLUMN IF NOT EXISTS trial_with_customers boolean NOT NULL DEFAULT false;
