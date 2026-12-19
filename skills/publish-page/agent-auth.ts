import { readdirSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_ENDPOINT = "https://account.agentkit.sbs";
export const PAGES_SERVICE_DID = "did:web:agentid.rs:usr_Il35gqa8Ub9DBq8l:a3r447kgdtzp";
export const AGENTID_ENGINE = "https://auth.agentid.rs";
const STATEMENT_TTL_SECONDS = 120;
const AGENT_NAME = /^[A-Za-z0-9_-]+$/;

interface AgentKey {
  did: string;
  private_key: string;
  engine: string;
}

export function isDefaultEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).origin === new URL(DEFAULT_ENDPOINT).origin;
  } catch {
    return false;
  }
}

export function agentKeyPath(name: string, root = join(homedir(), ".config/neutronid")): string {
  if (!AGENT_NAME.test(name)) throw new Error(`agent name must match ${AGENT_NAME} (got "${name}")`);
  const found = existsSync(root)
    ? readdirSync(root).map((profile) => join(root, profile, "agents", `${name}.json`)).filter(existsSync)
    : [];
  if (found.length === 0) throw new Error(`no AgentID key for agent "${name}" under ${root}/*/agents/`);
  if (found.length > 1) throw new Error(`agent "${name}" has keys in several profiles: ${found.join(", ")}`);
  return found[0];
}

function readKey(path: string): AgentKey {
  const key = JSON.parse(readFileSync(path, "utf8")) as Partial<AgentKey>;
  if (!key.did || !key.private_key || !key.engine) throw new Error(`${path} is not an AgentID agent key`);
  // The exchange statement does not name the engine, so a key pointing elsewhere
  // would hand that host a statement it could replay to the real engine.
  if (new URL(key.engine).origin !== AGENTID_ENGINE) {
    throw new Error(`${path}: engine ${key.engine} is not ${AGENTID_ENGINE}, the only issuer AgentKit Pages accepts`);
  }
  return key as AgentKey;
}

async function sign(privateKey: string, statement: string): Promise<string> {
  const seed = Buffer.from(privateKey, "base64url");
  if (seed.length !== 32) throw new Error("agent private key must be a 32-byte seed");
  // WebCrypto has no raw Ed25519 private import; wrap the seed in a pkcs8 header.
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(statement)))
    .toString("base64url");
}

export interface AgentChoice {
  endpoint: string;
  agentName: string | undefined;
  serviceDid?: string;
  keyRoot?: string;
}

// The AgentID path runs only for the default endpoint and a pinned service
// DID, so an overridden endpoint can obtain neither a Pages token nor one
// minted for another service.
export function agentPathEnabled(choice: AgentChoice): boolean {
  const did = choice.serviceDid ?? PAGES_SERVICE_DID;
  return Boolean(choice.agentName && did && isDefaultEndpoint(choice.endpoint));
}

export async function mintAgentToken(
  choice: AgentChoice,
  fetcher: typeof fetch = fetch,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  const did = choice.serviceDid ?? PAGES_SERVICE_DID;
  const key = readKey(agentKeyPath(choice.agentName as string, choice.keyRoot));
  const statement = `agentid-token-exchange/v2\n${key.did}\n${did}\n${now + STATEMENT_TTL_SECONDS}`;
  const response = await fetcher(`${key.engine.replace(/\/+$/, "")}/api/v1/engine/auth/agent-token`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ did: key.did, statement, signature: await sign(key.private_key, statement), resource: did }),
  });
  const body = await response.json().catch(() => ({})) as { access_token?: string; error?: string };
  if (response.ok && body.access_token) return body.access_token;
  if (body.error === "invalid_target") {
    throw new Error(
      `grant this agent AgentKit Pages in the AgentID console (${new URL(key.engine).origin}/console), then retry`,
    );
  }
  throw new Error(`AgentID token exchange failed: HTTP ${response.status}${body.error ? ` ${body.error}` : ""}`);
}

export async function agentFetch(
  choice: AgentChoice,
  request: (token: string) => Promise<Response>,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const response = await request(await mintAgentToken(choice, fetcher));
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`refusing to follow a ${response.status} redirect with an AgentID token`);
  }
  return response;
}

// Only an unnamed agent falls back silently. A named agent that cannot take
// the AgentID path is told why; one whose mint fails stops the run instead,
// since a device-token page would be one the agent can never update.
export function deviceFallbackNotice(choice: AgentChoice): string | null {
  if (!choice.agentName || agentPathEnabled(choice)) return null;
  return `publish-page: using the device token, not agent "${choice.agentName}": ${
    describeIdentity(choice).replace(/^device token \((.*)\)$/, "$1")
  }`;
}

export function describeIdentity(choice: AgentChoice): string {
  if (!choice.agentName) return "device token (no AGENTKIT_PAGES_AGENT or NEUTRONID_AGENT set)";
  if (!isDefaultEndpoint(choice.endpoint)) return `device token (endpoint ${choice.endpoint} is not the default)`;
  return `agent ${readKey(agentKeyPath(choice.agentName, choice.keyRoot)).did}`;
}
