import { randomToken } from "./accounts.js";

const now = () => Math.floor(Date.now() / 1000);

// Never deliverable (RFC 2606), so an invite can never match it: an address
// the issuer has not verified must not unlock pages invited by email.
function placeholderEmail(subject) {
  return `${subject.replace(/[^A-Za-z0-9_-]/g, "_")}@unverified.invalid`;
}

async function emailFree(env, email, exceptUserId) {
  return !(await env.DB.prepare("SELECT 1 AS taken FROM users WHERE email = ? AND id <> ?")
    .bind(email, exceptUserId).first());
}

async function linkIdentity(env, provider, subject, userId, email, verified) {
  await env.DB.prepare(
    `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(provider, subject, userId, email, verified ? 1 : 0, now()).run();
}

// Order: an identity already linked to this subject; else an account with the
// same issuer-verified email that no subject of this provider has claimed;
// else a new account. Unverified email never links an existing account.
export async function resolveSignIn(env, provider, userinfo) {
  const subject = String(userinfo.sub);
  const verified = userinfo.email_verified === true && Boolean(userinfo.email);
  const email = verified ? String(userinfo.email).toLowerCase() : null;
  const name = userinfo.name || userinfo.email || "AgentKit user";

  const linked = await env.DB.prepare(
    "SELECT user_id FROM identities WHERE provider = ? AND subject = ?",
  ).bind(provider, subject).first();
  if (linked) {
    await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(name, linked.user_id).run();
    if (email && await emailFree(env, email, linked.user_id)) {
      await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, linked.user_id).run();
    }
    return linked.user_id;
  }

  if (email) {
    const match = await env.DB.prepare(
      `SELECT id FROM users WHERE email = ?
         AND NOT EXISTS (SELECT 1 FROM identities WHERE identities.user_id = users.id AND provider = ?)`,
    ).bind(email, provider).first();
    if (match) {
      await linkIdentity(env, provider, subject, match.id, email, true);
      return match.id;
    }
  }

  const idTaken = await env.DB.prepare("SELECT 1 AS taken FROM users WHERE id = ?").bind(subject).first();
  const userId = idTaken ? `u_${randomToken(16)}` : subject;
  const stored = email && await emailFree(env, email, userId) ? email : placeholderEmail(subject);
  await env.DB.prepare("INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)")
    .bind(userId, stored, name, now()).run();
  await linkIdentity(env, provider, subject, userId, email, Boolean(email));
  return userId;
}

// Folds the account a legacy sign-in proves into the signed-in account: its
// pages, devices and identities move, its email invites are re-addressed, and
// the emptied row is deleted (sessions and page passes cascade with it).
export async function mergeLegacyAccount(env, legacyProvider, legacySubject, targetUserId) {
  const source = await env.DB.prepare(
    "SELECT user_id FROM identities WHERE provider = ? AND subject = ?",
  ).bind(legacyProvider, legacySubject).first();
  if (!source) return { status: "unknown" };
  if (source.user_id === targetUserId) return { status: "already" };
  const claimed = await env.DB.prepare(
    "SELECT 1 AS claimed FROM identities WHERE user_id = ? AND provider <> ?",
  ).bind(source.user_id, legacyProvider).first();
  if (claimed) return { status: "claimed" };

  const from = source.user_id;
  const target = await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(targetUserId).first();
  const statements = [];
  if (target && !target.email.endsWith("@unverified.invalid")) {
    statements.push(env.DB.prepare(
      `INSERT OR IGNORE INTO page_invites (page_slug, email, created_at)
       SELECT page_slug, ?, created_at FROM page_invites
        WHERE email = (SELECT email FROM users WHERE id = ?)`,
    ).bind(target.email, from));
  }
  statements.push(
    env.DB.prepare("UPDATE pages SET owner_id = ? WHERE owner_id = ?").bind(targetUserId, from),
    env.DB.prepare("UPDATE device_tokens SET user_id = ? WHERE user_id = ?").bind(targetUserId, from),
    env.DB.prepare("UPDATE identities SET user_id = ? WHERE user_id = ?").bind(targetUserId, from),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(from),
  );
  await env.DB.batch(statements);
  return { status: "merged" };
}
