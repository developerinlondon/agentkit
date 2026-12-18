-- 0008 skips silently when a slug already has a row or the operator account is
-- missing. A database that holds accounts must end with all three examples
-- owned by the operator and public; anything else aborts the deploy. A fresh
-- database with no accounts yet (local, tests) has nothing to check.
CREATE TABLE example_pages_assert (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO example_pages_assert (ok)
SELECT NOT EXISTS (SELECT 1 FROM users)
    OR (SELECT COUNT(*) FROM pages
         WHERE slug IN ('skill-test', 'skill-test/deck', 'design/agentkit-pages')
           AND owner_id = 'usr_JhkMruUHcuvCLga1GdaPfw'
           AND visibility = 'public') = 3;
DROP TABLE example_pages_assert;
