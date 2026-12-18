import { sessionUser } from "./accounts.js";
import { transferTargetAllowed } from "./agent-authority.js";
import { ownerPage } from "./pages-acl.js";
import { escapeHtml } from "./ui.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

/** @param {Request} request */
function sameOrigin(request) {
  return request.headers.get("origin") === new URL(request.url).origin;
}

/** @param {Request} request @returns {Promise<Row>} */
async function formOrJson(request) {
  if (request.headers.get("content-type")?.startsWith("application/json")) return request.json();
  return Object.fromEntries(await request.formData());
}

/** @param {Request} request @param {Row} body */
function done(request, body) {
  if (request.headers.get("content-type")?.startsWith("application/json")) return Response.json(body);
  return new Response(null, { status: 303, headers: { location: "/dashboard" } });
}

// Only a signed-in owner, from the dashboard's own origin, changes what agents
// may do. No bearer token (device or agent) reaches these handlers.
/** @param {Request} request @param {Env} env */
export async function handleAgentSettings(request, env) {
  if (!sameOrigin(request)) return new Response("forbidden\n", { status: 403 });
  const user = await sessionUser(request, env);
  if (!user) return new Response("unauthorized\n", { status: 401 });
  const body = await formOrJson(request);
  const share = body.agents_may_share === true || body.agents_may_share === "true" ? 1 : 0;
  const ceiling = Number(env.MAX_PAGES_PER_USER || 100);
  const quota = Number(body.agent_page_quota);
  if (!Number.isSafeInteger(quota) || quota < 0 || quota > ceiling) {
    return new Response(`agent page quota must be 0 to ${ceiling}\n`, { status: 400 });
  }
  await env.DB.prepare("UPDATE users SET agents_may_share = ?, agent_page_quota = ? WHERE id = ?")
    .bind(share, quota, user.id).run();
  return done(request, { ok: true, agents_may_share: share === 1, agent_page_quota: quota });
}

/** @param {Request} request @param {Env} env @param {string} slug */
export async function handlePublisherTransfer(request, env, slug) {
  if (!sameOrigin(request)) return new Response("forbidden\n", { status: 403 });
  const owned = await ownerPage(request, env, slug);
  if (!owned) return new Response("not found\n", { status: 404 });
  const user = owned.user;
  const body = await formOrJson(request);
  const did = typeof body.publisher_did === "string" && body.publisher_did !== "" ? body.publisher_did : null;
  if (!(await transferTargetAllowed(env, user.id, did))) {
    return new Response("that agent cannot be given this page\n", { status: 400 });
  }
  await env.DB.prepare("UPDATE pages SET publisher_did = ? WHERE slug = ? AND owner_id = ?")
    .bind(did, slug, user.id).run();
  return done(request, { ok: true, slug, publisher_did: did });
}

// Only DIDs transferTargetAllowed would accept: a DID left over from another
// tenant (after a relink) is neither listed nor offered.
/** @param {Env} env @param {string} userId @returns {Promise<string[]>} */
export async function knownAgentDids(env, userId) {
  const seen = (await env.DB.prepare(
    `SELECT publisher_did AS did FROM pages WHERE owner_id = ? AND publisher_did IS NOT NULL
     UNION
     SELECT actor AS did FROM page_audit WHERE account_id = ? AND outcome = 'ok'`,
  ).bind(userId, userId).all()).results.map((row) => row.did);
  const allowed = await Promise.all(seen.map((did) => transferTargetAllowed(env, userId, did)));
  return seen.filter((_did, index) => allowed[index]);
}

/** @param {Row} page @param {string[]} dids */
export function publisherRow(page, dids) {
  const options = [`<option value="">You (owner)</option>`]
    .concat(dids.map((did) =>
      `<option value="${escapeHtml(did)}"${did === page.publisher_did ? " selected" : ""}>${escapeHtml(did)}</option>`
    ));
  return `<div class="row">
    <span class="grant">${page.publisher_did ? "Agent" : "You"}
      <span class="how mono">${page.publisher_did ? escapeHtml(page.publisher_did) : "publishes this page"}</span></span>
    <form method="post" action="/api/pages/${escapeHtml(page.slug)}/publisher">
      <select name="publisher_did" aria-label="Who publishes ${escapeHtml(page.slug)}">${options.join("")}</select>
      <button class="quiet">Hand over</button>
    </form>
  </div>`;
}

/** @param {Row} user @param {string[]} dids */
export function agentSettingsCard(user, dids) {
  return `<article class="card">
    <div class="card-head"><h2>Agents</h2><span class="pill">${dids.length} seen</span></div>
    <p class="meta">Agents you own publish here with their AgentID. Each changes only the pages it published.</p>
    <form class="invite" method="post" action="/api/agents/settings">
      <label><input type="checkbox" name="agents_may_share" value="true"${user.agents_may_share === 1 ? " checked" : ""}>
        Agents may turn on share links</label>
      <label>Pages agents may hold <input type="number" name="agent_page_quota" min="0"
        value="${Number(user.agent_page_quota)}"></label>
      <button class="primary">Save</button>
    </form>
  </article>`;
}
