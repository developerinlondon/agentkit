import { argumentProblem, MAX_HTML_BYTES } from "./core-args.js";
import { TOOLS } from "./core-catalog.js";
import { deletePage, listPages, publishPage, readPage, sharePage } from "./core-pages.js";
import { claimJti } from "./core-replay.js";
import { refusal } from "./core-reply.js";
import { verifyCoreToken } from "./core-token.js";

/** @typedef {import("./env").Env} Env */
/** @typedef {import("./env").Row} Row */

// JSON escaping can grow a character six-fold, so any html within its own
// limit fits, with room for the envelope.
const MAX_BODY_BYTES = 6 * MAX_HTML_BYTES + 64 * 1024;

const HANDLERS = {
  publish_page: publishPage,
  list_pages: listPages,
  read_page: readPage,
  share_page: sharePage,
  delete_page: deletePage,
};

/** @param {string} reason */
function unauthorized(reason) {
  console.warn(`core token refused: ${reason}`);
  return new Response("unauthorized\n", { status: 401 });
}

/** @param {unknown} id @param {{ result: unknown } | { error: unknown }} outcome */
function reply(id, outcome) {
  return Response.json({ jsonrpc: "2.0", id, ...outcome }, { headers: { "cache-control": "no-store" } });
}

// The declared length is only an early exit: the count of bytes actually read
// is what bounds the buffer.
/** @param {Request} request @returns {Promise<Uint8Array<ArrayBuffer> | null>} */
async function readBody(request) {
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** @param {Uint8Array<ArrayBuffer>} body @param {string} expected lowercase hex */
async function bodyMatches(body, expected) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  const actual = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  let difference = actual.length ^ expected.length;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

/** @param {Uint8Array} body @returns {Row | null} */
function parseRequest(body) {
  try {
    const value = JSON.parse(new TextDecoder().decode(body));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** @param {Env} env @param {Row} claims @param {unknown} params */
async function callTool(env, claims, params) {
  const { name, arguments: args = {} } = /** @type {Row} */ (params ?? {});
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) return refusal("unknown_tool", "refresh the tool list");
  const problem = argumentProblem(tool.inputSchema, args);
  if (problem) return refusal("bad_arguments", problem);
  const caller = { did: claims.sub, org: claims.subscriber_tenant_id };
  return HANDLERS[/** @type {keyof typeof HANDLERS} */ (tool.name)](env, caller, args);
}

/** @param {Env} env @param {Row} claims @param {Row} message */
async function dispatch(env, claims, message) {
  if (message.method === "tools/list") return reply(message.id, { result: { tools: TOOLS } });
  if (message.method === "tools/call") {
    return reply(message.id, { result: await callTool(env, claims, message.params) });
  }
  return reply(message.id, { error: { code: -32601, message: "method not found" } });
}

// The one endpoint Neutron Core calls. Nothing has an effect until the token,
// the exact body bytes, the request id and the replay claim have all passed.
/** @param {Request} request @param {Env} env */
export async function handleCoreMcp(request, env) {
  if (request.method !== "POST") {
    return new Response("method not allowed\n", { status: 405, headers: { allow: "POST" } });
  }
  if (!env.DB || !env.CORE_SERVICE_DID || !env.ACCOUNT_OIDC_ISSUER) {
    return new Response("core service unconfigured\n", { status: 503 });
  }
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!bearer) return unauthorized("no bearer token");
  const verified = await verifyCoreToken(env, bearer[1]);
  if (!verified.ok) return unauthorized(verified.reason);
  const { claims } = verified;
  const body = await readBody(request);
  if (!body) {
    return reply(claims.jti, { result: refusal("too_large", "html must be at most 1 MB") });
  }
  if (!(await bodyMatches(body, claims.body_sha256))) return unauthorized("body_sha256 mismatch");
  const message = parseRequest(body);
  if (!message || message.jsonrpc !== "2.0") return unauthorized("body is not a JSON-RPC request");
  if (message.id !== claims.jti) return unauthorized("id is not the jti");
  let fresh;
  try {
    fresh = await claimJti(env, claims.jti, claims.exp);
  } catch (error) {
    console.error(`core replay claim failed: ${error instanceof Error ? error.message : error}`);
    return new Response("unavailable\n", { status: 503 });
  }
  if (!fresh) return unauthorized("replayed");
  return dispatch(env, claims, message);
}
