/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

const PROVIDER = "neutroncore-org";

/** @param {Env} env @param {string} org @returns {Promise<Row | null>} */
export async function orgAccount(env, org) {
  return env.DB.prepare(
    `SELECT users.id, users.agents_may_share, users.agent_page_quota
       FROM identities JOIN users ON users.id = identities.user_id
      WHERE identities.provider = ? AND identities.subject = ?`,
  ).bind(PROVIDER, org).first();
}

// No person signs in to this account. The colon keeps its id out of the
// issuer's subject space, the reserved .invalid domain means no verified email
// can match it, and email_verified 0 keeps sign-in from linking to it. Ids are
// derived from the organisation, so concurrent first publishes converge.
/** @param {Env} env @param {string} org @returns {Promise<Row>} */
export async function ensureOrgAccount(env, org) {
  const existing = await orgAccount(env, org);
  if (existing) return existing;
  const userId = `${PROVIDER}:${org}`;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO users (id, email, display_name, created_at, agents_may_share)
     VALUES (?, ?, ?, ?, 1) ON CONFLICT DO NOTHING`,
  ).bind(userId, `${org}@${PROVIDER}.invalid`, `Organisation ${org}`, now).run();
  const linked = await env.DB.prepare(
    `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
     VALUES (?, ?, ?, NULL, 0, ?) ON CONFLICT DO NOTHING`,
  ).bind(PROVIDER, org, userId, now).run();
  if (linked.meta.changes === 1) {
    await env.DB.prepare(
      "INSERT INTO identity_audit (at, provider, subject, user_id, how) VALUES (?, ?, ?, ?, 'new_account')",
    ).bind(now, PROVIDER, org, userId).run();
  }
  const account = await orgAccount(env, org);
  if (!account) throw new Error("organisation account could not be created");
  return account;
}
