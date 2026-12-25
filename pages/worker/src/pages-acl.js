import { randomToken, sessionUser, sha256 } from "./accounts.js";
import { bareShared, shareTokenValid } from "./share-links.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

const PAGE_ACCESS_TTL_SECONDS = 10 * 60;
/** @param {Env} env @param {string} slug */
export async function pageRecord(env, slug) {
  if (!env.DB) return null;
  return env.DB.prepare(
    "SELECT slug, owner_id, publisher_did, title, visibility, share_token_hash, share_generation, share_enabled, content_key, page_id FROM pages WHERE slug = ?",
  ).bind(slug).first();
}

/** @typedef {{ pageId: string | null }} Claimed */

/**
 * Who a write was authorised for. `publisher` is the agent's DID; absent for
 * the owner, who may act on any page of theirs.
 * @typedef {{ ownerId: string, publisher?: string | null }} Holder
 */

// Repeated inside each write, so a page that changed hands after the ownership
// check is left alone. Binds: owner, publisher, publisher.
export const HELD = "owner_id = ? AND (? IS NULL OR publisher_did = ?)";

/** @param {Holder} holder */
export function heldBy(holder) {
  return [holder.ownerId, holder.publisher ?? null, holder.publisher ?? null];
}

/** @param {Env} env @param {string} slug @param {string | null} userId */
export async function slugReserved(env, slug, userId) {
  const released = await env.DB.prepare("SELECT owner_id FROM released_slugs WHERE slug = ?").bind(slug).first();
  return Boolean(released) && released?.owner_id !== userId;
}

// `agent` is { did, quota } when an AgentID agent publishes: the row records
// the DID, and agents together stay under the owner's agent page quota.
/**
 * @param {Env} env @param {string} slug @param {string} userId @param {string | null | undefined} title
 * @param {{ did: string, quota: number } | null} [agent]
 * @param {Claimed} [claimed] receives the id of the page that was claimed
 */
export async function claimPage(env, slug, userId, title, agent = null, claimed = { pageId: null }) {
  const existing = await pageRecord(env, slug);
  if (existing && existing.owner_id !== userId) return "forbidden";
  const now = Math.floor(Date.now() / 1000);
  if (!existing) {
    // A share token names only the slug and this counter, so a new page starts
    // it at random: a link to an earlier page at the slug never matches.
    const configured = Number(env.MAX_PAGES_PER_USER || 100);
    const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : 100;
    const pageId = crypto.randomUUID();
    const result = await env.DB.prepare(
      `INSERT INTO pages
         (slug, owner_id, publisher_did, title, visibility, created_at, updated_at, share_generation, page_id)
       SELECT ?, ?, ?, ?, 'private', ?, ?, abs(random() % 1000000000000), ?
        WHERE (SELECT COUNT(*) FROM pages WHERE owner_id = ?) < ?
          AND (? IS NULL OR (SELECT COUNT(*) FROM pages WHERE owner_id = ? AND publisher_did IS NOT NULL) < ?)
          AND NOT EXISTS (SELECT 1 FROM released_slugs WHERE slug = ? AND owner_id <> ?)
       ON CONFLICT(slug) DO NOTHING`,
    ).bind(
      slug, userId, agent?.did ?? null, title || null, now, now, pageId, userId, limit,
      agent?.did ?? null, userId, agent?.quota ?? 0, slug, userId,
    ).run();
    if (result.meta.changes === 1) {
      claimed.pageId = pageId;
      return "claimed";
    }
    if (await slugReserved(env, slug, userId)) return "forbidden";
    // Lost a race for a new slug: the update below decides whether it is ours.
    if (!(await pageRecord(env, slug))) {
      if (!agent) return "quota";
      const owned = await env.DB.prepare("SELECT COUNT(*) AS n FROM pages WHERE owner_id = ?").bind(userId).first();
      return owned && owned.n < limit ? "agent-quota" : "quota";
    }
  }
  // Ownership is re-checked in the write itself, so a row that changed hands
  // after the read above is never updated.
  const updated = await env.DB.prepare(
    `UPDATE pages SET title = ?, updated_at = ?
      WHERE slug = ? AND owner_id = ? AND (? IS NULL OR publisher_did = ?)
      RETURNING page_id`,
  ).bind(title || null, now, slug, userId, agent?.did ?? null, agent?.did ?? null).first();
  if (!updated) return "forbidden";
  claimed.pageId = updated.page_id;
  return "claimed";
}
// Reservations cost no page quota, so they have a cap of their own. Past it a
// deleted slug is free again.
const MAX_RESERVED_SLUGS = 1000;

