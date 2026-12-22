-- The bundle ledger: nothing reads or writes it since packages and
-- configuration apply as changesets (0419 took what installs still needed).
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS metadata_bundle_plan;
