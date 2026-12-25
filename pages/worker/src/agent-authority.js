import { consumeDeviceWrite } from "./accounts.js";
import { claimPage } from "./pages-acl.js";
import { SUB_FORMAT, verifyAgentToken } from "./agent-token.js";
import { coreDidPrefix } from "./core-token.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {import("./env").AgentPrincipal} AgentPrincipal */
/** @typedef {import("./env").AuditRow} AuditRow */

const REFUSAL_ROWS_PER_DID_PER_DAY = 1000;
const AUDIT_RETENTION_SECONDS = 90 * 24 * 3600;

const NO_OWNER = "this agent has no accountable owner; re-enrol it while signed in as the tenant owner";
const OTHER_TENANT = "only agents enrolled in your own tenant (the tenant founded with your account) can publish to your AgentKit Pages account";
const NOT_OWNER = "only agents acting for the tenant owner can publish to AgentKit Pages";
const OWNER_ABSENT = "the owner of this agent has not signed in to AgentKit Pages yet";

function now() {
  return Math.floor(Date.now() / 1000);
}

/** @param {Env} env @param {AuditRow} row */
export async function audit(env, row) {
  const insert = env.DB.prepare(
    `INSERT INTO page_audit (at, account_id, slug, actor, via, action, outcome)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    now(), row.accountId ?? null, row.slug ?? null, row.did, row.via ?? "agentid", row.action, row.outcome,
  );
  // The action is already done when this runs, so a failure is logged and the
  // caller is still told what happened.
  try {
    await insert.run();
  } catch (error) {
    console.error(`audit failed: ${row.action} ${row.slug}: ${error instanceof Error ? error.message : error}`);
  }
}

// Refusals are bounded twice: the per-DID write limit is charged before any
// check runs, and a DID writes at most this many refusal rows a day.
/** @param {Env} env @param {AuditRow} row */
export async function auditRefusal(env, row) {
  const since = now() - 24 * 3600;
  await env.DB.prepare(
    `INSERT INTO page_audit (at, account_id, slug, actor, via, action, outcome)
     SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM page_audit
              WHERE actor = ? AND at > ? AND outcome LIKE 'refused:%') < ?`,
  ).bind(
    now(), row.accountId ?? null, row.slug ?? null, row.did, row.via ?? "agentid", row.action,
    `refused:${row.reason}`, row.did, since, REFUSAL_ROWS_PER_DID_PER_DAY,
  ).run();
}

/** @param {Env} env */
export async function pruneAudit(env) {
  await env.DB.prepare("DELETE FROM page_audit WHERE at < ?").bind(now() - AUDIT_RETENTION_SECONDS).run();
}

/** @param {string} message @param {number} retryAfter */
function rateLimited(message, retryAfter) {
  return new Response(`${message}\n`, { status: 429, headers: { "retry-after": String(retryAfter) } });
}

/** @param {Env} env @param {AuditRow} row */
export async function refuseAgent(env, row, message = "forbidden") {
  await auditRefusal(env, row);
  return new Response(`${message}\n`, { status: 403 });
}

/** @param {Row} claims @param {string} tenant @returns {[string, string] | null} */
function ownershipProblem(claims, tenant) {
  if (typeof claims.act_for !== "string" || typeof claims.tenant_owner !== "string") return ["no-owner", NO_OWNER];
  if (tenant !== claims.act_for) return ["other-tenant", OTHER_TENANT];
  if (claims.act_for !== claims.tenant_owner) return ["not-owner", NOT_OWNER];
  return null;
}

// Verify, charge the DID's limit, then decide whose account the agent acts in.
// Returns a Response to send, or { did, user }.
/**
 * @param {Env} env @param {string} token @param {string} action @param {string} slug
 * @returns {Promise<Response | AgentPrincipal>}
 */
export async function agentPrincipal(env, token, action, slug) {
  const verified = await verifyAgentToken(env, token);
  if (!verified.ok) {
    if (verified.status === 503) return new Response("agent tokens unavailable\n", { status: 503 });
    if (verified.reason === SUB_FORMAT && verified.subject) {
      const limit = await consumeDeviceWrite(env, verified.subject, "agent_write_limits");
      if (!limit.allowed) return rateLimited("agent write rate exceeded", limit.retryAfter);
      await auditRefusal(env, { did: verified.subject, slug, action, reason: SUB_FORMAT });
      return new Response(`${SUB_FORMAT}\n`, { status: 401 });
    }
    console.warn(`agent token refused: ${verified.reason}`);
    return new Response("unauthorized\n", { status: 401 });
  }
  const did = verified.claims.sub;
  const perDid = await consumeDeviceWrite(env, did, "agent_write_limits");
  if (!perDid.allowed) return rateLimited("agent write rate exceeded", perDid.retryAfter);
  const problem = ownershipProblem(verified.claims, verified.tenant);
  if (problem) return refuseAgent(env, { did, slug, action, reason: problem[0] }, problem[1]);
  const user = await env.DB.prepare(
    `SELECT users.id, users.email, users.display_name, users.agent_page_quota, users.agents_may_share
       FROM identities JOIN users ON users.id = identities.user_id
      WHERE identities.provider = 'agentid' AND identities.subject = ?`,
  ).bind(verified.claims.act_for).first();
  if (!user) return refuseAgent(env, { did, slug, action, reason: "owner-absent" }, OWNER_ABSENT);
  const perAccount = await consumeDeviceWrite(env, user.id, "account_agent_write_limits");
  if (!perAccount.allowed) return rateLimited("account agent write rate exceeded", perAccount.retryAfter);
  return { did, user };
}

// An agent acts only on pages it published itself in its own account.
/** @param {Env} env @param {AgentPrincipal} principal @param {Row | null} page @param {string} action */
export async function agentMayTouch(env, principal, page, action) {
  if (page && page.owner_id === principal.user.id && page.publisher_did === principal.did) return null;
  return refuseAgent(env, {
    did: principal.did, slug: page?.slug, action, accountId: principal.user.id, reason: "publisher",
  });
}

// The DID namespaces an account's linked identities publish under.
/** @type {Record<string, (subject: string) => string>} */
const AGENT_NAMESPACES = {
  agentid: (subject) => `did:web:agentid.rs:${subject}:`,
  "neutroncore-org": coreDidPrefix,
};

// Transfer targets: an agent of the owner's own tenant or organisation, and a
// DID already seen acting successfully in this account. A refused foreign DID
// never qualifies.
/** @param {Env} env @param {string} userId @param {string | null} did */
export async function transferTargetAllowed(env, userId, did) {
  if (did === null) return true;
  const identities = (await env.DB.prepare(
    "SELECT provider, subject FROM identities WHERE user_id = ?",
  ).bind(userId).all()).results;
  const inNamespace = identities.some((identity) => {
    const namespace = AGENT_NAMESPACES[identity.provider];
    return namespace !== undefined && String(did).startsWith(namespace(identity.subject));
  });
  if (!inNamespace) return false;
  const seen = await env.DB.prepare(
    `SELECT 1 AS seen WHERE EXISTS (SELECT 1 FROM pages WHERE owner_id = ? AND publisher_did = ?)
        OR EXISTS (SELECT 1 FROM page_audit WHERE account_id = ? AND actor = ? AND outcome = 'ok')`,
  ).bind(userId, did, userId, did).first();
  return Boolean(seen);
}

// Publish by an agent: only its own pages, under both quotas.
/**
 * @param {Env} env @param {AgentPrincipal} principal @param {string} slug
 * @param {string | null | undefined} title @param {Row | null} existing
 * @param {import("./pages-acl.js").Claimed} [claimed]
 */
export async function agentClaim(env, principal, slug, title, existing, claimed = undefined) {
  if (existing) {
    const refusal = await agentMayTouch(env, principal, existing, "publish");
    if (refusal) return refusal;
  }
  const claim = await claimPage(env, slug, principal.user.id, title, {
    did: principal.did,
    quota: principal.user.agent_page_quota,
  }, claimed);
  if (claim === "agent-quota") {
    return refuseAgent(env, {
      did: principal.did, slug, action: "publish", accountId: principal.user.id, reason: "agent-quota",
    }, "agent page quota reached; the owner can raise it in the dashboard");
  }
  if (claim === "forbidden") {
    return refuseAgent(env, {
      did: principal.did, slug, action: "publish", accountId: principal.user.id, reason: "publisher",
    });
  }
  if (claim === "claimed") {
    await audit(env, { did: principal.did, slug, action: "publish", accountId: principal.user.id, outcome: "ok" });
  }
  return claim;
}
