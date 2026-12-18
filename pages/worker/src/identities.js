import { asciiLower } from "./pages-acl.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

const now = () => Math.floor(Date.now() / 1000);
const NON_ASCII = /[^\x20-\x7e]/;

/** @param {Env} env @param {string} provider @param {string} subject */
async function ownerOf(env, provider, subject) {
  return (await env.DB.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?")
    .bind(provider, subject).first())?.user_id ?? null;
}

/** @param {Env} env @param {string} provider @param {string} subject @param {string} userId @param {string} how */
function audit(env, provider, subject, userId, how) {
  return env.DB.prepare(
    "INSERT INTO identity_audit (at, provider, subject, user_id, how) VALUES (?, ?, ?, ?, ?)",
  ).bind(now(), provider, subject, userId, how).run();
}

// users.email follows the current verified address, unless another account
// holds it: then the stored value stays and sign-in still succeeds.
/** @param {Env} env @param {string} userId @param {string} email */
async function followEmail(env, userId, email) {
  await env.DB.prepare(
    `UPDATE users SET email = ?
      WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users other WHERE lower(other.email) = ? AND other.id <> ?)`,
  ).bind(email, userId, email, userId).run();
}

/** @param {Env} env @param {string} provider @param {string} email @returns {Promise<Row | null>} */
function verifiedHolder(env, provider, email) {
  if (NON_ASCII.test(email)) return Promise.resolve(null);
  return env.DB.prepare(
    `SELECT users.id,
            EXISTS (SELECT 1 FROM identities mine WHERE mine.user_id = users.id AND mine.provider = ?) AS claimed
       FROM users
      WHERE lower(users.email) = ?
        AND EXISTS (SELECT 1 FROM identities seen WHERE seen.user_id = users.id AND seen.email_verified = 1)`,
  ).bind(provider, email).first();
}

// An account created from an agent token has one unverified identity and a
// placeholder email, so verified-email matching never lands anyone on it.
/** @param {string} subject */
export function placeholderEmail(subject) {
  return `${subject}@agentid.invalid`;
}

/** @param {Env} env @param {string} provider @param {string} subject @param {string} userId */
async function isProvisional(env, provider, subject, userId) {
  const row = await env.DB.prepare(
    `SELECT (SELECT email_verified FROM identities WHERE provider = ? AND subject = ?) AS verified,
            (SELECT COUNT(*) FROM identities WHERE user_id = ?) AS identities,
            (SELECT email FROM users WHERE id = ?) AS email`,
  ).bind(provider, subject, userId, userId).first();
  return row?.verified === 0 && row.identities === 1 && row.email === placeholderEmail(subject);
}

// The engine has already proven the subject is this agent tenant's owner; the
// account exists so the agent can publish before the owner first signs in.
/** @param {Env} env @param {string} subject @returns {Promise<boolean>} */
export async function provisionAgentOwner(env, subject) {
  const email = placeholderEmail(subject);
  await env.DB.prepare(
    "INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
  ).bind(subject, email, subject, now()).run();
  const mine = await env.DB.prepare("SELECT 1 AS mine FROM users WHERE id = ? AND email = ?").bind(subject, email).first();
  if (!mine) return false;
  await env.DB.prepare(
    `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
     VALUES ('agentid', ?, ?, NULL, 0, ?) ON CONFLICT DO NOTHING`,
  ).bind(subject, subject, now()).run();
  if (await ownerOf(env, "agentid", subject) !== subject) {
    await env.DB.prepare(
      "DELETE FROM users WHERE id = ? AND email = ? AND NOT EXISTS (SELECT 1 FROM identities WHERE user_id = ?)",
    ).bind(subject, email, subject).run();
    return false;
  }
  await audit(env, "agentid", subject, subject, "agent_token");
  return true;
}

// First browser sign-in for an agent-provisioned account: fold it into the
// account already holding this verified email, else make it a normal account.
/**
 * @param {Env} env @param {string} provider @param {string} subject @param {string} provisional
 * @param {string} email @param {string} name
 */
async function adoptProvisional(env, provider, subject, provisional, email, name) {
  const holder = await verifiedHolder(env, provider, email);
  if (holder?.claimed) return null;
  if (holder && holder.id !== provisional) {
    await env.DB.batch([
      env.DB.prepare("UPDATE pages SET owner_id = ? WHERE owner_id = ?").bind(holder.id, provisional),
      env.DB.prepare("UPDATE page_audit SET account_id = ? WHERE account_id = ?").bind(holder.id, provisional),
      env.DB.prepare("DELETE FROM identities WHERE user_id = ?").bind(provisional),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(provisional),
      env.DB.prepare(
        `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      ).bind(provider, subject, holder.id, email, now()),
    ]);
    await audit(env, provider, subject, holder.id, "folded_agent_account");
    return holder.id;
  }
  await env.DB.prepare("UPDATE identities SET email = ?, email_verified = 1 WHERE provider = ? AND subject = ?")
    .bind(email, provider, subject).run();
  await followEmail(env, provisional, email);
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ? AND display_name = id").bind(name, provisional).run();
  await audit(env, provider, subject, provisional, "verified_email");
  return provisional;
}

// The caller has already required an issuer-verified email. Order: an
// identity linked to this subject; else the verified account holding that
// email, if no subject of this provider has claimed it; else a new account.
// Returns null when the sign-in must go to an operator instead.
/** @param {Env} env @param {string} provider @param {Row} userinfo */
export async function resolveSignIn(env, provider, userinfo) {
  const subject = String(userinfo.sub);
  const email = asciiLower(String(userinfo.email).trim());
  const name = userinfo.name || email;

  const linked = await ownerOf(env, provider, subject);
  if (linked && await isProvisional(env, provider, subject, linked)) {
    return adoptProvisional(env, provider, subject, linked, email, name);
  }
  if (linked) {
    await followEmail(env, linked, email);
    return linked;
  }

  const holder = await verifiedHolder(env, provider, email);
  if (holder?.claimed) return null;

  let userId = holder?.id;
  if (!userId) {
    // A row with this id and this email is a concurrent callback for the same
    // person; anything else holding the id or the email belongs to someone else.
    const taken = await env.DB.prepare(
      "SELECT 1 AS taken FROM users WHERE (id = ?) <> (lower(email) = ?) AND (id = ? OR lower(email) = ?)",
    ).bind(subject, email, subject, email).first();
    if (taken) return null;
    userId = subject;
    await env.DB.prepare(
      "INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    ).bind(userId, email, name, now()).run();
    // Another subject may have taken the email between the check and the insert.
    const mine = await env.DB.prepare("SELECT 1 AS mine FROM users WHERE id = ? AND lower(email) = ?")
      .bind(userId, email).first();
    if (!mine) return null;
  }
  await env.DB.prepare(
    `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
     VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING`,
  ).bind(provider, subject, userId, email, now()).run();
  const owner = await ownerOf(env, provider, subject);
  if (owner && owner !== userId && await isProvisional(env, provider, subject, owner)) {
    return adoptProvisional(env, provider, subject, owner, email, name);
  }
  if (owner === userId) await audit(env, provider, subject, userId, holder ? "verified_email" : "new_account");
  return owner;
}
