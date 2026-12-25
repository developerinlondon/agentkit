import { consumeDeviceWrite, sha256 } from "./accounts.js";
import { audit, auditRefusal } from "./agent-authority.js";
import { ensureOrgAccount, orgAccount } from "./core-account.js";
import { MAX_HTML_BYTES } from "./core-args.js";
import { done, fitText, jsonBytes, refusal, roomIn } from "./core-reply.js";
import { coreDidPrefix } from "./core-token.js";
import { PAUSED_MESSAGE, publishingPaused } from "./pause.js";
import { legacyKey, readContent, removePage, storePage } from "./page-store.js";
import { claimPage, pageRecord, slugReserved } from "./pages-acl.js";
import { setShareLink, shareState, shareUrl } from "./share-links.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {{ did: string, org: string }} Caller */

const DEFAULT_LIST_LIMIT = 50;
const SHARING_OFF = "the account owner has not allowed agents to share pages; ask the owner to allow it in the dashboard";
const NOT_FOUND = "no page of your organisation has that slug; see list_pages";
const NOT_YOURS = "another agent published that page; you can read it but only change pages you published";
const SLUG_TAKEN = "that slug is taken; choose another, or omit slug for a random one";

/** @param {Env} env @param {string} slug */
const pageUrl = (env, slug) => `${env.PAGES_URL}/${slug}`;

// The only test of what an organisation may see: a row in its account that one
// of its own agents published. The account may hold other pages.
/** @param {Caller} caller @param {Row | null} account @param {Row | null} page */
function visible(caller, account, page) {
  return Boolean(account && page && page.owner_id === account.id
    && page.publisher_did?.startsWith(coreDidPrefix(caller.org)));
}

/** @param {Env} env @param {Caller} caller @param {Row | null} account @param {string} slug @param {string} action */
async function ownPage(env, caller, account, slug, action) {
  const page = await pageRecord(env, slug);
  if (!page || !visible(caller, account, page)) return { refused: refusal("not_found", NOT_FOUND) };
  if (page.publisher_did !== caller.did) {
    return { refused: await refuseAudited(env, caller, account, slug, action, "publisher", "not_yours", NOT_YOURS) };
  }
  return { page };
}

/**
 * @param {Env} env @param {Caller} caller @param {Row | null} account @param {string} slug
 * @param {string} action @param {string} reason @param {string} error @param {string} message
 */
async function refuseAudited(env, caller, account, slug, action, reason, error, message) {
  await auditRefusal(env, { did: caller.did, via: "neutroncore", accountId: account?.id, slug, action, reason });
  return refusal(error, message);
}

/** @param {Env} env @param {Caller} caller @param {Row} account @param {string} slug @param {string} action */
function record(env, caller, account, slug, action) {
  return audit(env, { did: caller.did, via: "neutroncore", accountId: account.id, slug, action, outcome: "ok" });
}

/** @param {Env} env @param {string} key @param {string} table */
async function limited(env, key, table) {
  const rate = await consumeDeviceWrite(env, key, table);
  if (rate.allowed) return null;
  return refusal("rate_limited", `too many writes; try again in ${rate.retryAfter} seconds`);
}

function generatedSlug() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Why this caller cannot publish at the slug, decided before any account is
// created. A page outside the organisation's view is only ever "taken".
/** @param {Env} env @param {Caller} caller @param {Row | null} account @param {string} slug @param {Row | null} existing */
async function publishRefusal(env, caller, account, slug, existing) {
  if (!existing) {
    const taken = await env.PAGES.head(legacyKey(slug)) || await slugReserved(env, slug, account?.id ?? null);
    return taken ? refusal("slug_taken", SLUG_TAKEN) : null;
  }
  if (existing.publisher_did === caller.did && visible(caller, account, existing)) return null;
  const mate = visible(caller, account, existing);
  return refuseAudited(
    env, caller, account, slug, "publish", "publisher",
    mate ? "not_yours" : "slug_taken", mate ? NOT_YOURS : SLUG_TAKEN,
  );
}

/** @param {Env} env @param {Caller} caller @param {Row} account @param {string} slug */
async function turnShareOn(env, caller, account, slug) {
  if (account.agents_may_share !== 1) return { share_error: `sharing_off: ${SHARING_OFF}` };
  try {
    const result = await setShareLink(env, slug, "enable", { ownerId: account.id, publisher: caller.did });
    if (result.error) return { share_error: `share_failed: ${result.error}` };
    return {};
  } catch (error) {
    console.error(`core publish: share failed: ${error instanceof Error ? error.message : error}`);
    return { share_error: "share_failed: the page is published; try share_page" };
  }
}

