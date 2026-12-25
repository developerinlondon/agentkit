import { isJwtShaped, jsonPart, jwksEntry, signatureValid } from "./jwt.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {{ ok: true, claims: Row }} Verified */
/** @typedef {{ ok: false, reason: string }} Refused */

const CORE_DID_PREFIX = "did:web:neutroncore.ai:";
const CORE_AGENT_SUB = /^did:web:neutroncore\.ai:([A-Za-z0-9_-]{1,64}):[A-Za-z0-9_-]{1,64}$/;
const JTI = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_LIFETIME_SECONDS = 60;
const MAX_IAT_SKEW_SECONDS = 30;

/** Every agent of one organisation has a DID under this prefix. @param {string} org */
export function coreDidPrefix(org) {
  return `${CORE_DID_PREFIX}${org}:`;
}

/** @param {string} reason @returns {Refused} */
function refuse(reason) {
  return { ok: false, reason };
}

/** @param {Row} claims @param {number} now */
function timeProblem(claims, now) {
  if (!Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat)) return "time claims";
  if (claims.exp <= now) return "expired";
  if (claims.iat > now + MAX_IAT_SKEW_SECONDS) return "iat in the future";
  if (claims.exp - claims.iat > MAX_LIFETIME_SECONDS) return "lifetime";
  return null;
}

/** @param {Env} env @param {Row} claims @param {number} now */
function claimsProblem(env, claims, now) {
  if (claims.iss !== env.ACCOUNT_OIDC_ISSUER) return "iss";
  if (claims.aud !== env.CORE_SERVICE_DID) return "aud";
  if (claims.token_use !== "service_mcp") return "token_use";
  const time = timeProblem(claims, now);
  if (time) return time;
  const sub = typeof claims.sub === "string" ? CORE_AGENT_SUB.exec(claims.sub) : null;
  if (!sub) return "sub";
  if (claims.subscriber_tenant_id !== sub[1]) return "subscriber_tenant_id";
  for (const name of ["instance_id", "subscription_id"]) {
    if (typeof claims[name] !== "string" || !claims[name]) return name;
  }
  if (typeof claims.jti !== "string" || !JTI.test(claims.jti)) return "jti";
  if (typeof claims.body_sha256 !== "string" || !SHA256_HEX.test(claims.body_sha256)) return "body_sha256";
  return null;
}

// Everything that can be checked before the body is read, so that only the
// holder of a Core signature can make the Worker buffer a large request. The
// caller still has to match body_sha256, the request id and the replay table.
/** @param {Env} env @param {string} token @returns {Promise<Verified | Refused>} */
export async function verifyCoreToken(env, token, now = Math.floor(Date.now() / 1000)) {
  if (!isJwtShaped(token)) return refuse("shape");
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  const header = jsonPart(headerPart);
  if (!header) return refuse("header");
  if (header.alg !== "EdDSA") return refuse("alg");
  if (header.typ !== "JWT") return refuse("typ");
  if (typeof header.kid !== "string" || !header.kid) return refuse("kid");
  const claims = jsonPart(payloadPart);
  if (!claims) return refuse("payload");
  const entry = await jwksEntry(String(env.ACCOUNT_OIDC_ISSUER), env.JWKS_FETCH, now, header.kid);
  if (!entry) return refuse("jwks unavailable");
  const jwk = entry.keys.find((key) => key.kid === header.kid);
  if (!jwk) return refuse("unknown kid");
  if (!(await signatureValid(jwk, `${headerPart}.${payloadPart}`, signaturePart))) return refuse("signature");
  const problem = claimsProblem(env, claims, now);
  return problem ? refuse(problem) : { ok: true, claims };
}
