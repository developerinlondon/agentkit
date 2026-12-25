-- Switches an operator flips with SQL, without a deploy. `publishing_paused`,
-- present, makes publish, update and delete answer 503.
CREATE TABLE IF NOT EXISTS settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
