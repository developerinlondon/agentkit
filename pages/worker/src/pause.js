/** @typedef {import("./env").Env} Env */

export const PAUSED_MESSAGE =
  "publishing is paused for maintenance; try again later. Reading works as usual";

/** @param {Env} env */
export async function publishingPaused(env) {
  return Boolean(await env.DB.prepare("SELECT value FROM settings WHERE name = 'publishing_paused'").first());
}

/** The page API's answer while paused, else null. @param {Env} env */
export async function pausedResponse(env) {
  if (!(await publishingPaused(env))) return null;
  return new Response(`${PAUSED_MESSAGE}\n`, { status: 503, headers: { "retry-after": "300" } });
}
