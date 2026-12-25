import { jsonPart, jwksEntry, signatureValid } from "./jwt.js";

export { isJwtShaped, resetJwksCache } from "./jwt.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */
/** @typedef {Pick<Env, "OIDC_ISSUER" | "PAGES_SERVICE_DID" | "JWKS_FETCH">} TokenEnv */
/** @typedef {{ ok: true, claims: Row, tenant: string }} Verified */
/** @typedef {{ ok: false, status: number, reason: string, subject?: string }} Refused */

const AGENT_SUB = /^did:web:agentid\.rs:(usr_[A-Za-z0-9_-]+):([a-hjkmnp-z2-9]{12})$/;
const USER_ID = /^usr_[A-Za-z0-9_-]+$/;
const MAX_LIFETIME_SECONDS = 960;
const MAX_IAT_SKEW_SECONDS = 60;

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
  const entry = await jwksEntry(env.OIDC_ISSUER, env.JWKS_FETCH, now, header.kid);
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
