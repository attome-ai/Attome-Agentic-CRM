-- L3: the people of a data domain have one home, governance_role. A domain's
-- own steward and deputy columns said the same a second time and each reader
-- looked at only one of the two: a steward named on the domain got no quality
-- issues, one given the role could not decide access requests.
--
-- The two columns stay for a return to the release before this one, until
-- contract/0436 takes them away. Nothing keeps them up to date any more, so
-- what they say counts only now, in the one run a migration gets.
SET LOCAL lock_timeout = '5s';

INSERT INTO governance_role (domain_ref, user_id, role)
SELECT id, steward_ref, 'steward' FROM data_domain
 WHERE steward_ref IS NOT NULL AND is_deleted = false
UNION
SELECT id, deputy_ref, 'deputy' FROM data_domain
 WHERE deputy_ref IS NOT NULL AND is_deleted = false
ON CONFLICT DO NOTHING;
