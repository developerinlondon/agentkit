import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { agentClaim } from '../../../pages/worker/src/agent-authority.js';
import { resetJwksCache, verifyAgentToken } from '../../../pages/worker/src/agent-token.js';
import { AGENTID_ENGINE, PAGES_SERVICE_DID } from '../../../skills/publish-page/agent-auth.ts';
import { ACCOUNT_URL, accountEnv, accountPost, openDatabases, publish, signedIn, content, objects } from '../account-harness.ts';

const ISSUER = 'https://auth.agentid.rs/auth';
const PAGES_DID = 'did:web:agentid.rs:usr_pagessvc:pages';
const OWNER = 'usr_owner';
const AGENT = `did:web:agentid.rs:${OWNER}:k7mq2xw9ab3c`;
const SECOND_AGENT = `did:web:agentid.rs:${OWNER}:p4rt8zn2cd5e`;
const FOREIGN = 'did:web:agentid.rs:usr_stranger:z9y8x7w6v5u4';

type Claims = Record<string, unknown>;
let signer: { kid: string; privateKey: CryptoKey; jwk: JsonWebKey };
let jwksCalls = 0;
let jwksDown = false;

async function keypair(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { ...jwk, kid } };
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function mint(claims: Claims = {}, header: Claims = {}, key = signer) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'EdDSA', typ: 'JWT', kid: key.kid, ...header });
  const body = b64({
    iss: ISSUER, aud: PAGES_DID, sub: AGENT, iat: now, exp: now + 900,
    instance_id: 'ins_1', agent_key: 'key_1', act_for: OWNER, tenant_owner: OWNER,
    jti: crypto.randomUUID(), ...claims,
  });
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`;
}

async function setup() {
  const s = await accountEnv();
  s.database.sqlite.run(
    `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at) VALUES ('agentid', ?, 'user-a', 'owner@example.com', 1, 0)`,
    [OWNER],
  );
  s.env.PAGES_SERVICE_DID = PAGES_DID;
  s.env.JWKS_FETCH = async () => {
    jwksCalls += 1;
    if (jwksDown) return new Response('down', { status: 502 });
    return Response.json({ keys: [signer.jwk] });
  };
  return s;
}

const rows = (s: Awaited<ReturnType<typeof setup>>, sql: string, ...args: (string | number)[]) =>
  s.database.sqlite.query(sql).all(...args) as Record<string, unknown>[];

function shareRequest(token: string, slug: string, enabled = true) {
  return new Request(`${ACCOUNT_URL}/api/pages/${slug}/share`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
}

beforeEach(async () => {
  resetJwksCache();
  jwksCalls = 0;
  jwksDown = false;
  signer = await keypair('k1');
});
afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close();
});

describe('agent token verification (401 is one generic answer)', () => {
  test('an unset service DID is 503 before any token or device lookup', async () => {
    const s = await setup();
    delete s.env.PAGES_SERVICE_DID;
    const before = rows(s, 'SELECT last_used_at FROM device_tokens');
    const response = await worker.fetch(publish(await mint(), '<h1>x</h1>', 'agent-page'), s.env);
    expect(response.status).toBe(503);
    expect(jwksCalls).toBe(0);
    expect(rows(s, 'SELECT last_used_at FROM device_tokens')).toEqual(before);
  });

  const refused: [string, () => Promise<string>][] = [
    ['aud is an array', () => mint({ aud: [PAGES_DID] })],
    ['aud names another service', () => mint({ aud: 'did:web:agentid.rs:usr_x:peg' })],
    ['aud missing', () => mint({ aud: undefined })],
    ['alg HS256', () => mint({}, { alg: 'HS256' })],
    ['alg none', () => mint({}, { alg: 'none' })],
    ['typ at+jwt', () => mint({}, { typ: 'at+jwt' })],
    ['wrong iss', () => mint({ iss: 'https://evil.test/auth' })],
    ['sub not an agent DID', () => mint({ sub: OWNER })],
    ['instance_id missing', () => mint({ instance_id: undefined })],
    ['agent_key missing', () => mint({ agent_key: undefined })],
    ['lifetime over 960 s', () => mint({ exp: Math.floor(Date.now() / 1000) + 1000, iat: Math.floor(Date.now() / 1000) - 30 })],
    ['iat more than 60 s ahead', () => mint({ iat: Math.floor(Date.now() / 1000) + 120 })],
    ['expired', () => mint({ exp: Math.floor(Date.now() / 1000) - 1, iat: Math.floor(Date.now() / 1000) - 600 })],
    ['act_for in DID form', () => mint({ act_for: `did:web:agentid.rs:${OWNER}`, tenant_owner: `did:web:agentid.rs:${OWNER}` })],
    ['an OIDC token for the same human from the same JWKS', () => mint({ sub: OWNER, aud: 'agentkit-pages', instance_id: undefined, agent_key: undefined })],
    ['a human DID in the agent slug shape, signed for Pages, without the agent claims', () => mint({ sub: 'did:web:agentid.rs:usr_x:abcdefghjkmn', instance_id: undefined, agent_key: undefined })],
    ['signature from a key not in the JWKS', async () => mint({}, {}, { ...(await keypair('k1')) })],
    ['a one-character signature', async () => (await mint()).replace(/\.[^.]+$/, '.A')],
    ['alg RS256', () => mint({}, { alg: 'RS256' })],
  ];
  for (const [name, token] of refused) {
    test(`${name} -> 401, nothing written`, async () => {
      const s = await setup();
      const response = await worker.fetch(publish(await token(), '<h1>x</h1>', 'agent-page'), s.env);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe('unauthorized\n');
      expect(rows(s, "SELECT slug FROM pages WHERE slug = 'agent-page'")).toEqual([]);
      expect(objects(s, 'agent-page')).toEqual([]);
    });
  }
});

describe('whose account the agent publishes into (403 with a reason)', () => {
  const cases: [string, Claims, string][] = [
    ['act_for absent', { act_for: undefined }, 'no accountable owner'],
    ['tenant_owner absent', { tenant_owner: undefined }, 'no accountable owner'],
    ['an agent of another tenant', { sub: FOREIGN }, 'only agents enrolled in your own tenant'],
    ['act_for is not the tenant owner', { tenant_owner: 'usr_other' }, 'tenant owner'],
  ];
  for (const [name, claims, message] of cases) {
    test(`${name} -> 403 and a refusal row`, async () => {
      const s = await setup();
      const response = await worker.fetch(publish(await mint(claims), '<h1>x</h1>', 'agent-page'), s.env);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain(message);
      expect(rows(s, "SELECT outcome FROM page_audit WHERE outcome LIKE 'refused:%'").length).toBe(1);
      expect(objects(s, 'agent-page')).toEqual([]);
    });
  }

  test('an owner who never signed in to Pages gets no account created', async () => {
    const s = await setup();
    const usersBefore = rows(s, 'SELECT COUNT(*) AS n FROM users');
    const token = await mint({ sub: 'did:web:agentid.rs:usr_newcomer:h4n8w2q7r9tx', act_for: 'usr_newcomer', tenant_owner: 'usr_newcomer' });
    const response = await worker.fetch(publish(token, '<h1>x</h1>', 'agent-page'), s.env);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('has not signed in');
    expect(rows(s, 'SELECT COUNT(*) AS n FROM users')).toEqual(usersBefore);
  });

  test('a valid agent publishes into the act_for account, recorded with its DID', async () => {
    const s = await setup();
    const response = await worker.fetch(publish(await mint(), '<h1>agent</h1>', 'agent-page'), s.env);
    expect(response.status).toBe(200);
    expect(rows(s, "SELECT owner_id, publisher_did FROM pages WHERE slug = 'agent-page'"))
      .toEqual([{ owner_id: 'user-a', publisher_did: AGENT }]);
    expect(rows(s, "SELECT actor, outcome FROM page_audit WHERE action = 'publish'")).toEqual([{ actor: AGENT, outcome: 'ok' }]);
  });

  test('the deployed worker config names the service and issuer publish.ts mints for', async () => {
    const toml = await Bun.file(new URL('../../../pages/worker/wrangler.toml', import.meta.url)).text();
    const { vars } = Bun.TOML.parse(toml) as { vars: Record<string, string> };
    expect(vars.PAGES_SERVICE_DID).toBe(PAGES_SERVICE_DID);
    expect(vars.OIDC_ISSUER).toBe(ISSUER);
    expect(new URL(vars.OIDC_ISSUER).origin).toBe(AGENTID_ENGINE);
  });

  test('a token shaped exactly like a live AgentID 0.7.12 token publishes', async () => {
    const s = await setup();
    const tenant = 'usr_IdsWGBmwD6ONyn4964POeQ';
    const agent = `did:web:agentid.rs:${tenant}:zz7r6tbhh86e`;
    s.database.sqlite.run(`UPDATE identities SET subject = ? WHERE provider = 'agentid' AND user_id = 'user-a'`, [tenant]);
    s.env.PAGES_SERVICE_DID = PAGES_SERVICE_DID;
    signer = await keypair('kid_xG-k9j6fSCUBYqoqoPicwg');
    const token = await mint({
      aud: PAGES_SERVICE_DID, sub: agent, act_for: tenant, tenant_owner: tenant,
      instance_id: 'inst_nOpS_IUAR0TPrjGE', blueprint_id: 'bpt_SAhpJ_F2LjT85pj_', agent_key: 'key-vxglmpntvb',
      jti: undefined,
    });
    expect(Object.keys(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()))).not.toContain('jti');
    const response = await worker.fetch(publish(token, '<h1>live</h1>', 'live-page'), s.env);
    expect(response.status).toBe(200);
    expect(rows(s, "SELECT owner_id, publisher_did FROM pages WHERE slug = 'live-page'"))
      .toEqual([{ owner_id: 'user-a', publisher_did: agent }]);
  });
});

describe('an agent acts only on pages it published', () => {
  test('an owner-published page cannot be overwritten, deleted or shared by an agent', async () => {
    const s = await setup();
    expect((await worker.fetch(publish('device-a', '<h1>owner</h1>', 'owner-page'), s.env)).status).toBe(200);
    s.database.sqlite.run("UPDATE users SET agents_may_share = 1 WHERE id = 'user-a'");
    const overwrite = await worker.fetch(publish(await mint(), '<h1>hijack</h1>', 'owner-page'), s.env);
    expect(overwrite.status).toBe(403);
    expect(content(s, 'owner-page')).toBe('<h1>owner</h1>');
    const del = await worker.fetch(new Request(`${ACCOUNT_URL}/api/pages/owner-page`, {
      method: 'DELETE', headers: { authorization: `Bearer ${await mint()}` },
    }), s.env);
    expect(del.status).toBe(403);
    expect(objects(s, 'owner-page')).toHaveLength(1);
    expect((await worker.fetch(shareRequest(await mint(), 'owner-page'), s.env)).status).toBe(403);
    expect(rows(s, "SELECT outcome FROM page_audit WHERE outcome = 'refused:publisher'").length).toBe(3);
  });

  test('a second agent of the same owner cannot touch the first agent\'s page', async () => {
    const s = await setup();
    expect((await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env)).status).toBe(200);
    const other = await worker.fetch(publish(await mint({ sub: SECOND_AGENT }), '<h1>b</h1>', 'agent-page'), s.env);
    expect(other.status).toBe(403);
  });

  test('the agent deletes its own page, content first', async () => {
    const s = await setup();
    await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env);
    const del = await worker.fetch(new Request(`${ACCOUNT_URL}/api/pages/agent-page`, {
      method: 'DELETE', headers: { authorization: `Bearer ${await mint()}` },
    }), s.env);
    expect(del.status).toBe(200);
    expect(objects(s, 'agent-page')).toEqual([]);
    expect(rows(s, "SELECT slug FROM pages WHERE slug = 'agent-page'")).toEqual([]);
  });

  test('sharing needs the owner switch, which defaults to off', async () => {
    const s = await setup();
    await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env);
    const off = await worker.fetch(shareRequest(await mint(), 'agent-page'), s.env);
    expect(off.status).toBe(403);
    expect(await off.text()).toContain('not allowed agents to share');
    s.database.sqlite.run("UPDATE users SET agents_may_share = 1 WHERE id = 'user-a'");
    expect((await worker.fetch(shareRequest(await mint(), 'agent-page'), s.env)).status).toBe(200);
  });

  test('with the switch off an agent can still turn a share link off, logged as unshare', async () => {
    const s = await setup();
    await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env);
    s.database.sqlite.run("UPDATE users SET agents_may_share = 1 WHERE id = 'user-a'");
    expect((await worker.fetch(shareRequest(await mint(), 'agent-page'), s.env)).status).toBe(200);
    s.database.sqlite.run("UPDATE users SET agents_may_share = 0 WHERE id = 'user-a'");
    const unshare = await worker.fetch(shareRequest(await mint(), 'agent-page', false), s.env);
    expect(unshare.status).toBe(200);
    expect(rows(s, "SELECT share_enabled AS shared FROM pages WHERE slug = 'agent-page'")).toEqual([{ shared: 0 }]);
    expect((await worker.fetch(shareRequest(await mint(), 'agent-page'), s.env)).status).toBe(403);
    expect(rows(s, "SELECT action FROM page_audit WHERE action LIKE '%share' AND outcome = 'ok' ORDER BY rowid"))
      .toEqual([{ action: 'share' }, { action: 'unshare' }]);
    const bad = new Request(`${ACCOUNT_URL}/api/pages/agent-page/share`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await mint()}`, 'content-type': 'application/json' },
      body: '{',
    });
    expect((await worker.fetch(bad, s.env)).status).toBe(400);
  });
});

