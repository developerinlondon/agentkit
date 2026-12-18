import { deviceTokensForUser } from "./accounts.js";
import { invitesForUserPages, pagesForUser } from "./pages-acl.js";
import { shareState, shareUrl } from "./share-links.js";
import { escapeHtml, MARK, shell } from "./ui.js";
import { agentSettingsCard, knownAgentDids, publisherRow } from "./agent-owner.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

/** @param {number} seconds */
function day(seconds) {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

// The link is derivable on demand, so it can sit here permanently instead of
// the old one-shot "copy it now" reveal. Links from before the derivable
// scheme cannot be re-displayed; the row says so instead of showing nothing.
// A keyless deployment gets no toggle at all: offering "turn off" for a
// config error would destroy working share state.
/** @param {Env} env @param {Row} page */
function shareRow(env, page) {
  const state = shareState(env, page);
  if (state === "unavailable") {
    return `<div class="row">
    <span class="grant">Sharing unavailable
      <span class="how">share links are not configured on this deployment — ask the operator to set the share key</span></span>
  </div>`;
  }
  const on = state !== "off";
  const slug = escapeHtml(page.slug);
  const detail = page.share_link
    ? `<a class="link-out mono" href="${escapeHtml(page.share_link)}">${escapeHtml(page.share_link)}</a>`
    : (on
      ? `<span class="how">made before links were shown here — turn it off and on for a visible one</span>`
      : "");
  return `<div class="row">
    <span class="grant">${on ? "Anyone with the link" : "Link sharing is off"}
      <span class="how">${on ? "no sign-in needed" : "only invited people can open it"}</span>
      ${detail}</span>
    <form method="post" action="/api/pages/${slug}/share">
      <input type="hidden" name="enabled" value="${on ? "false" : "true"}">
      <button class="${on ? "quiet" : ""}">${on ? "Turn off" : "Create a link"}</button>
    </form>
  </div>`;
}

/** @param {string} slug @param {string} email */
function inviteRow(slug, email) {
  return `<div class="row">
    <span class="grant">Access: ${escapeHtml(email)}
      <span class="how">signs in to open it</span></span>
    <form method="post" action="/api/pages/${escapeHtml(slug)}/invites/remove">
      <input type="hidden" name="email" value="${escapeHtml(email)}">
      <button class="quiet">Remove</button>
    </form>
  </div>`;
}

/** @param {Env} env @param {Row} page @param {Row[]} invites @param {string[]} dids */
function pageCard(env, page, invites, dids) {
  const slug = escapeHtml(page.slug);
  const address = `${env.PAGES_URL}/${page.slug}`;
  const open = `/access?return_to=${encodeURIComponent(address)}`;
  const shared = shareState(env, page) !== "off";
  return `<article class="card" id="page-${slug}">
    <div class="card-head">
      <h2><a href="${open}">${escapeHtml(page.title || page.slug)}</a></h2>
      <span class="pill${shared ? " on" : ""}">${shared ? "Shared by link" : "Private"}</span>
    </div>
    <p class="meta"><a class="mono addr" href="${escapeHtml(open)}">${
    escapeHtml(address.replace(/^https:\/\//, ""))
  }</a> &middot; updated ${day(page.updated_at)}</p>
    <div class="ledger">
      <div class="row">
        <span class="grant">You <span class="how">owner</span></span>
      </div>
      ${publisherRow(page, dids)}
      ${invites.map((invite) => inviteRow(page.slug, invite.email)).join("")}
      ${shareRow(env, page)}
    </div>
    <form class="invite" method="post" action="/api/pages/${slug}/invites">
      <input type="email" name="email" required placeholder="name@example.com"
        aria-label="Give someone access to ${slug} by email">
      <button class="primary">Give access</button>
    </form>
    <p class="note">Invited people open the page by signing in with AgentID. Someone without an
      AgentID account cannot sign up yet; send them the share link instead.</p>
  </article>`;
}

/** @param {Row} device */
function deviceCard(device) {
  const used = device.last_used_at ? `last used ${day(device.last_used_at)}` : "never used";
  return `<article class="card">
    <div class="card-head">
      <h2>${escapeHtml(device.name)}</h2>
      <span class="pill">${used}</span>
    </div>
    <p class="meta"><code>${escapeHtml(device.scopes)}</code> &middot; expires ${day(device.expires_at)}</p>
    <div class="ledger">
      <div class="row">
        <span class="grant">Can publish to your account
          <span class="how">until you revoke it</span></span>
        <form method="post" action="/api/devices/${escapeHtml(device.token_hash)}/revoke">
          <button class="quiet">Revoke</button>
        </form>
      </div>
    </div>
  </article>`;
}

/** @param {string} title @param {number} count @param {string} cards @param {string} blank */
function section(title, count, cards, blank) {
  return `<h2 class="label">${title}<span class="count">${count}</span></h2>
    ${cards || `<div class="blank">${blank}</div>`}`;
}

/** @param {Env} env @param {Row} user */
export async function dashboard(env, user) {
  const [bare, invites, devices, dids] = await Promise.all([
    pagesForUser(env, user.id),
    invitesForUserPages(env, user.id),
    deviceTokensForUser(env, user.id),
    knownAgentDids(env, user.id),
  ]);
  /** @type {Row[]} */
  const pages = await Promise.all(
    bare.map(async (page) => ({ ...page, share_link: await shareUrl(env, page) })),
  );
  const byPage = Map.groupBy(invites, (invite) => invite.page_slug);
  const body = `<header class="top">
      <span class="brand" style="color:var(--accent)">${MARK}<b style="color:var(--text)">agentkit pages</b></span>
      <span class="who">Signed in as <span class="mono">${
    escapeHtml(user.email)
  }</span>
        <form method="post" action="/logout" style="display:inline-flex;margin-left:.6rem">
          <button>Sign out</button></form></span>
    </header>
    ${
    section(
      "Pages",
      pages.length,
      pages.map((page) => pageCard(env, page, byPage.get(page.slug) || [], dids)).join(""),
      `<p>Nothing published yet.</p><p class="note">Your agent publishes one for you.</p>
       <code>PUT /api/pages/&lt;slug&gt;</code>`,
    )
  }
    ${
    section(
      "Agents",
      dids.length,
      agentSettingsCard(user, dids),
      "",
    )
  }
    ${
    section(
      "Publishing devices",
      devices.length,
      devices.map(deviceCard).join(""),
      `<p>No device can publish to this account.</p>
       <p class="note">Connect one at <code>/device</code>.</p>`,
    )
  }`;
  return shell("AgentKit Pages", body);
}
