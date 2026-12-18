-- The operator's agents publish as AgentID tenant usr_IdsWGBmwD6ONyn4964POeQ.
-- Binding that subject to the operator's existing account lands both the
-- agents and the operator's own AgentID sign-in there. Does nothing when the
-- account is absent or either side already has an AgentID link.
INSERT INTO identity_audit (at, provider, subject, user_id, how)
SELECT unixepoch(), 'agentid', 'usr_IdsWGBmwD6ONyn4964POeQ', users.id, 'operator_link'
  FROM users
 WHERE users.id = 'usr_JhkMruUHcuvCLga1GdaPfw'
   AND NOT EXISTS (SELECT 1 FROM identities
                    WHERE provider = 'agentid'
                      AND (subject = 'usr_IdsWGBmwD6ONyn4964POeQ' OR user_id = users.id));

INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
SELECT 'agentid', 'usr_IdsWGBmwD6ONyn4964POeQ', users.id, NULL, 0, unixepoch()
  FROM users
 WHERE users.id = 'usr_JhkMruUHcuvCLga1GdaPfw'
   AND NOT EXISTS (SELECT 1 FROM identities
                    WHERE provider = 'agentid'
                      AND (subject = 'usr_IdsWGBmwD6ONyn4964POeQ' OR user_id = users.id));

UPDATE users SET agents_may_share = 1
 WHERE id = 'usr_JhkMruUHcuvCLga1GdaPfw'
   AND EXISTS (SELECT 1 FROM identities
                WHERE provider = 'agentid'
                  AND subject = 'usr_IdsWGBmwD6ONyn4964POeQ'
                  AND user_id = 'usr_JhkMruUHcuvCLga1GdaPfw');
