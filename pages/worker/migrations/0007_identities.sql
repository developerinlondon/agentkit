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

CREATE INDEX IF NOT EXISTS identities_user_id ON identities(user_id);

INSERT OR IGNORE INTO identities (provider, subject, user_id, email, email_verified, linked_at)
SELECT 'assay', id, id, email, 1, created_at FROM users;

-- States minted before this migration went to the Assay issuer.
ALTER TABLE oauth_states ADD COLUMN provider TEXT NOT NULL DEFAULT 'assay';
ALTER TABLE oauth_states ADD COLUMN link_user_id TEXT;
