-- The three examples linked from the public Pages index predate accounts and
-- had no row, so any account could claim the slug and replace them. They now
-- belong to the operator's account and stay readable by everyone.
INSERT OR IGNORE INTO pages (slug, owner_id, title, visibility, created_at, updated_at)
SELECT example.slug, users.id, NULL, 'public', unixepoch(), unixepoch()
  FROM (SELECT 'skill-test' AS slug
        UNION ALL SELECT 'skill-test/deck'
        UNION ALL SELECT 'design/agentkit-pages') AS example
  JOIN users ON users.id = 'usr_JhkMruUHcuvCLga1GdaPfw';
