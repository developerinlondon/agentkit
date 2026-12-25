-- A deleted page's slug stays with the account that had it. Content is stored
-- under the slug, so a write still in flight for a deleted page would otherwise
-- land on whoever took the slug next, and old links would name their page.
CREATE TABLE IF NOT EXISTS released_slugs (
  slug TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS released_slugs_owner ON released_slugs(owner_id);