/** @param {Env} env @param {string} slug @param {Holder} holder @returns {Promise<Row | null>} */
export async function heldRow(env, slug, holder) {
  return env.DB.prepare(`SELECT content_key, page_id FROM pages WHERE slug = ? AND ${HELD}`)
    .bind(slug, ...heldBy(holder)).first();
}

// The reservation and the delete are one transaction, under one condition. Both
// leave a page alone whose content has moved on from `contentKey`.
/** @param {Env} env @param {string} slug @param {Holder} holder @param {string | null} contentKey */
export async function deletePageRecord(env, slug, holder, contentKey) {
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO released_slugs (slug, owner_id)
       SELECT slug, owner_id FROM pages WHERE slug = ? AND ${HELD} AND content_key IS ?
         AND (SELECT COUNT(*) FROM released_slugs held WHERE held.owner_id = pages.owner_id) < ?
       ON CONFLICT(slug) DO UPDATE SET owner_id = excluded.owner_id`,
    ).bind(slug, ...heldBy(holder), contentKey, MAX_RESERVED_SLUGS),
    env.DB.prepare(`DELETE FROM pages WHERE slug = ? AND ${HELD} AND content_key IS ?`)
      .bind(slug, ...heldBy(holder), contentKey),
  ]);
  return results[1].meta.changes === 1;
}
// `owner` is true only for a capability minted to the owner's own account —
// share-link bearers and legacy public reads stay indistinguishable from any
// other visitor, so nothing owner-only can leak onto their copy of the page.
// A missing row denies, so a deleted row, a bug or a partial migration can
// never expose content.

/** @param {Request} request @param {Env} env @param {Row | null} page */
export async function pageReadGrant(request, env, page) {
  if (!env.DB) return { allowed: true, owner: false };
  if (!page) return { allowed: false, owner: false };
  if (page.visibility === "public") return { allowed: true, owner: false };
  const params = new URL(request.url).searchParams;
  // An access grant carries more privilege than a share token (it can mark the
  // visitor as owner), so when both ride the URL the access grant decides.
  const access = params.get("access");
  if (access) {
    const grant = await ownerByAccess(env, page.slug, access);
    if (grant) return { allowed: true, owner: grant.user_id === page.owner_id };
  }
  const share = params.get("share");
  if (share && await shareTokenValid(env, page, share)) {
    return { allowed: true, owner: false, viaShare: true };
  }
  // viaShare so an owner's own browser still upgrades this visit to the shell.
  if (bareShared(page)) return { allowed: true, owner: false, viaShare: true };
  return { allowed: false, owner: false };
}
/** @param {Env} env @param {string} slug @param {string} token */
export async function ownerByAccess(env, slug, token) {
  return env.DB.prepare(
    `SELECT user_id FROM page_access_tokens
      WHERE token_hash = ? AND page_slug = ? AND expires_at > ?`,
  ).bind(await sha256(token), slug, Math.floor(Date.now() / 1000)).first();
}

// SQLite lower() folds ASCII only; JS toLowerCase() also folds characters such
// as the Kelvin sign onto "k". Both sides of every invite match use ASCII.
/** @param {string} value */
export function asciiLower(value) {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

// The one invite predicate: grant and revoke both select users through it.
const INVITED_USER = "lower(users.email) = page_invites.email AND page_invites.page_slug = ?";

/** @param {Env} env @param {Row | null} user @param {Row | null} page */
async function userCanReadPage(env, user, page) {
  if (!user || !page) return false;
  if (user.id === page.owner_id) return true;
  const invite = await env.DB.prepare(
    `SELECT 1 AS allowed FROM users JOIN page_invites ON ${INVITED_USER} WHERE users.id = ?`,
  ).bind(page.slug, user.id).first();
  return Boolean(invite);
}
/** @param {Env} env @param {string} table @param {string} slug @param {string} userId @param {number} now */
async function mintCapability(env, table, slug, userId, now) {
  await env.DB.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).bind(now).run();
  const token = randomToken();
  await env.DB.prepare(
    `INSERT INTO ${table} (token_hash, page_slug, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(page_slug, user_id) DO UPDATE SET
       token_hash = excluded.token_hash,
       expires_at = excluded.expires_at,
       created_at = excluded.created_at`,
  ).bind(await sha256(token), slug, userId, now + PAGE_ACCESS_TTL_SECONDS, now).run();
  return token;
}

// Owners get a second, separately-stored capability for the share menu. Only
// the trusted shell document ever holds it; the read token alone can never
// change state.
/** @param {Env} env @param {string} slug @param {Row} user */
export async function issuePageAccess(env, slug, user) {
  const page = await pageRecord(env, slug);
  if (!(await userCanReadPage(env, user, page))) return null;
  const now = Math.floor(Date.now() / 1000);
  const access = await mintCapability(env, "page_access_tokens", slug, user.id, now);
  const manage = page && page.owner_id === user.id
    ? await mintCapability(env, "page_manage_tokens", slug, user.id, now)
    : null;
  return { access, manage };
}

/** @param {Env} env @param {string} slug @param {string} token */
export async function ownerByManage(env, slug, token) {
  const grant = await env.DB.prepare(
    `SELECT user_id FROM page_manage_tokens
      WHERE token_hash = ? AND page_slug = ? AND expires_at > ?`,
  ).bind(await sha256(token), slug, Math.floor(Date.now() / 1000)).first();
  return grant ?? null;
}
/** @param {Request} request @param {Env} env @param {string} slug */
export async function ownerPage(request, env, slug) {
  const [user, page] = await Promise.all([sessionUser(request, env), pageRecord(env, slug)]);
  if (!user || !page || page.owner_id !== user.id) return null;
  return { user, page };
}
/** @param {Env} env @param {string} slug @param {string} email */
export async function inviteEmail(env, slug, email) {
  const normalized = asciiLower(email.trim());
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return false;
  await env.DB.prepare(
    "INSERT INTO page_invites (page_slug, email, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
  ).bind(slug, normalized, Math.floor(Date.now() / 1000)).run();
  return true;
}
/** @param {Env} env @param {string} slug @param {unknown} email */
export async function removeInvite(env, slug, email) {
  const normalized = asciiLower(String(email || "").trim());
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM page_access_tokens
        WHERE page_slug = ?
          AND user_id IN (SELECT users.id FROM users JOIN page_invites ON ${INVITED_USER}
                           WHERE page_invites.email = ?)`,
    ).bind(slug, slug, normalized),
    env.DB.prepare("DELETE FROM page_invites WHERE page_slug = ? AND email = ?").bind(slug, normalized),
  ]);
}
/** @param {Env} env @param {string} userId */
export async function pagesForUser(env, userId) {
  return (await env.DB.prepare(
    `SELECT slug, publisher_did, title, visibility, share_token_hash, share_generation, share_enabled,
            created_at, updated_at
       FROM pages WHERE owner_id = ? ORDER BY updated_at DESC`,
  ).bind(userId).all()).results;
}
/** @param {Env} env @param {string} userId */
export async function invitesForUserPages(env, userId) {
  return (await env.DB.prepare(
    `SELECT page_invites.page_slug, page_invites.email
       FROM page_invites
       JOIN pages ON pages.slug = page_invites.page_slug
      WHERE pages.owner_id = ? ORDER BY page_invites.email`,
  ).bind(userId).all()).results;
}
