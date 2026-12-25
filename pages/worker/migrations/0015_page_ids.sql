-- Tells a page apart from a later one at the same slug, so a write claimed for
-- the first is never stored in the second. NULL on rows from before this, which
-- no new row has.
ALTER TABLE pages ADD COLUMN page_id TEXT;
