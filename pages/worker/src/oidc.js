import { randomToken, sessionUser, sha256 } from "./accounts.js";
import { mergeLegacyAccount, resolveSignIn } from "./identities.js";

const STATE_TTL_SECONDS = 600;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

function safeReturnTo(value) {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/dashboard";
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkceChallenge(verifier) {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

// AgentID signs everyone in through a public PKCE client. The legacy Assay
// issuer stays reachable only to prove a pre-AgentID account for linking; its
// confidential secret was provisioned under the name OIDC_CLIENT_SECRET.
function providerConfig(env, provider) {
  if (provider === "agentid") {
    return { issuer: env.OIDC_ISSUER, clientId: env.OIDC_CLIENT_ID, secret: null };
  }
  if (provider === "assay" && env.LEGACY_OIDC_ISSUER) {
    return {
      issuer: env.LEGACY_OIDC_ISSUER,
      clientId: env.LEGACY_OIDC_CLIENT_ID || "agentkit-pages",
      secret: env.LEGACY_OIDC_CLIENT_SECRET || env.OIDC_CLIENT_SECRET || null,
    };
  }
  return null;
}

function configured(env) {
  return Boolean(env.DB && env.ACCOUNT_URL && env.OIDC_ISSUER && env.OIDC_CLIENT_ID);
}

export function legacyLinkAvailable(env) {
  return Boolean(env.LEGACY_OIDC_ISSUER);
}

async function authorizeRedirect(env, provider, returnTo, linkUserId, status) {
  const config = providerConfig(env, provider);
  const state = randomToken();
  const verifier = randomToken(48);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now).run();
  await env.DB.prepare(
    `INSERT INTO oauth_states (state_hash, verifier, return_to, expires_at, provider, link_user_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(await sha256(state), verifier, returnTo, now + STATE_TTL_SECONDS, provider, linkUserId).run();
  const target = new URL(`${config.issuer}/authorize`);
  target.searchParams.set("response_type", "code");
  target.searchParams.set("client_id", config.clientId);
  target.searchParams.set("redirect_uri", `${env.ACCOUNT_URL}/auth/callback`);
  target.searchParams.set("scope", "openid email profile");
  target.searchParams.set("state", state);
  target.searchParams.set("code_challenge", await pkceChallenge(verifier));
  target.searchParams.set("code_challenge_method", "S256");
  return new Response(null, { status, headers: { location: target.toString() } });
}

export async function startLogin(request, env) {
  if (!configured(env)) return new Response("authentication is not configured\n", { status: 503 });
  const returnTo = safeReturnTo(new URL(request.url).searchParams.get("return_to"));
  return authorizeRedirect(env, "agentid", returnTo, null, 302);
}

export async function startLegacyLink(request, env) {
  if (!configured(env) || !legacyLinkAvailable(env)) {
    return new Response("linking a previous account is no longer available\n", { status: 410 });
  }
  const user = await sessionUser(request, env);
  if (!user) return new Response("sign in first\n", { status: 401 });
  return authorizeRedirect(env, "assay", "/dashboard", user.id, 303);
}

async function exchangeCode(env, config, code, verifier) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: `${env.ACCOUNT_URL}/auth/callback`,
    code_verifier: verifier,
  });
  const headers = { "content-type": "application/x-www-form-urlencoded" };
  if (config.secret) {
    headers.authorization = `Basic ${btoa(`${config.clientId}:${config.secret}`)}`;
  } else {
    body.set("client_id", config.clientId);
  }
  const oidcFetch = env.OIDC_FETCH || fetch;
  const response = await oidcFetch(`${config.issuer}/token`, { method: "POST", headers, body });
  if (!response.ok) return null;
  const tokens = await response.json();
  if (!tokens.access_token) return null;
  const userinfo = await oidcFetch(`${config.issuer}/userinfo`, {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  return userinfo.ok ? userinfo.json() : null;
}

const LINK_OUTCOMES = {
  merged: [303, null],
  already: [303, null],
  unknown: [404, "that sign-in has no previous AgentKit Pages account\n"],
  claimed: [409, "that previous account is already linked to another AgentID account\n"],
};

async function completeLink(request, env, saved, userinfo) {
  const current = await sessionUser(request, env);
  if (!current || current.id !== saved.link_user_id) {
    return new Response("the signed-in account changed during linking\n", { status: 403 });
  }
  const { status } = await mergeLegacyAccount(env, "assay", String(userinfo.sub), current.id);
  const [code, message] = LINK_OUTCOMES[status];
  if (message) return new Response(message, { status: code });
  return new Response(null, { status: code, headers: { location: "/dashboard" } });
}

export async function completeLogin(request, env) {
  if (!configured(env)) return new Response("authentication is not configured\n", { status: 503 });
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !code) return new Response("invalid callback\n", { status: 400 });
  const saved = await env.DB.prepare(
    `DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ?
     RETURNING verifier, return_to, provider, link_user_id`,
  ).bind(await sha256(state), Math.floor(Date.now() / 1000)).first();
  if (!saved) return new Response("invalid or expired state\n", { status: 400 });
  const config = providerConfig(env, saved.provider);
  if (!config) return new Response("invalid or expired state\n", { status: 400 });
  // Two issuers share this redirect URI: RFC 9207 `iss` pins the response to
  // the one the state was minted for.
  const iss = url.searchParams.get("iss");
  if (iss && iss !== config.issuer) return new Response("issuer mismatch\n", { status: 400 });
  const userinfo = await exchangeCode(env, config, code, saved.verifier);
  if (!userinfo?.sub) return new Response("sign-in failed\n", { status: 403 });
  if (saved.link_user_id) return completeLink(request, env, saved, userinfo);
  if (saved.provider !== "agentid") return new Response("invalid or expired state\n", { status: 400 });

  const userId = await resolveSignIn(env, "agentid", userinfo);
  const now = Math.floor(Date.now() / 1000);
  const session = randomToken();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
  ).bind(await sha256(session), userId, now + SESSION_TTL_SECONDS, now).run();
  return new Response(null, {
    status: 302,
    headers: {
      location: saved.return_to,
      "set-cookie": `agentkit_session=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`,
    },
  });
}
