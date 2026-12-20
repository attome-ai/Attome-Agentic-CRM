-- N18-T6/T7: a per-write approval policy may apply only above an amount: the
-- write waits for staff when the value it sets for `field` exceeds `above`
-- (attome_ai::write_policy::requires_approval).
SET LOCAL lock_timeout = '5s';

ALTER TABLE ai_write_approval_policy
    ADD COLUMN IF NOT EXISTS field text,
    ADD COLUMN IF NOT EXISTS above numeric;
ALTER TABLE ai_write_approval_policy DROP CONSTRAINT IF EXISTS ai_write_approval_policy_limit;
ALTER TABLE ai_write_approval_policy ADD CONSTRAINT ai_write_approval_policy_limit
    CHECK ((field IS NULL) = (above IS NULL)
       AND (field IS NULL OR (entity IS NOT NULL AND char_length(field) BETWEEN 1 AND 100
                              AND above >= 0)));
