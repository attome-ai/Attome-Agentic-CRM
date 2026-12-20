-- AB3-T12 (owner decision, 2026-12-20): Solo's recovery point matches its
-- backup. Solo backs up once a day with pg_dump and archives no WAL, so a
-- disaster loses up to a day; the seeded promise of 5 minutes (1 hour for
-- ransomware) could not be kept or proven. Only rows still at the seeded
-- value are changed: a target an operator set through the API is kept.
-- Running it again changes nothing.
UPDATE ops_recovery_target
   SET rpo_seconds = 86400,
       row_version = row_version + 1
 WHERE profile = 'solo'
   AND updated_by IS NULL
   AND ((scenario = 'ransomware' AND rpo_seconds = 3600)
        OR (scenario <> 'ransomware' AND rpo_seconds = 300));