// Before new content goes in, so it is never readable through the old link.
/** @param {Env} env @param {Caller} caller @param {Row} account @param {Row} page */
async function turnShareOff(env, caller, account, page) {
  const holder = { ownerId: account.id, publisher: caller.did };
  const result = await setShareLink(env, page.slug, "off", holder);
  if (result.error) return refusal("share_failed", "could not turn sharing off, so nothing was published; try again");
  if (shareState(env, page) !== "off") await record(env, caller, account, page.slug, "unshare");
  return null;
}

/** @param {Env} env @param {string} slug */
async function shareFields(env, slug) {
  const page = await pageRecord(env, slug);
  return { shared: shareState(env, page) !== "off", share_url: await shareUrl(env, page) };
}

/** @param {Env} env @param {Caller} caller @param {Row} args */
export async function publishPage(env, caller, args) {
  if (await publishingPaused(env)) return refusal("paused", PAUSED_MESSAGE);
  const body = new TextEncoder().encode(args.html);
  if (body.byteLength > MAX_HTML_BYTES) {
    return refusal("too_large", "html must be at most 1 MB; shrink inlined images or split the page");
  }
  const perDid = await limited(env, caller.did, "agent_write_limits");
  if (perDid) return perDid;
  const slug = args.slug ?? generatedSlug();
  const existing = await pageRecord(env, slug);
  const known = await orgAccount(env, caller.org);
  const refused = await publishRefusal(env, caller, known, slug, existing);
  if (refused) return refused;
  const account = known ?? await ensureOrgAccount(env, caller.org);
  const perAccount = await limited(env, account.id, "account_agent_write_limits");
  if (perAccount) return perAccount;
  if (existing && args.share === false) {
    const held = await turnShareOff(env, caller, account, existing);
    if (held) return held;
  }
  const title = args.title?.trim() || existing?.title;
  const stored = await storePage(env, slug, body, {
    existing,
    holder: { ownerId: account.id, publisher: caller.did },
    claim: (claimed) =>
      claimPage(env, slug, account.id, title, { did: caller.did, quota: account.agent_page_quota }, claimed),
  });
  if (stored !== "stored") return claimRefusal(env, caller, account, slug, stored);
  await record(env, caller, account, slug, "publish");
  const shareResult = args.share ? await turnShareOn(env, caller, account, slug) : {};
  if (args.share && !shareResult.share_error) await record(env, caller, account, slug, "share");
  return done({
    slug, url: pageUrl(env, slug), ...await shareFields(env, slug), updated: Boolean(existing), ...shareResult,
  }, shareResult.share_error ? `published, but not shared: ${shareResult.share_error}` : "published");
}

/** @param {Env} env @param {Caller} caller @param {Row} account @param {string} slug @param {string} claim */
function claimRefusal(env, caller, account, slug, claim) {
  if (claim === "changed") return refusal("conflict", "the page changed while publishing; read it and try again");
  const [error, message] = claim === "agent-quota"
    ? ["quota", "agent page quota reached; delete a page, or ask the owner to raise it in the dashboard"]
    : claim === "quota"
    ? ["quota", "page quota reached; delete a page first"]
    : ["slug_taken", SLUG_TAKEN];
  return refuseAudited(env, caller, account, slug, "publish", claim, error, message);
}

/** @param {Env} env @param {Caller} caller @param {Row} row */
async function listEntry(env, caller, row) {
  return {
    slug: row.slug,
    title: row.title,
    url: pageUrl(env, row.slug),
    shared: shareState(env, row) !== "off",
    share_url: await shareUrl(env, row),
    publisher_did: row.publisher_did,
    mine: row.publisher_did === caller.did,
    updated_at: row.updated_at,
  };
}

/** @param {Row[]} pages @param {number | null} next */
function listReply(pages, next) {
  return done(
    { pages, has_more: next !== null, next_offset: next },
    next === null ? "ok" : `more pages: call list_pages with offset ${next}`,
  );
}

