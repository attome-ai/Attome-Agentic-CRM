-- A package installs through the changeset engine. `changeset_id` names the
-- changeset that installs it (none when the package changes no metadata, such
-- as a new build of a component), and `bundle` keeps what this version set,
-- which an upgrade, the drift report and an uninstall read back. A package's
-- files belong to its install.
SET LOCAL lock_timeout = '5s';

ALTER TABLE package_install
    ADD COLUMN IF NOT EXISTS changeset_id uuid,
    ADD COLUMN IF NOT EXISTS bundle jsonb;

UPDATE package_install i
   SET bundle = p.bundle
  FROM metadata_bundle_plan p
 WHERE p.id = i.plan_ref AND i.bundle IS NULL;

CREATE INDEX IF NOT EXISTS package_install_changeset_idx
    ON package_install (changeset_id) WHERE changeset_id IS NOT NULL;

-- Files staged for an install that was never recorded are never served.
DELETE FROM package_file f
 WHERE NOT EXISTS (SELECT 1 FROM package_install i WHERE i.plan_ref = f.plan_ref);

ALTER TABLE package_file DROP CONSTRAINT IF EXISTS package_file_plan_ref_fkey;
ALTER TABLE package_file DROP CONSTRAINT IF EXISTS package_file_install_fkey;
ALTER TABLE package_file
    ADD CONSTRAINT package_file_install_fkey
    FOREIGN KEY (plan_ref) REFERENCES package_install (plan_ref) ON DELETE CASCADE;

-- The screen over the retired bundle ledger is gone; so is its menu entry.
DELETE FROM sidebar_mm_privilege
 WHERE sidebar_ref IN (SELECT id FROM sidebar WHERE route = '/xrm/admin/metadata/bundles');
DELETE FROM sidebar WHERE route = '/xrm/admin/metadata/bundles';
