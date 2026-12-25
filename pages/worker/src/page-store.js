import { deletePageRecord } from "./pages-acl.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

/**
 * Takes the ownership row, then stores the content. `ownership` is null for
 * keys that carry no row (the site keyspace).
 * @template T
 * @param {Env} env @param {string} key @param {BodyInit} body
 * @param {{ existing: Row | null, claim: () => Promise<T> } | null} ownership
 * @returns {Promise<T | "stored" | "orphan">}
 */
export async function storePage(env, key, body, ownership) {
  if (ownership) {
    // Content without a row has no known owner; claiming it would let any
    // account replace someone else's page.
    if (!ownership.existing && await env.PAGES.head(key)) return "orphan";
    const claim = await ownership.claim();
    if (claim !== "claimed") return claim;
  }
  await env.PAGES.put(key, body, {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
  });
  return "stored";
}

/**
 * `dropEmptyRow` removes a row that has no content, left by a failed store. The
 * page API keeps such a row and answers "missing".
 * @param {Env} env @param {string} key @param {string} slug
 * @param {import("./pages-acl.js").Holder | null} holder @param {{ dropEmptyRow?: boolean }} [options]
 */
export async function removePage(env, key, slug, holder, { dropEmptyRow = false } = {}) {
  if (!(await env.PAGES.head(key))) {
    if (!holder || !dropEmptyRow) return "missing";
    await deletePageRecord(env, slug, holder);
    return "removed";
  }
  // Content goes first and must be gone before the row: a page without a row
  // is denied, but content without a row is still content nobody can manage.
  await env.PAGES.delete(key);
  if (await env.PAGES.head(key)) return "stuck";
  if (holder) await deletePageRecord(env, slug, holder);
  return "removed";
}
