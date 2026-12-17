-- Sign-in identities per account. users.id stays the key every table
-- references, so moving to a new identity provider links a row here
-- instead of rewriting owner ids. Every existing account was created by
-- the Assay issuer with users.id = its subject.
CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);

-- One identity per provider per account: an account linked to an AgentID
-- subject cannot be linked to a second one, even by concurrent callbacks.
CREATE UNIQUE INDEX IF NOT EXISTS identities_user_provider ON identities(user_id, provider);

INSERT OR IGNORE INTO identities (provider, subject, user_id, email, email_verified, linked_at)
SELECT 'assay', id, id, email, 1, created_at FROM users;

-- Append-only record of every identity linked to an account. No foreign key:
-- the record outlives the account it names.
CREATE TABLE IF NOT EXISTS identity_audit (
  at INTEGER NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL,
  how TEXT NOT NULL
);
