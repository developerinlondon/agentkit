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
  if (linked) {
    await followEmail(env, linked, email);
    return linked;
  }

  const holder = NON_ASCII.test(email) ? null : await env.DB.prepare(
    `SELECT users.id,
            EXISTS (SELECT 1 FROM identities mine WHERE mine.user_id = users.id AND mine.provider = ?) AS claimed
       FROM users
      WHERE lower(users.email) = ?
        AND EXISTS (SELECT 1 FROM identities seen WHERE seen.user_id = users.id AND seen.email_verified = 1)`,
  ).bind(provider, email).first();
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
  if (owner === userId) await audit(env, provider, subject, userId, holder ? "verified_email" : "new_account");
  return owner;
}
