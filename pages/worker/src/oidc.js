import { cookieValue, randomToken, sha256 } from "./accounts.js";
import { resolveSignIn } from "./identities.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

const STATE_TTL_SECONDS = 600;
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
// Binds the callback to the browser that started the sign-in, so a callback
// URL replayed into someone else's browser cannot sign them in as the attacker.
const STATE_COOKIE = "__Host-agentkit_oauth";

/** @param {string | null} value */
function safeReturnTo(value) {
  return value?.startsWith("/") && !value.startsWith("//") ? value : "/dashboard";
}

/** @param {Uint8Array} bytes */
function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** @param {string} verifier */
async function pkceChallenge(verifier) {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/** @param {Env} env */
function configured(env) {
  return Boolean(env.DB && env.ACCOUNT_URL && env.ACCOUNT_OIDC_ISSUER && env.OIDC_CLIENT_ID);
}

/** @param {string} value @param {number} maxAge */
function stateCookie(value, maxAge) {
  return `${STATE_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

/** @param {string} message @param {number} status */
function refuse(message, status) {
  return new Response(message, { status, headers: { "set-cookie": stateCookie("", 0) } });
}

/** @param {Request} request @param {Env} env */
export async function startLogin(request, env) {
  if (!configured(env)) return new Response("authentication is not configured\n", { status: 503 });
  const state = randomToken();
  const verifier = randomToken(48);
  const now = Math.floor(Date.now() / 1000);
  const returnTo = safeReturnTo(new URL(request.url).searchParams.get("return_to"));
  await env.DB.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now).run();
  await env.DB.prepare(
    "INSERT INTO oauth_states (state_hash, verifier, return_to, expires_at) VALUES (?, ?, ?, ?)",
  ).bind(await sha256(state), verifier, returnTo, now + STATE_TTL_SECONDS).run();
  const target = new URL(`${env.ACCOUNT_OIDC_ISSUER}/authorize`);
  target.searchParams.set("response_type", "code");
  target.searchParams.set("client_id", /** @type {string} */ (env.OIDC_CLIENT_ID));
  target.searchParams.set("redirect_uri", `${env.ACCOUNT_URL}/auth/callback`);
  target.searchParams.set("scope", "openid email profile");
  target.searchParams.set("state", state);
  target.searchParams.set("code_challenge", await pkceChallenge(verifier));
  target.searchParams.set("code_challenge_method", "S256");
  return new Response(null, {
    status: 302,
    headers: { location: target.toString(), "set-cookie": stateCookie(state, STATE_TTL_SECONDS) },
  });
}

// Pages is a public PKCE client.
/** @param {Env} env @param {string} code @param {string} verifier */
async function exchangeCode(env, code, verifier) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: `${env.ACCOUNT_URL}/auth/callback`,
    code_verifier: verifier,
    client_id: /** @type {string} */ (env.OIDC_CLIENT_ID),
  });
  const oidcFetch = env.OIDC_FETCH || fetch;
  const response = await oidcFetch(`${env.ACCOUNT_OIDC_ISSUER}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) return null;
  const tokens = await response.json();
  if (!tokens.access_token) return null;
  const userinfo = await oidcFetch(`${env.ACCOUNT_OIDC_ISSUER}/userinfo`, {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  return userinfo.ok ? userinfo.json() : null;
}

/** @param {Request} request @param {Env} env */
export async function completeLogin(request, env) {
  if (!configured(env)) return new Response("authentication is not configured\n", { status: 503 });
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !code) return refuse("invalid callback\n", 400);
  if (cookieValue(request, STATE_COOKIE) !== state) return refuse("sign-in was started in another browser\n", 400);
  const iss = url.searchParams.get("iss");
  if (iss && iss !== env.ACCOUNT_OIDC_ISSUER) return refuse("issuer mismatch\n", 400);
  const saved = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING verifier, return_to",
  ).bind(await sha256(state), Math.floor(Date.now() / 1000)).first();
  if (!saved) return refuse("invalid or expired state\n", 400);
  const userinfo = await exchangeCode(env, code, saved.verifier);
  if (!userinfo?.sub || !userinfo.email || userinfo.email_verified !== true) {
    return refuse("a verified email is required\n", 403);
  }
  const userId = await resolveSignIn(env, /** @type {string} */ (env.ACCOUNT_OIDC_ISSUER), userinfo);
  if (!userId) return refuse("this sign-in cannot be matched to an account; contact support\n", 409);

  const now = Math.floor(Date.now() / 1000);
  const session = randomToken();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
  ).bind(await sha256(session), userId, now + SESSION_TTL_SECONDS, now).run();
  const headers = new Headers({ location: saved.return_to });
  headers.append(
    "set-cookie",
    `agentkit_session=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`,
  );
  headers.append("set-cookie", stateCookie("", 0));
  return new Response(null, { status: 302, headers });
}
