import { afterEach, beforeEach } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { resetJwksCache } from '../../../pages/worker/src/jwt.js';
import { ACCOUNT_URL, PAGES_URL, accountEnv, digest, openDatabases } from '../account-harness.ts';

export const CORE_ISSUER = 'https://id.neutroncore.ai';
export const SERVICE_DID = 'did:web:neutroncore.ai:org_2fclzm6zrc4yw2opwvwq:agentkit-pages';
export const ORG = 'org_alpha';
export const agentDid = (org: string, slug = 'k7mq2xw9ab3c') => `did:web:neutroncore.ai:${org}:${slug}`;
export const AGENT = agentDid(ORG);
export const MATE = agentDid(ORG, 'p4rt8zn2cd5e');

export type Claims = Record<string, unknown>;
export type Signer = { kid: string; privateKey: CryptoKey; jwk: JsonWebKey };
export type Setup = Awaited<ReturnType<typeof accountEnv>>;
// Structured results differ per tool, so tests read them loosely.
export type Result = Record<string, any>;

export const keys = {} as { core: Signer; other: Signer };
export const jwks = { down: false };

export async function keypair(kid: string): Promise<Signer> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { ...jwk, kid } as JsonWebKey };
}

export function useCoreKeys() {
  beforeEach(async () => {
    resetJwksCache();
    jwks.down = false;
    keys.core = await keypair('core-1');
    keys.other = await keypair('other-1');
  });
  afterEach(() => {
    for (const db of openDatabases.splice(0)) db.close();
  });
}

export async function setup(): Promise<Setup> {
  const s = await accountEnv();
  s.env.CORE_SERVICE_DID = SERVICE_DID;
  s.env.JWKS_FETCH = async (input) => {
    if (jwks.down) return new Response('down', { status: 502 });
    const core = String(input) === `${CORE_ISSUER}/.well-known/jwks.json`;
    return Response.json({ keys: [core ? keys.core.jwk : keys.other.jwk] });
  };
  return s;
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export async function sign(claims: Claims, header: Claims = {}, key = keys.core) {
  const head = b64({ alg: 'EdDSA', typ: 'JWT', kid: key.kid, ...header });
  const body = b64(claims);
  const signature = await crypto.subtle.sign(
    { name: 'Ed25519' },
    key.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`;
}

export type Mint = {
  agent?: string;
  claims?: Claims;
  header?: Claims;
  key?: Signer;
  message?: Claims;
  method?: string;
  params?: unknown;
  signedBody?: string;
  sentBody?: string;
};

export async function coreRequest(options: Mint = {}) {
  const agent = options.agent ?? AGENT;
  const id = crypto.randomUUID();
  const method = options.method ?? 'tools/call';
  const body = options.signedBody
    ?? JSON.stringify({ jsonrpc: '2.0', id, method, params: options.params ?? {}, ...options.message });
  const now = Math.floor(Date.now() / 1000);
  const token = await sign({
    iss: CORE_ISSUER,
    aud: SERVICE_DID,
    sub: agent,
    instance_id: 'ins_1',
    subscriber_tenant_id: agent.split(':')[3],
    subscription_id: 'sub_1',
    iat: now,
    exp: now + 60,
    jti: id,
    token_use: 'service_mcp',
    body_sha256: await digest(body),
    ...options.claims,
  }, options.header, options.key ?? keys.core);
  return new Request(`${ACCOUNT_URL}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
    },
    body: options.sentBody ?? body,
  });
}

export async function tool(s: Setup, name: string, args: unknown = {}, agent = AGENT): Promise<Result> {
  const request = await coreRequest({
    agent,
    params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
  });
  const response = await worker.fetch(request, s.env);
  const reply = await response.json() as { id: string; result: Result };
  if (response.status !== 200 || !reply.result) throw new Error(`HTTP ${response.status}`);
  if ('isError' in reply.result) throw new Error('Core drops the text of an error result');
  const { structuredContent, content } = reply.result;
  if (!content[0]?.text) throw new Error('a result needs text content');
  return structuredContent;
}

export const rows = (s: Setup, sql: string, ...args: (string | number)[]) =>
  s.database.sqlite.query(sql).all(...args) as Record<string, unknown>[];

export function written(s: Setup) {
  return {
    users: rows(s, 'SELECT id FROM users ORDER BY id'),
    identities: rows(s, 'SELECT provider, subject FROM identities ORDER BY provider, subject'),
    pages: rows(s, 'SELECT * FROM pages'),
    audit: rows(s, 'SELECT * FROM page_audit'),
    replays: rows(s, 'SELECT * FROM core_token_replays'),
    limits: rows(s, 'SELECT * FROM agent_write_limits'),
    objects: [...s.pages.writes.keys()],
  };
}

export function linkOrg(s: Setup, org: string, userId = 'user-a') {
  s.database.sqlite.run(
    `INSERT INTO identities (provider, subject, user_id, email_verified, linked_at)
     VALUES ('neutroncore-org', ?, ?, 0, 0)`,
    [org, userId],
  );
}

export function addPage(s: Setup, slug: string, publisher: string | null, title: string, userId = 'user-a') {
  s.database.sqlite.run(
    `INSERT INTO pages (slug, owner_id, publisher_did, title, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`,
    [slug, userId, publisher, title],
  );
  s.pages.writes.set(`pages/${slug}/index.html`, { body: `<h1>${title}</h1>` });
}

export function view(s: Setup, url: string) {
  return worker.fetch(new Request(url.replace(/^https:\/\/pages\.agentkit\.sbs/, PAGES_URL)), s.env);
}
