-- L3: the people of a data domain have one home, governance_role. A domain's
-- own steward and deputy columns said the same a second time and each reader
-- looked at only one of the two: a steward named on the domain got no quality
-- issues, one given the role could not decide access requests.
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'data_domain'
                  AND column_name = 'steward_ref') THEN
        INSERT INTO governance_role (domain_ref, user_id, role)
        SELECT id, steward_ref, 'steward' FROM data_domain
         WHERE steward_ref IS NOT NULL AND is_deleted = false
        UNION
        SELECT id, deputy_ref, 'deputy' FROM data_domain
         WHERE deputy_ref IS NOT NULL AND is_deleted = false
        ON CONFLICT DO NOTHING;
    END IF;
END $$;

ALTER TABLE data_domain
    DROP COLUMN IF EXISTS steward_ref,
    DROP COLUMN IF EXISTS deputy_ref;
