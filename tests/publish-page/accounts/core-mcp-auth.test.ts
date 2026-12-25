import { describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, PAGES_URL, publish } from '../account-harness.ts';
import {
  AGENT,
  CORE_ISSUER,
  type Claims,
  type Mint,
  SERVICE_DID,
  coreRequest,
  jwks,
  keypair,
  keys,
  rows,
  setup,
  sign,
  useCoreKeys,
  written,
} from './core-mcp-harness.ts';

useCoreKeys();

const now = () => Math.floor(Date.now() / 1000);
const PUBLISH = { name: 'publish_page', arguments: { html: '<h1>x</h1>' } };
const claims = (value: Claims): Mint => ({ claims: value });

async function refusedWith(request: Request, status = 401) {
  const s = await setup();
  const before = written(s);
  const response = await worker.fetch(request, s.env);
  expect(response.status).toBe(status);
  if (status === 401) expect(await response.text()).toBe('unauthorized\n');
  expect(written(s)).toEqual(before);
}

describe('a token that fails any check is a bare 401 and writes nothing', () => {
  const cases: [string, () => Mint | Promise<Mint>][] = [
    ['alg none', () => ({ header: { alg: 'none' } })],
    ['alg HS256', () => ({ header: { alg: 'HS256' } })],
    ['typ at+jwt', () => ({ header: { typ: 'at+jwt' } })],
    ['typ missing', () => ({ header: { typ: undefined } })],
    ['kid missing', () => ({ header: { kid: undefined } })],
    ['kid not in the key set', () => ({ header: { kid: 'nope' } })],
    ['signed by another key under the same kid', async () => ({ key: await keypair('core-1') })],
    ['signed by the AgentID issuer key', () => ({ key: keys.other })],
    ['another issuer', () => claims({ iss: 'https://auth.agentid.rs/auth' })],
    ['audience of another service', () => claims({ aud: 'did:web:neutroncore.ai:org_x:peg' })],
    ['audience as an array', () => claims({ aud: [SERVICE_DID] })],
    ['audience missing', () => claims({ aud: undefined })],
    ['token_use missing', () => claims({ token_use: undefined })],
    ['token_use of a sign-in token', () => claims({ token_use: 'id' })],
    ['exp missing', () => claims({ exp: undefined })],
    ['iat missing', () => claims({ iat: undefined })],
    ['exp as a string', () => claims({ exp: String(now() + 60) })],
    ['expired', () => claims({ iat: now() - 61, exp: now() - 1 })],
    ['expiring this second', () => claims({ iat: now() - 60, exp: now() })],
    ['lifetime of 61 seconds', () => claims({ iat: now(), exp: now() + 61 })],
    ['issued too far ahead', () => claims({ iat: now() + 45, exp: now() + 90 })],
    ['sub missing', () => claims({ sub: undefined })],
    ['sub a human account id', () => claims({ sub: 'usr_abc' })],
    ['sub an AgentID DID', () => claims({ sub: 'did:web:agentid.rs:org_alpha:k7mq2xw9ab3c' })],
    ['sub with an extra segment', () => claims({ sub: `${AGENT}:more` })],
    ['sub with no agent', () => claims({ sub: 'did:web:neutroncore.ai:org_alpha' })],
    ['subscriber_tenant_id missing', () => claims({ subscriber_tenant_id: undefined })],
    ['subscriber_tenant_id of another organisation', () => claims({ subscriber_tenant_id: 'org_beta' })],
    ['instance_id missing', () => claims({ instance_id: undefined })],
    ['instance_id empty', () => claims({ instance_id: '' })],
    ['subscription_id missing', () => claims({ subscription_id: undefined })],
    ['jti missing', () => claims({ jti: undefined })],
    ['jti not the request id', () => claims({ jti: 'another-id' })],
    ['body_sha256 missing', () => claims({ body_sha256: undefined })],
    ['body_sha256 not a string', () => claims({ body_sha256: ['0'] })],
    ['body_sha256 in upper case', () => claims({ body_sha256: 'A'.repeat(64) })],
    ['body_sha256 of another body', () => claims({ body_sha256: '0'.repeat(64) })],
  ];
  for (const [name, options] of cases) {
    test(name, async () => {
      await refusedWith(await coreRequest({ params: PUBLISH, ...await options() }));
    });
  }

  test('no authorization, or something that is not a bearer JWT', async () => {
    const good = await coreRequest({ params: PUBLISH });
    const token = good.headers.get('authorization')!.slice('Bearer '.length);
    for (const authorization of ['', token, `Basic ${token}`, 'Bearer abc', 'Bearer a.b', `Bearer ${token}.x`]) {
      const request = new Request(good.url, { method: 'POST', headers: { authorization }, body: '{}' });
      await refusedWith(request);
    }
  });

  test('a signature cut short', async () => {
    const good = await coreRequest({ params: PUBLISH });
    const authorization = good.headers.get('authorization')!.replace(/\.[^.]+$/, '.A');
    await refusedWith(new Request(good.url, { method: 'POST', headers: { authorization }, body: await good.text() }));
  });

  test('a body changed by one byte after signing', async () => {
    const id = crypto.randomUUID();
    const signed = JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: PUBLISH });
    await refusedWith(
      await coreRequest({ signedBody: signed, sentBody: signed.replace('<h1>x', '<h1>y'), claims: { jti: id } }),
    );
  });

  test('a numeric request id, a body that is not JSON-RPC', async () => {
    await refusedWith(await coreRequest({ params: PUBLISH, message: { id: 7 }, claims: { jti: '7' } }));
    await refusedWith(await coreRequest({ params: PUBLISH, message: { id: 7 }, claims: { jti: 7 } }));
    await refusedWith(await coreRequest({ params: PUBLISH, message: { jsonrpc: '1.0' } }));
    await refusedWith(await coreRequest({ signedBody: 'not json' }));
    await refusedWith(await coreRequest({ signedBody: '[1]' }));
  });

  test('a cold isolate that cannot reach the key set', async () => {
    jwks.down = true;
    await refusedWith(await coreRequest({ params: PUBLISH }));
  });

  test('a token at the edges of the limits is accepted', async () => {
    const s = await setup();
    for (const options of [{ iat: now() + 25, exp: now() + 85 }, { iat: now() - 55, exp: now() + 5 }]) {
      const response = await worker.fetch(await coreRequest({ method: 'tools/list', claims: options }), s.env);
      expect(response.status).toBe(200);
    }
  });
});