/** @param {Env} env @param {Caller} caller @param {Row} args */
export async function listPages(env, caller, args) {
  const account = await orgAccount(env, caller.org);
  if (!account) return listReply([], null);
  const limit = args.limit ?? DEFAULT_LIST_LIMIT;
  const offset = args.offset ?? 0;
  const prefix = coreDidPrefix(caller.org);
  // substr rather than LIKE: organisation ids contain "_", a LIKE wildcard.
  const rows = (await env.DB.prepare(
    `SELECT slug, title, publisher_did, share_enabled, share_token_hash, share_generation, updated_at
       FROM pages WHERE owner_id = ? AND substr(publisher_did, 1, ?) = ?
      ORDER BY updated_at DESC, slug LIMIT ? OFFSET ?`,
  ).bind(account.id, prefix.length, prefix, limit + 1, offset).all()).results;
  /** @type {Row[]} */
  const pages = [];
  let room = roomIn(listReply([], Number.MAX_SAFE_INTEGER));
  for (const row of rows.slice(0, limit)) {
    const entry = await listEntry(env, caller, row);
    room -= jsonBytes(entry) + 1;
    if (room < 0) break;
    pages.push(entry);
  }
  return listReply(pages, rows.length > pages.length ? offset + pages.length : null);
}

// Offsets count Unicode characters, so no chunk can start or end inside one.
/** @param {string} text @param {number} offset */
function fromCharacter(text, offset) {
  let index = 0;
  let total = 0;
  let start = text.length;
  for (const character of text) {
    if (total === offset) start = index;
    index += character.length;
    total += 1;
  }
  return { rest: text.slice(start), total };
}

/** @param {Row} fields */
function chunkReply(fields) {
  const next = fields.next_offset;
  return done(
    { ...fields, truncated: next !== null },
    next === null ? "ok" : `more: call read_page with offset ${next}`,
  );
}

/** @param {Env} env @param {Caller} caller @param {Row} args */
export async function readPage(env, caller, args) {
  const account = await orgAccount(env, caller.org);
  const page = await pageRecord(env, args.slug);
  if (!page || !visible(caller, account, page)) return refusal("not_found", NOT_FOUND);
  const object = await readContent(env, args.slug, page);
  if (!object) return refusal("not_found", "that page has no content; publish it again");
  const full = await new Response(object.body).text();
  const offset = args.offset ?? 0;
  const { rest, total } = fromCharacter(full, offset);
  if (offset > total) return refusal("bad_arguments", `offset is past the end; total is ${total}`);
  const head = {
    slug: args.slug, title: page.title, url: pageUrl(env, args.slug), version: await sha256(full), offset, total,
  };
  const html = fitText(rest, roomIn(chunkReply({ ...head, html: "", next_offset: total })));
  const next = html.length < rest.length ? offset + [...html].length : null;
  return chunkReply({ ...head, html, next_offset: next });
}

/** @param {Env} env @param {Caller} caller @param {Row} args */
export async function sharePage(env, caller, args) {
  const perDid = await limited(env, caller.did, "agent_write_limits");
  if (perDid) return perDid;
  const account = await orgAccount(env, caller.org);
  const owned = await ownPage(env, caller, account, args.slug, "share");
  if (!account || owned.refused) return owned.refused;
  if (args.enabled && account.agents_may_share !== 1) {
    return refuseAudited(env, caller, account, args.slug, "share", "share-off", "sharing_off", SHARING_OFF);
  }
  const perAccount = await limited(env, account.id, "account_agent_write_limits");
  if (perAccount) return perAccount;
  const holder = { ownerId: account.id, publisher: caller.did };
  const result = await setShareLink(env, args.slug, args.enabled ? "enable" : "off", holder);
  if (result.error) return refusal("share_failed", `could not change sharing: ${result.error}`);
  await record(env, caller, account, args.slug, args.enabled ? "share" : "unshare");
  return done({ slug: args.slug, ...await shareFields(env, args.slug) });
}

/** @param {Env} env @param {Caller} caller @param {Row} args */
export async function deletePage(env, caller, args) {
  if (await publishingPaused(env)) return refusal("paused", PAUSED_MESSAGE);
  const perDid = await limited(env, caller.did, "agent_write_limits");
  if (perDid) return perDid;
  const account = await orgAccount(env, caller.org);
  const owned = await ownPage(env, caller, account, args.slug, "delete");
  if (!account || owned.refused) return owned.refused;
  const perAccount = await limited(env, account.id, "account_agent_write_limits");
  if (perAccount) return perAccount;
  const holder = { ownerId: account.id, publisher: caller.did };
  const removed = await removePage(env, args.slug, holder, { dropEmptyRow: true });
  if (removed === "stuck") return refusal("delete_failed", "the content is still present; try again");
  await record(env, caller, account, args.slug, "delete");
  return done({ deleted: args.slug });
}
