-- One row per accepted Neutron Core service token, keyed by the hash of its
-- jti, so a token is spent once. The cron prunes rows past expiry.
CREATE TABLE IF NOT EXISTS core_token_replays (
  jti_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- The operator's Neutron Core organisation publishes into the operator's
-- existing account. Does nothing when the account is absent or either side
-- already has an organisation link.
INSERT INTO identity_audit (at, provider, subject, user_id, how)
SELECT unixepoch(), 'neutroncore-org', 'org_2fclzm6zrc4yw2opwvwq', users.id, 'operator_org_link'
  FROM users
 WHERE users.id = 'usr_JhkMruUHcuvCLga1GdaPfw'
   AND NOT EXISTS (SELECT 1 FROM identities
                    WHERE provider = 'neutroncore-org'
                      AND (subject = 'org_2fclzm6zrc4yw2opwvwq' OR user_id = users.id));

INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
SELECT 'neutroncore-org', 'org_2fclzm6zrc4yw2opwvwq', users.id, NULL, 0, unixepoch()
  FROM users
 WHERE users.id = 'usr_JhkMruUHcuvCLga1GdaPfw'
   AND NOT EXISTS (SELECT 1 FROM identities
                    WHERE provider = 'neutroncore-org'
                      AND (subject = 'org_2fclzm6zrc4yw2opwvwq' OR user_id = users.id));
