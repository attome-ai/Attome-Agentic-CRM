-- The change feed (`GET /api/v1/admin/changes`) reads who may do what, the
-- modules, the AI models and the settings from the audit trail. Access has a
-- category of its own (6), which the index on who may do what left out, and
-- modules are switched in `module_configuration`; both indexes now hold what
-- the feed asks for (attome_api::changes_admin has the same conditions).
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS idx_audit_header_change_feed_security;
CREATE INDEX IF NOT EXISTS idx_audit_header_change_feed_security
    ON audit_header (changed_on DESC, id DESC)
    WHERE ((category = 6 AND operation NOT IN (8, 31, 32))
        OR (category = 1 AND operation IN (12, 13, 14)))
      AND changed_on IS NOT NULL;

DROP INDEX IF EXISTS idx_audit_header_change_feed_entity;
CREATE INDEX IF NOT EXISTS idx_audit_header_change_feed_entity
    ON audit_header (entity_name, changed_on DESC, id DESC)
    WHERE entity_name IN ('ai_model', 'setting', 'module_configuration')
      AND changed_on IS NOT NULL;