describe('limits and quotas', () => {
  test('the per-DID limit holds across distinct tokens and bounds refusal rows', async () => {
    const s = await setup();
    s.env.WRITE_RATE_LIMIT_PER_MINUTE = '3';
    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push((await worker.fetch(publish(await mint({ tenant_owner: 'usr_other' }), '<h1>x</h1>', `p${i}`), s.env)).status);
    }
    expect(statuses).toEqual([403, 403, 403, 429]);
    expect(rows(s, "SELECT COUNT(*) AS n FROM page_audit WHERE outcome LIKE 'refused:%'")).toEqual([{ n: 3 }]);
  });

  test('the per-account agent limit holds across several agents', async () => {
    const s = await setup();
    s.env.ACCOUNT_AGENT_WRITE_LIMIT_PER_MINUTE = '2';
    const a = await worker.fetch(publish(await mint(), '<h1>1</h1>', 'a1'), s.env);
    const b = await worker.fetch(publish(await mint({ sub: SECOND_AGENT }), '<h1>2</h1>', 'b1'), s.env);
    const c = await worker.fetch(publish(await mint({ sub: SECOND_AGENT }), '<h1>3</h1>', 'b2'), s.env);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 429]);
  });

  test('agents stop at the agent page quota while the owner can still publish', async () => {
    const s = await setup();
    s.database.sqlite.run("UPDATE users SET agent_page_quota = 1 WHERE id = 'user-a'");
    expect((await worker.fetch(publish(await mint(), '<h1>1</h1>', 'a1'), s.env)).status).toBe(200);
    const second = await worker.fetch(publish(await mint({ sub: SECOND_AGENT }), '<h1>2</h1>', 'a2'), s.env);
    expect(second.status).toBe(403);
    expect(await second.text()).toContain('agent page quota');
    expect((await worker.fetch(publish('device-a', '<h1>owner</h1>', 'o1'), s.env)).status).toBe(200);
  });
});

