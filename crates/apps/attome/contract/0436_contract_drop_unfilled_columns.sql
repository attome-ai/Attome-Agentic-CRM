-- What nothing reads or fills since 0431, 0432 and 0435.
SET LOCAL lock_timeout = '5s';

-- The people of a data domain stand in governance_role.
ALTER TABLE IF EXISTS data_domain
    DROP COLUMN IF EXISTS steward_ref,
    DROP COLUMN IF EXISTS deputy_ref;

-- What a link does stands in edge_kind, and the lineage graph is read by time:
-- it has no version numbers.
ALTER TABLE IF EXISTS metadata_reference
    DROP COLUMN IF EXISTS mode,
    DROP COLUMN IF EXISTS graph_version;
ALTER TABLE IF EXISTS lineage_edge_history
    DROP COLUMN IF EXISTS valid_from,
    DROP COLUMN IF EXISTS valid_to;
DROP TABLE IF EXISTS lineage_version;

-- An import names the pages it takes.
ALTER TABLE IF EXISTS webcrawl_page
    DROP COLUMN IF EXISTS is_selected;

-- Who may read a knowledge item is decided by the rights on the item and its
-- source, and the pages of a source are counted when somebody looks, because an
-- item can be deleted again.
ALTER TABLE IF EXISTS webcrawl_target
    DROP COLUMN IF EXISTS audience,
    DROP COLUMN IF EXISTS pages_found,
    DROP COLUMN IF EXISTS pages_imported;