describe('missing configuration', () => {
  for (const name of ['CORE_SERVICE_DID', 'ACCOUNT_OIDC_ISSUER']) {
    test(`${name} unset is 503`, async () => {
      const s = await setup();
      delete s.env[name];
      expect((await worker.fetch(await coreRequest({ method: 'tools/list' }), s.env)).status).toBe(503);
    });
  }

  test('no database outside required mode is 503', async () => {
    const s = await setup();
    s.env.ACCOUNT_MODE = 'legacy';
    delete (s.env as Record<string, unknown>).DB;
    expect((await worker.fetch(await coreRequest({ method: 'tools/list' }), s.env)).status).toBe(503);
  });
});

describe('a token is spent once', () => {
  test('the same request again is refused and has no second effect', async () => {
    const s = await setup();
    const request = await coreRequest({ params: PUBLISH });
    const copy = request.clone();
    expect((await worker.fetch(request, s.env)).status).toBe(200);
    expect((await worker.fetch(copy, s.env)).status).toBe(401);
    expect(rows(s, 'SELECT slug FROM pages').length).toBe(1);
    expect(s.pages.writes.size).toBe(1);
  });

  test('two identical requests at once give exactly one effect', async () => {
    const s = await setup();
    const request = await coreRequest({ params: PUBLISH });
    const copy = request.clone();
    const responses = await Promise.all([worker.fetch(request, s.env), worker.fetch(copy, s.env)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    expect(rows(s, 'SELECT slug FROM pages').length).toBe(1);
    expect(s.pages.writes.size).toBe(1);
  });

  test('a claim that cannot be recorded refuses the request', async () => {
    const s = await setup();
    s.database.sqlite.run('DROP TABLE core_token_replays');
    const response = await worker.fetch(await coreRequest({ params: PUBLISH }), s.env);
    expect(response.status).toBe(503);
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
    expect(s.pages.writes.size).toBe(0);
  });

  test('the daily cron prunes expired claims and keeps live ones', async () => {
    const s = await setup();
    const insert = 'INSERT INTO core_token_replays (jti_hash, expires_at) VALUES (?, ?)';
    s.database.sqlite.run(insert, ['old', now() - 3600]);
    s.database.sqlite.run(insert, ['just-expired', now() - 5]);
    s.database.sqlite.run(insert, ['live', now() + 60]);
    await worker.scheduled({}, s.env);
    expect(rows(s, 'SELECT jti_hash FROM core_token_replays ORDER BY 1'))
      .toEqual([{ jti_hash: 'just-expired' }, { jti_hash: 'live' }]);
  });
});

describe('the two issuers stay apart', () => {
  test('an AgentID token is refused on /mcp', async () => {
    const s = await setup();
    s.env.PAGES_SERVICE_DID = 'did:web:agentid.rs:usr_pagessvc:pages';
    const sub = 'did:web:agentid.rs:usr_owner:k7mq2xw9ab3c';
    const token = await sign({
      iss: 'https://auth.agentid.rs/auth',
      aud: s.env.PAGES_SERVICE_DID,
      sub,
      instance_id: 'i',
      agent_key: 'k',
      act_for: 'usr_owner',
      tenant_owner: 'usr_owner',
      iat: now(),
      exp: now() + 60,
    }, {}, keys.other);
    const before = written(s);
    const response = await worker.fetch(
      new Request(`${ACCOUNT_URL}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' }),
      s.env,
    );
    expect(response.status).toBe(401);
    expect(written(s)).toEqual(before);
  });

  test('a Core token cannot publish or share through the page API', async () => {
    const s = await setup();
    s.env.PAGES_SERVICE_DID = SERVICE_DID;
    const token = (await coreRequest()).headers.get('authorization')!.slice('Bearer '.length);
    expect(CORE_ISSUER).not.toBe(s.env.OIDC_ISSUER);
    const before = written(s);
    expect((await worker.fetch(publish(token, '<h1>x</h1>', 'via-api'), s.env)).status).toBe(401);
    const share = new Request(`${ACCOUNT_URL}/api/pages/via-api/share`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{"enabled":true}',
    });
    expect((await worker.fetch(share, s.env)).status).toBe(401);
    expect(written(s)).toEqual(before);
  });
});

describe('the route', () => {
  test('only POST, only on the account host', async () => {
    const s = await setup();
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      const response = await worker.fetch(new Request(`${ACCOUNT_URL}/mcp`, { method }), s.env);
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
    const hosts = [PAGES_URL, 'https://agentkit.sbs', 'https://www.agentkit.sbs', 'https://docs.agentkit.sbs', 'https://elsewhere.test'];
    for (const host of hosts) {
      const signed = await coreRequest({ params: PUBLISH });
      const before = written(s);
      const response = await worker.fetch(
        new Request(`${host}/mcp`, { method: 'POST', headers: signed.headers, body: await signed.text() }),
        s.env,
      );
      expect([404, 405]).toContain(response.status);
      expect(await response.text()).not.toContain('jsonrpc');
      expect(written(s)).toEqual(before);
    }
  });
});

describe('the body size cap', () => {
  const CAP = 6 * 1024 * 1024 + 64 * 1024;

  async function oversized(headers: Record<string, string>) {
    const s = await setup();
    const signed = await coreRequest({ params: PUBLISH, claims: { jti: 'big-one' } });
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const stream = new ReadableStream({
      pull(controller) {
        pulled += 1;
        if (pulled > 64) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const request = new Request(signed.url, { method: 'POST', headers: signed.headers, body: stream });
    for (const [name, value] of Object.entries(headers)) request.headers.set(name, value);
    const before = written(s);
    const response = await worker.fetch(request, s.env);
    expect(written(s)).toEqual(before);
    return { response, pulled };
  }

  test('the stream is cut off at the cap whatever content-length claims', async () => {
    for (const headers of [{}, { 'content-length': '10' }]) {
      const { response, pulled } = await oversized(headers as Record<string, string>);
      expect(response.status).toBe(200);
      const reply = await response.json() as { id: string; result: { structuredContent: { error: string } } };
      expect(reply.id).toBe('big-one');
      expect(reply.result.structuredContent.error).toBe('too_large');
      expect(pulled).toBeLessThan(CAP / (1024 * 1024) + 4);
    }
  });

  test('a declared length over the cap is refused without reading', async () => {
    const { response, pulled } = await oversized({ 'content-length': String(CAP + 1) });
    expect((await response.json() as { result: { structuredContent: { error: string } } }).result.structuredContent.error)
      .toBe('too_large');
    expect(pulled).toBeLessThan(3);
  });

  test('a bad token is refused before any of the body is read', async () => {
    const s = await setup();
    const signed = await coreRequest({ key: await keypair('core-1') });
    const request = new Request(signed.url, { method: 'POST', headers: signed.headers, body: 'x'.repeat(100) });
    expect((await worker.fetch(request, s.env)).status).toBe(401);
    expect(request.bodyUsed).toBe(false);
  });
});
