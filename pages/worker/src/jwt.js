/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {Env["JWKS_FETCH"]} JwksFetch */
/** @typedef {{ kid?: string, kty?: string, crv?: string, x?: string }} Jwk */
/** @typedef {{ keys: Jwk[], fetchedAt: number, attemptedAt: number }} JwksEntry */

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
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
export function jsonPart(part) {
  try {
    const value = JSON.parse(decoder.decode(base64urlBytes(part)));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** @param {string} issuer */
function jwksUrl(issuer) {
  return `${issuer}/.well-known/jwks.json`;
}

/** @param {string} url @param {JwksFetch} fetcher @returns {Promise<Jwk[]>} */
async function fetchJwks(url, fetcher) {
  const response = await (fetcher || fetch)(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`jwks HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.keys)) throw new Error("jwks has no keys");
  return body.keys;
}

// Concurrent requests in one isolate share a single fetch.
/** @param {string} url @param {JwksFetch} fetcher */
function sharedJwksFetch(url, fetcher) {
  let pending = inflightJwks.get(url);
  if (!pending) {
    pending = fetchJwks(url, fetcher).finally(() => inflightJwks.delete(url));
    inflightJwks.set(url, pending);
  }
  return pending;
}

// Per isolate: while the issuer is unreachable a warm set is served stale for
// as long as this isolate lives (at most 24 h); a cold isolate refuses.
/**
 * @param {string} issuer @param {JwksFetch} fetcher @param {number} now @param {string} wantKid
 * @returns {Promise<JwksEntry | null>}
 */
export async function jwksEntry(issuer, fetcher, now, wantKid) {
  const url = jwksUrl(issuer);
  const cached = memoryJwks.get(url);
  const fresh = cached && now - cached.fetchedAt < JWKS_FRESH_SECONDS;
  const knowsKid = cached?.keys.some((key) => key.kid === wantKid);
  const mayRefetch = !cached || now - cached.attemptedAt >= JWKS_REFETCH_GAP_SECONDS;
  const usable = cached && now - cached.fetchedAt < JWKS_STALE_SECONDS;
  if (cached && ((fresh && knowsKid) || !mayRefetch)) return usable ? cached : null;
  if (cached) cached.attemptedAt = now;
  try {
    const entry = { keys: await sharedJwksFetch(url, fetcher), fetchedAt: now, attemptedAt: now };
    memoryJwks.set(url, entry);
    return entry;
  } catch (error) {
    if (cached && now - cached.fetchedAt < JWKS_STALE_SECONDS) {
      console.warn(`jwks ${url}: serving stale set: ${error instanceof Error ? error.message : error}`);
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
export async function signatureValid(jwk, signingInput, signaturePart) {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") return false;
  try {
    const signature = base64urlBytes(signaturePart);
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, new TextEncoder().encode(signingInput));
  } catch {
    return false;
  }
}
