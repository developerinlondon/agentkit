import { asciiLower } from "./pages-acl.js";

const now = () => Math.floor(Date.now() / 1000);

// The caller has already required an issuer-verified email. Order: an
// identity linked to this subject; else the account holding that email,
// provided no subject of this provider has claimed it; else a new account.
// Returns null when the email belongs to an account another subject claimed.
export async function resolveSignIn(env, provider, userinfo) {
  const subject = String(userinfo.sub);
  const email = asciiLower(String(userinfo.email).trim());
  const name = userinfo.name || email;

  const linked = await env.DB.prepare(
    "SELECT user_id FROM identities WHERE provider = ? AND subject = ?",
  ).bind(provider, subject).first();
  if (linked) return linked.user_id;

  const holder = await env.DB.prepare(
    `SELECT id,
            EXISTS (SELECT 1 FROM identities WHERE identities.user_id = users.id AND provider = ?) AS claimed
       FROM users WHERE lower(email) = ?`,
  ).bind(provider, email).first();
  if (holder?.claimed) return null;

  const userId = holder ? holder.id : subject;
  const statements = [];
  if (!holder) {
    if (await env.DB.prepare("SELECT 1 AS taken FROM users WHERE id = ?").bind(subject).first()) return null;
    statements.push(
      env.DB.prepare("INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)")
        .bind(userId, email, name, now()),
    );
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
    ).bind(provider, subject, userId, email, now()),
  );
  await env.DB.batch(statements);
  return userId;
}
