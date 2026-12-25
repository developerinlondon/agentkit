import { deletePageRecord, heldRow, pageRecord } from "./pages-acl.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {import("./pages-acl.js").Holder} Holder */
/** @typedef {import("./pages-acl.js").Claimed} Claimed */

// Only another publish landing between two statements repeats a swap, so this
// is far more than a real page meets.
const ATTEMPTS = 8;
const HTML = { httpMetadata: { contentType: "text/html; charset=utf-8" } };

/** Where pages without a row, and rows from before content keys, keep theirs. @param {string} slug */
export const legacyKey = (slug) => `pages/${slug}/index.html`;

/** @param {Row | null} row @param {string} slug @returns {string} */
const keyOf = (row, slug) => row?.content_key ?? legacyKey(slug);

/** @param {Env} env @param {string} key @param {BodyInit} body */
export async function putHtml(env, key, body) {
  await env.PAGES.put(key, body, HTML);
}

/** @param {Env} env @param {string} slug @param {Row | null} page */
export async function readContent(env, slug, page) {
  const object = await env.PAGES.get(keyOf(page, slug));
  if (object || !page) return object;
  // An update may have replaced the object since the row was read. A page
  // recreated at the slug is never served on the old one's grant.
  const fresh = await pageRecord(env, slug);
  if (!fresh || fresh.page_id !== page.page_id) return null;
  return env.PAGES.get(keyOf(fresh, slug));
}

/**
 * Takes the ownership row, stores the content under a new key, then points the
 * row at it if `holder` still holds the page that was claimed.
 * @template T
 * @param {Env} env @param {string} slug @param {BodyInit} body
 * @param {{ existing: Row | null, holder: Holder, claim: (claimed: Claimed) => Promise<T> }} ownership
 * @returns {Promise<T | "stored" | "orphan" | "changed">}
 */
export async function storePage(env, slug, body, { existing, holder, claim }) {
  // Content without a row has no known owner; claiming it would let any
  // account replace someone else's page.
  if (!existing && await env.PAGES.head(legacyKey(slug))) return "orphan";
  /** @type {Claimed} */
  const claimed = { pageId: null };
  const outcome = await claim(claimed);
  if (outcome !== "claimed") return outcome;
  const key = `pages/${slug}/v/${crypto.randomUUID()}.html`;
  await putHtml(env, key, body);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const row = await heldRow(env, slug, holder);
    if (!row) break;
    // The id refuses a page deleted and created again since the claim.
    const swapped = await env.DB.prepare("UPDATE pages SET content_key = ? WHERE slug = ? AND content_key IS ? AND page_id IS ?")
      .bind(key, slug, row.content_key, claimed.pageId).run();
    if (swapped.meta.changes === 1) {
      await discard(env, keyOf(row, slug));
      return "stored";
    }
  }
  await discard(env, key);
  return "changed";
}

// Nothing points at the object any more, so failing to remove it costs storage
// only and must not fail a finished publish.
/** @param {Env} env @param {string} key */
async function discard(env, key) {
  try {
    await env.PAGES.delete(key);
  } catch (error) {
    console.error(`could not discard ${key}: ${error instanceof Error ? error.message : error}`);
  }
}

/** @param {Env} env @param {string} key */
export async function removeObject(env, key) {
  if (!(await env.PAGES.head(key))) return "missing";
  await env.PAGES.delete(key);
  return await env.PAGES.head(key) ? "stuck" : "removed";
}

/**
 * Content goes first and must be gone before the row: content without a row is
 * still content nobody can manage. `dropEmptyRow` removes a row that has no
 * content, left by a failed store; the page API keeps it and answers "missing".
 * @param {Env} env @param {string} slug @param {Holder} holder @param {{ dropEmptyRow?: boolean }} [options]
 */
export async function removePage(env, slug, holder, { dropEmptyRow = false } = {}) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const row = await heldRow(env, slug, holder);
    if (!row) return "missing";
    const content = await removeObject(env, keyOf(row, slug));
    if (content === "stuck" || (content === "missing" && !dropEmptyRow)) return content;
    // A rollback that stopped early leaves a copy at the old key, which would
    // hold the name after the page is gone.
    if (keyOf(row, slug) !== legacyKey(slug) && await removeObject(env, legacyKey(slug)) === "stuck") return "stuck";
    // Removes only the row whose content this was. A publish that landed
    // meanwhile moved the key, and the row stays for another pass.
    if (await deletePageRecord(env, slug, holder, row.content_key)) return "removed";
  }
  return "stuck";
}
