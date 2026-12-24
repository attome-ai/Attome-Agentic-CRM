-- What a crawled page calls itself, which is also the name of the knowledge
-- item it becomes (`imported_title` is the one it gave its item, so that a name
-- somebody chose is not written over), and why a page could not be read.
-- `acts_as` is the person a source works for: whoever saved its settings last;
-- empty, whoever added it.
--
-- Gone: the pages marked as chosen (an import names its pages); a source's
-- audience, which nothing read (who may read a knowledge item is decided by the
-- rights on the item and its source); and its two page counters, which are
-- counted now, because an item can be deleted again.
SET LOCAL lock_timeout = '5s';

ALTER TABLE webcrawl_page
    ADD COLUMN IF NOT EXISTS title text,
    ADD COLUMN IF NOT EXISTS imported_title text,
    ADD COLUMN IF NOT EXISTS fault text,
    DROP COLUMN IF EXISTS is_selected;

ALTER TABLE webcrawl_target
    ADD COLUMN IF NOT EXISTS acts_as uuid,
    DROP COLUMN IF EXISTS audience,
    DROP COLUMN IF EXISTS pages_found,
    DROP COLUMN IF EXISTS pages_imported;
