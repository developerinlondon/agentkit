ALTER TABLE pages ADD COLUMN publisher_did TEXT;
CREATE INDEX IF NOT EXISTS pages_owner_publisher ON pages(owner_id, publisher_did);

ALTER TABLE users ADD COLUMN agent_page_quota INTEGER NOT NULL DEFAULT 200;
ALTER TABLE users ADD COLUMN agents_may_share INTEGER NOT NULL DEFAULT 0;

-- The key column is named token_hash so the shared write limiter works
-- unchanged; it holds a DID (or share:<DID>) here, and an account id in
-- account_agent_write_limits, never a token hash.
CREATE TABLE IF NOT EXISTS agent_write_limits (
  token_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS account_agent_write_limits (
  token_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS page_audit (
  at INTEGER NOT NULL,
  account_id TEXT,
  slug TEXT,
  actor TEXT NOT NULL,
  via TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_audit_at ON page_audit(at);
CREATE INDEX IF NOT EXISTS page_audit_account_actor ON page_audit(account_id, actor);
CREATE INDEX IF NOT EXISTS page_audit_actor_at ON page_audit(actor, at);