describe('owner controls', () => {
  test('transfer accepts the owner\'s own seen agent and NULL, and refuses a refused foreign DID', async () => {
    const s = await setup();
    await worker.fetch(publish('device-a', '<h1>o</h1>', 'owner-page'), s.env);
    await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env);
    await worker.fetch(publish(await mint({ sub: FOREIGN }), '<h1>f</h1>', 'owner-page'), s.env);
    const transfer = (did: string) => worker.fetch(accountPost(`${ACCOUNT_URL}/api/pages/owner-page/publisher`, { publisher_did: did }), s.env);
    expect((await transfer(FOREIGN)).status).toBe(400);
    expect((await transfer(SECOND_AGENT)).status).toBe(400);
    expect((await transfer(AGENT)).status).toBe(200);
    expect(rows(s, "SELECT publisher_did FROM pages WHERE slug = 'owner-page'")).toEqual([{ publisher_did: AGENT }]);
    expect((await transfer('')).status).toBe(200);
    expect(rows(s, "SELECT publisher_did FROM pages WHERE slug = 'owner-page'")).toEqual([{ publisher_did: null }]);
  });

  test('transfer refuses a same-tenant agent known only from refusals, and a foreign DID already on a page', async () => {
    const s = await setup();
    await worker.fetch(publish('device-a', '<h1>o</h1>', 'owner-page'), s.env);
    await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env);
    const refused = await worker.fetch(new Request(`${ACCOUNT_URL}/api/pages/agent-page`, {
      method: 'DELETE', headers: { authorization: `Bearer ${await mint({ sub: SECOND_AGENT })}` },
    }), s.env);
    expect(refused.status).toBe(403);
    expect(rows(s, `SELECT outcome FROM page_audit WHERE actor = '${SECOND_AGENT}'`)).toEqual([{ outcome: 'refused:publisher' }]);
    s.database.sqlite.run(`INSERT INTO pages (slug, owner_id, publisher_did, created_at, updated_at) VALUES ('stray', 'user-a', '${FOREIGN}', 1, 1)`);
    const transfer = (did: string) => worker.fetch(accountPost(`${ACCOUNT_URL}/api/pages/owner-page/publisher`, { publisher_did: did }), s.env);
    expect((await transfer(SECOND_AGENT)).status).toBe(400);
    expect((await transfer(FOREIGN)).status).toBe(400);
    expect(rows(s, "SELECT publisher_did FROM pages WHERE slug = 'owner-page'")).toEqual([{ publisher_did: null }]);
  });

  test('agent settings change only through a same-origin session POST', async () => {
    const s = await setup();
    const viaBearer = await worker.fetch(new Request(`${ACCOUNT_URL}/api/agents/settings`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await mint()}`, origin: ACCOUNT_URL, 'content-type': 'application/json' },
      body: JSON.stringify({ agents_may_share: true, agent_page_quota: 1000 }),
    }), s.env);
    expect(viaBearer.status).toBe(401);
    const crossSite = accountPost(`${ACCOUNT_URL}/api/agents/settings`, { agents_may_share: true, agent_page_quota: 1000 });
    crossSite.headers.set('origin', 'https://pages.agentkit.sbs');
    expect((await worker.fetch(crossSite, s.env)).status).toBe(403);
    expect(rows(s, "SELECT agents_may_share FROM users WHERE id = 'user-a'")).toEqual([{ agents_may_share: 0 }]);
    const viaSession = await worker.fetch(accountPost(`${ACCOUNT_URL}/api/agents/settings`, { agents_may_share: true, agent_page_quota: 10 }), s.env);
    expect(viaSession.status).toBe(200);
    expect(rows(s, "SELECT agents_may_share, agent_page_quota FROM users WHERE id = 'user-a'"))
      .toEqual([{ agents_may_share: 1, agent_page_quota: 10 }]);
  });
});

describe('review fixes', () => {
  test.each([
    ['outside the engine alphabet', `did:web:agentid.rs:${OWNER}:k7mq2xw9ab3l`],
    ['of the wrong length', `did:web:agentid.rs:${OWNER}:k7mq2xw9ab3`],
    ['in upper case', `did:web:agentid.rs:${OWNER}:K7MQ2XW9AB3C`],
  ])('an engine-signed agent DID with a slug %s is refused out loud and audited', async (_name, sub) => {
    const s = await setup();
    const response = await worker.fetch(publish(await mint({ sub }), '<h1>x</h1>', 'agent-page'), s.env);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('unrecognised agent id format\n');
    expect(rows(s, 'SELECT actor, action, outcome FROM page_audit'))
      .toEqual([{ actor: sub, action: 'publish', outcome: 'refused:unrecognised agent id format' }]);
    expect(objects(s, 'agent-page')).toEqual([]);
  });

  test('an unrecognised agent id is charged to its per-DID limit before it is audited', async () => {
    const s = await setup();
    s.env.WRITE_RATE_LIMIT_PER_MINUTE = '2';
    const sub = `did:web:agentid.rs:${OWNER}:k7mq2xw9ab3l`;
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await worker.fetch(publish(await mint({ sub }), '<h1>x</h1>', `p${i}`), s.env)).status);
    }
    expect(statuses).toEqual([401, 401, 429]);
    expect(rows(s, 'SELECT COUNT(*) AS n FROM page_audit')).toEqual([{ n: 2 }]);
  });

  test('a token that only claims an agent DID is not audited', async () => {
    const s = await setup();
    const forged = await mint({ sub: `did:web:agentid.rs:${OWNER}:k7mq2xw9ab3l` }, {}, await keypair('k1'));
    const response = await worker.fetch(publish(forged, '<h1>x</h1>', 'agent-page'), s.env);
    expect(await response.text()).toBe('unauthorized\n');
    expect(rows(s, 'SELECT COUNT(*) AS n FROM page_audit')).toEqual([{ n: 0 }]);
  });

  test('refusals stop being recorded at 1000 per agent per day', async () => {
    const s = await setup();
    const now = Math.floor(Date.now() / 1000);
    const seed = s.database.sqlite.prepare(
      "INSERT INTO page_audit (at, account_id, slug, actor, via, action, outcome) VALUES (?, 'user-a', 'x', ?, 'agentid', 'publish', 'refused:publisher')",
    );
    for (let i = 0; i < 1000; i++) seed.run(now - 60, AGENT);
    s.database.sqlite.run("INSERT INTO pages (slug, owner_id, visibility, created_at, updated_at) VALUES ('owner-page', 'user-a', 'private', 1, 1)");
    const response = await worker.fetch(publish(await mint(), '<h1>x</h1>', 'owner-page'), s.env);
    expect(response.status).toBe(403);
    expect(rows(s, `SELECT COUNT(*) AS n FROM page_audit WHERE actor = '${AGENT}'`)).toEqual([{ n: 1000 }]);
    s.database.sqlite.run(`UPDATE page_audit SET at = ${now - 25 * 3600} WHERE rowid = (SELECT MIN(rowid) FROM page_audit)`);
    await worker.fetch(publish(await mint(), '<h1>x</h1>', 'owner-page'), s.env);
    expect(rows(s, `SELECT COUNT(*) AS n FROM page_audit WHERE actor = '${AGENT}'`)).toEqual([{ n: 1001 }]);
  });

  test('a row that appears after the handler read is never updated by the agent', async () => {
    const s = await setup();
    s.database.sqlite.run(
      "INSERT INTO pages (slug, owner_id, title, visibility, created_at, updated_at) VALUES ('raced', 'user-a', 'owner title', 'private', 1, 1)",
    );
    const principal = { did: AGENT, user: { id: 'user-a', agent_page_quota: 200 } };
    const claim = await agentClaim(s.env, principal, 'raced', 'agent title', null);
    expect(claim instanceof Response && claim.status).toBe(403);
    expect(rows(s, "SELECT title, publisher_did, updated_at FROM pages WHERE slug = 'raced'"))
      .toEqual([{ title: 'owner title', publisher_did: null, updated_at: 1 }]);
    expect(rows(s, `SELECT outcome FROM page_audit WHERE actor = '${AGENT}'`)).toEqual([{ outcome: 'refused:publisher' }]);
  });

  test('past the 24 h cap an issuer outage refuses every request, not one a minute', async () => {
    const now = Math.floor(Date.now() / 1000);
    const env = {
      OIDC_ISSUER: ISSUER,
      PAGES_SERVICE_DID: PAGES_DID,
      JWKS_FETCH: async () => (jwksDown ? new Response('down', { status: 502 }) : Response.json({ keys: [signer.jwk] })),
    };
    expect((await verifyAgentToken(env, await mint(), now)).ok).toBe(true);
    jwksDown = true;
    const later = now + 25 * 3600;
    expect((await verifyAgentToken(env, await mint({ iat: later, exp: later + 900 }), later)).ok).toBe(false);
    expect((await verifyAgentToken(env, await mint({ iat: later, exp: later + 900 }), later + 10)).ok).toBe(false);
  });

  test('the dashboard offers only agents of the owner\'s own tenant', async () => {
    const s = await setup();
    await worker.fetch(publish('device-a', '<h1>o</h1>', 'owner-page'), s.env);
    await worker.fetch(publish(await mint(), '<h1>a</h1>', 'agent-page'), s.env);
    s.database.sqlite.run(
      `INSERT INTO page_audit (at, account_id, slug, actor, via, action, outcome) VALUES (1, 'user-a', 'x', '${FOREIGN}', 'agentid', 'publish', 'ok')`,
    );
    const html = await (await worker.fetch(signedIn(`${ACCOUNT_URL}/dashboard`), s.env)).text();
    expect(html).toContain(AGENT);
    expect(html).not.toContain(FOREIGN);
  });
});

describe('audit retention', () => {
  test('the daily trigger deletes audit rows older than 90 days and keeps the rest', async () => {
    const s = await setup();
    const day = 24 * 3600;
    const now = Math.floor(Date.now() / 1000);
    const insert = s.database.sqlite.prepare(
      "INSERT INTO page_audit (at, account_id, slug, actor, via, action, outcome) VALUES (?, 'user-a', 'p', ?, 'agentid', 'publish', 'ok')",
    );
    insert.run(now - 91 * day, 'old');
    insert.run(now - 89 * day, 'recent');
    insert.run(now, 'today');
    await worker.scheduled({}, s.env);
    expect(rows(s, 'SELECT actor FROM page_audit ORDER BY at')).toEqual([{ actor: 'recent' }, { actor: 'today' }]);
  });
});

describe('JWKS cache', () => {
  const env = () => ({
    OIDC_ISSUER: ISSUER,
    PAGES_SERVICE_DID: PAGES_DID,
    JWKS_FETCH: async () => {
      jwksCalls += 1;
      return jwksDown ? new Response('down', { status: 502 }) : Response.json({ keys: [signer.jwk] });
    },
  });

  test('an unknown kid refetches at most once a minute', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await verifyAgentToken(env(), await mint(), now)).ok).toBe(true);
    const rotated = await keypair('k2');
    const token = await mint({}, {}, rotated);
    expect((await verifyAgentToken(env(), token, now + 10)).ok).toBe(false);
    expect(jwksCalls).toBe(1);
    signer = rotated;
    expect((await verifyAgentToken(env(), token, now + 70)).ok).toBe(true);
    expect(jwksCalls).toBe(2);
  });

  test('a warm set survives the issuer going down; a cold one refuses', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await verifyAgentToken(env(), await mint(), now)).ok).toBe(true);
    jwksDown = true;
    expect((await verifyAgentToken(env(), await mint(), now + 700)).ok).toBe(true);
    resetJwksCache();
    expect((await verifyAgentToken(env(), await mint(), now)).ok).toBe(false);
  });

  test('concurrent cold requests share one JWKS fetch', async () => {
    const now = Math.floor(Date.now() / 1000);
    const tokens = await Promise.all([mint(), mint(), mint(), mint()]);
    const results = await Promise.all(tokens.map((token) => verifyAgentToken(env(), token, now)));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(jwksCalls).toBe(1);
  });

  test('a hung issuer is abandoned within seconds and the request refused', async () => {
    const now = Math.floor(Date.now() / 1000);
    const hung = {
      OIDC_ISSUER: ISSUER,
      PAGES_SERVICE_DID: PAGES_DID,
      JWKS_FETCH: (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    };
    const started = Date.now();
    expect((await verifyAgentToken(hung, await mint(), now)).ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(4000);
  }, 8000);
});
