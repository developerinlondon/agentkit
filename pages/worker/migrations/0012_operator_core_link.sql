-- The operator's first Neutron Core sign-in used an address Pages did not know,
-- so it opened a second, empty account. This moves that sign-in, and any open
-- session, to the operator's existing account. Does nothing when either account
-- is absent, when the second account owns pages, or when the existing account
-- already has a Neutron Core sign-in.
INSERT INTO identity_audit (at, provider, subject, user_id, how)
SELECT unixepoch(), provider, subject, 'usr_JhkMruUHcuvCLga1GdaPfw', 'operator_link'
  FROM identities
 WHERE provider = 'https://id.neutroncore.ai'
   AND subject = 'usr_DlNxmT8vuWKexr2eeAOLsw'
   AND user_id = 'usr_DlNxmT8vuWKexr2eeAOLsw'
   AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_JhkMruUHcuvCLga1GdaPfw')
   AND NOT EXISTS (SELECT 1 FROM pages WHERE owner_id = 'usr_DlNxmT8vuWKexr2eeAOLsw')
   AND NOT EXISTS (SELECT 1 FROM identities held
                    WHERE held.provider = 'https://id.neutroncore.ai'
                      AND held.user_id = 'usr_JhkMruUHcuvCLga1GdaPfw');

UPDATE identities SET user_id = 'usr_JhkMruUHcuvCLga1GdaPfw', linked_at = unixepoch()
 WHERE provider = 'https://id.neutroncore.ai'
   AND subject = 'usr_DlNxmT8vuWKexr2eeAOLsw'
   AND user_id = 'usr_DlNxmT8vuWKexr2eeAOLsw'
   AND EXISTS (SELECT 1 FROM users WHERE id = 'usr_JhkMruUHcuvCLga1GdaPfw')
   AND NOT EXISTS (SELECT 1 FROM pages WHERE owner_id = 'usr_DlNxmT8vuWKexr2eeAOLsw')
   AND NOT EXISTS (SELECT 1 FROM identities held
                    WHERE held.provider = 'https://id.neutroncore.ai'
                      AND held.user_id = 'usr_JhkMruUHcuvCLga1GdaPfw');

UPDATE sessions SET user_id = 'usr_JhkMruUHcuvCLga1GdaPfw'
 WHERE user_id = 'usr_DlNxmT8vuWKexr2eeAOLsw'
   AND EXISTS (SELECT 1 FROM identities
                WHERE provider = 'https://id.neutroncore.ai'
                  AND subject = 'usr_DlNxmT8vuWKexr2eeAOLsw'
                  AND user_id = 'usr_JhkMruUHcuvCLga1GdaPfw');
