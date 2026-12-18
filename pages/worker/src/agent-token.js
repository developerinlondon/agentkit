/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {Pick<Env, "OIDC_ISSUER" | "PAGES_SERVICE_DID" | "JWKS_FETCH">} TokenEnv */
/** @typedef {{ kid?: string, kty?: string, crv?: string, x?: string }} Jwk */
/** @typedef {{ keys: Jwk[], fetchedAt: number, attemptedAt: number }} JwksEntry */
/** @typedef {{ ok: true, claims: Row, tenant: string }} Verified */
/** @typedef {{ ok: false, status: number, reason: string, subject?: string }} Refused */

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const AGENT_SUB = /^did:web:agentid\.rs:(usr_[A-Za-z0-9_-]+):([a-hjkmnp-z2-9]{12})$/;
const USER_ID = /^usr_[A-Za-z0-9_-]+$/;
const MAX_LIFETIME_SECONDS = 960;
const MAX_IAT_SKEW_SECONDS = 60;
const JWKS_FRESH_SECONDS = 600;
const JWKS_STALE_SECONDS = 24 * 3600;
const JWKS_REFETCH_GAP_SECONDS = 60;
const JWKS_FETCH_TIMEOUT_MS = 2000;

const decoder = new TextDecoder();
/** @type {Map<string, JwksEntry>} */
const memoryJwks = new Map();
/** @type {Map<string, Promise<Jwk[]>>} */
const inflightJwks = new Map();

/** @param {string} token */
export function isJwtShaped(token) {
  return JWT_SHAPE.test(token);
}

/** @param {string} part */
function base64urlBytes(part) {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

/** @param {string} part @returns {Row | null} */
function jsonPart(part) {
  try {
    const value = JSON.parse(decoder.decode(base64urlBytes(part)));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** @param {TokenEnv} env */
function jwksUrl(env) {
  return `${env.OIDC_ISSUER}/.well-known/jwks.json`;
}

/** @param {TokenEnv} env @returns {Promise<Jwk[]>} */
async function fetchJwks(env) {
  const response = await (env.JWKS_FETCH || fetch)(jwksUrl(env), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`jwks HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.keys)) throw new Error("jwks has no keys");
  return body.keys;
}

// Concurrent requests in one isolate share a single fetch.
/** @param {TokenEnv} env */
function sharedJwksFetch(env) {
  const url = jwksUrl(env);
  let pending = inflightJwks.get(url);
  if (!pending) {
    pending = fetchJwks(env).finally(() => inflightJwks.delete(url));
    inflightJwks.set(url, pending);
  }
  return pending;
}

// Per isolate: while the issuer is unreachable a warm set is served stale for
// as long as this isolate lives (at most 24 h); a cold isolate refuses.
/** @param {TokenEnv} env @param {number} now @param {string} wantKid @returns {Promise<JwksEntry | null>} */
async function jwksEntry(env, now, wantKid) {
  const url = jwksUrl(env);
  const cached = memoryJwks.get(url);
  const fresh = cached && now - cached.fetchedAt < JWKS_FRESH_SECONDS;
  const knowsKid = cached?.keys.some((key) => key.kid === wantKid);
  const mayRefetch = !cached || now - cached.attemptedAt >= JWKS_REFETCH_GAP_SECONDS;
  const usable = cached && now - cached.fetchedAt < JWKS_STALE_SECONDS;
  if (cached && ((fresh && knowsKid) || !mayRefetch)) return usable ? cached : null;
  if (cached) cached.attemptedAt = now;
  try {
    const entry = { keys: await sharedJwksFetch(env), fetchedAt: now, attemptedAt: now };
    memoryJwks.set(url, entry);
    return entry;
  } catch (error) {
    if (cached && now - cached.fetchedAt < JWKS_STALE_SECONDS) {
      console.warn(`agentid jwks: serving stale set: ${error instanceof Error ? error.message : error}`);
      return cached;
    }
    return null;
  }
}

export function resetJwksCache() {
  memoryJwks.clear();
  inflightJwks.clear();
}

/** @param {Jwk} jwk @param {string} signingInput @param {string} signaturePart */
async function signatureValid(jwk, signingInput, signaturePart) {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") return false;
  try {
    const signature = base64urlBytes(signaturePart);
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, new TextEncoder().encode(signingInput));
  } catch {
    return false;
  }
}

// An engine-signed agent DID this verifier does not recognise: audited, so a
// change in the engine's id format shows up at once instead of as bare 401s.
export const SUB_FORMAT = "unrecognised agent id format";

/** @param {string} reason @param {string} [subject] @returns {Refused} */
function refuse(reason, subject) {
  return { ok: false, status: 401, reason, subject };
}

/** @param {TokenEnv} env @param {Row} claims @param {number} now */
function claimsProblem(env, claims, now) {
  if (claims.iss !== env.OIDC_ISSUER) return "iss";
  if (typeof claims.aud !== "string" || claims.aud !== env.PAGES_SERVICE_DID) return "aud";
  if (!Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat)) return "time claims";
  if (claims.exp <= now) return "expired";
  if (claims.iat > now + MAX_IAT_SKEW_SECONDS) return "iat in the future";
  if (claims.exp - claims.iat > MAX_LIFETIME_SECONDS) return "lifetime";
  if (typeof claims.sub !== "string" || !claims.sub.startsWith("did:web:agentid.rs:")) return "sub";
  if (!AGENT_SUB.test(claims.sub)) return SUB_FORMAT;
  if (typeof claims.instance_id !== "string" || !claims.instance_id) return "instance_id";
  if (typeof claims.agent_key !== "string" || !claims.agent_key) return "agent_key";
  for (const name of ["act_for", "tenant_owner"]) {
    if (claims[name] !== undefined && !(typeof claims[name] === "string" && USER_ID.test(claims[name]))) {
      return `${name} format`;
    }
  }
  return null;
}

// Returns { ok: true, claims, tenant } or { ok: false, status, reason }. The
// reason is for the Worker log; callers answer every 401 with one body.
/** @param {TokenEnv} env @param {string} token @returns {Promise<Verified | Refused>} */
export async function verifyAgentToken(env, token, now = Math.floor(Date.now() / 1000)) {
  if (!env.PAGES_SERVICE_DID || !env.OIDC_ISSUER) {
    return { ok: false, status: 503, reason: "agent tokens not configured" };
  }
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  const header = jsonPart(headerPart);
  if (!header) return refuse("header");
  if (header.alg !== "EdDSA") return refuse("alg");
  if (header.typ !== "JWT") return refuse("typ");
  if (typeof header.kid !== "string" || !header.kid) return refuse("kid");
  const claims = jsonPart(payloadPart);
  if (!claims) return refuse("payload");
  const entry = await jwksEntry(env, now, header.kid);
  if (!entry) return refuse("jwks unavailable");
  const jwk = entry.keys.find((key) => key.kid === header.kid);
  if (!jwk) return refuse("unknown kid");
  if (!(await signatureValid(jwk, `${headerPart}.${payloadPart}`, signaturePart))) {
    return refuse("signature");
  }
  const problem = claimsProblem(env, claims, now);
  if (problem) return refuse(problem, problem === SUB_FORMAT ? claims.sub : undefined);
  return { ok: true, claims, tenant: /** @type {RegExpExecArray} */ (AGENT_SUB.exec(claims.sub))[1] };
}
