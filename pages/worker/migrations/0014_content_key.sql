-- Where a page's content lives. Each publish writes a new object and then
-- points the row at it, so a slow write can never replace what another publish
-- stored. NULL is a page last published before this: pages/<slug>/index.html.
ALTER TABLE pages ADD COLUMN content_key TEXT;
