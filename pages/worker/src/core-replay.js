import { sha256 } from "./accounts.js";

/** @typedef {import("./env").Env} Env */

// A margin past expiry, so a row never goes while another isolate's clock
// still accepts the token.
const PRUNE_MARGIN_SECONDS = 60;

/**
 * True for exactly one caller per jti: the insert's change count decides.
 * @param {Env} env @param {string} jti @param {number} expiresAt
 */
export async function claimJti(env, jti, expiresAt) {
  const result = await env.DB.prepare(
    "INSERT INTO core_token_replays (jti_hash, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
  ).bind(await sha256(jti), expiresAt).run();
  return result.meta.changes === 1;
}

/** @param {Env} env */
export async function pruneReplays(env) {
  await env.DB.prepare("DELETE FROM core_token_replays WHERE expires_at < ?")
    .bind(Math.floor(Date.now() / 1000) - PRUNE_MARGIN_SECONDS).run();
}
