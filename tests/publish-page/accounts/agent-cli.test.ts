import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentFetch,
  agentKeyPath,
  agentPathEnabled,
  deviceFallbackNotice,
  isDefaultEndpoint,
  mintAgentToken,
  PAGES_SERVICE_DID,
} from '../../../skills/publish-page/agent-auth.ts';

const SERVICE = 'did:web:agentid.rs:usr_pagessvc:pages';
const AGENT_DID = 'did:web:agentid.rs:usr_owner:k7mq2xw9ab3c';
const roots: string[] = [];

async function keyRoot(name = 'k7mq2xw9ab3c', engine = 'https://auth.agentid.rs') {
  const root = mkdtempSync(join(tmpdir(), 'agentkeys-'));
  roots.push(root);
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  mkdirSync(join(root, 'prod', 'agents'), { recursive: true });
  writeFileSync(join(root, 'prod', 'agents', `${name}.json`), JSON.stringify({
    did: AGENT_DID,
    private_key: pkcs8.subarray(-32).toString('base64url'),
    engine,
  }));
  return { root, publicKey: pair.publicKey };
}

function files(root: string): string[] {
  return readdirSync(root, { recursive: true }).map(String).filter((p) => statSync(join(root, p)).isFile());
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('publish.ts mints AgentID tokens only for the real Pages', () => {
  test('the default endpoint is recognised after normalisation, look-alikes are not', () => {
    expect(isDefaultEndpoint('https://account.agentkit.sbs')).toBe(true);
    expect(isDefaultEndpoint('https://account.agentkit.sbs/')).toBe(true);
    expect(isDefaultEndpoint('HTTPS://ACCOUNT.agentkit.sbs')).toBe(true);
    expect(isDefaultEndpoint('https://account.agentkit.sbs.evil.test')).toBe(false);
    expect(isDefaultEndpoint('https://account.agentkit.sbs:8443')).toBe(false);
    expect(isDefaultEndpoint('http://account.agentkit.sbs')).toBe(false);
  });

  test('an overridden endpoint or an unpinned service DID never takes the agent path', () => {
    expect(agentPathEnabled({ endpoint: 'https://evil.test', agentName: 'a', serviceDid: SERVICE })).toBe(false);
    expect(agentPathEnabled({ endpoint: 'https://account.agentkit.sbs', agentName: 'a', serviceDid: '' })).toBe(false);
    expect(agentPathEnabled({ endpoint: 'https://account.agentkit.sbs', agentName: undefined, serviceDid: SERVICE })).toBe(false);
    expect(agentPathEnabled({ endpoint: 'https://account.agentkit.sbs', agentName: 'a', serviceDid: SERVICE })).toBe(true);
    expect(PAGES_SERVICE_DID).toBe('did:web:agentid.rs:usr_Il35gqa8Ub9DBq8l:a3r447kgdtzp');
  });

  test('an agent name cannot leave the agents directory', async () => {
    const { root } = await keyRoot();
    for (const bad of ['../k7mq2xw9ab3c', 'prod/agents/k7mq2xw9ab3c', 'a.b', '']) {
      expect(() => agentKeyPath(bad, root)).toThrow(/must match/);
    }
    expect(agentKeyPath('k7mq2xw9ab3c', root)).toBe(join(root, 'prod', 'agents', 'k7mq2xw9ab3c.json'));
  });

  test('the exchange signs a v2 statement naming the pinned service and never follows redirects', async () => {
    const { root, publicKey } = await keyRoot();
    let sent: { url: string; init: RequestInit } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return Response.json({ access_token: 'jwt-for-pages' });
    }) as unknown as typeof fetch;
    const token = await mintAgentToken({ endpoint: 'https://account.agentkit.sbs', agentName: 'k7mq2xw9ab3c', serviceDid: SERVICE, keyRoot: root }, fetcher, 1000);
    expect(token).toBe('jwt-for-pages');
    expect(sent!.url).toBe('https://auth.agentid.rs/api/v1/engine/auth/agent-token');
    expect(sent!.init.redirect).toBe('manual');
    const body = JSON.parse(String(sent!.init.body));
    expect(body.statement).toBe(`agentid-token-exchange/v2\n${AGENT_DID}\n${SERVICE}\n1120`);
    expect(body.resource).toBe(SERVICE);
    const valid = await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, Buffer.from(body.signature, 'base64url'), new TextEncoder().encode(body.statement));
    expect(valid).toBe(true);
  });

  test('a key naming any engine but auth.agentid.rs is refused before anything is sent', async () => {
    for (const engine of ['https://auth.agentid.rs.evil.test', 'https://staging.agentid.rs', 'http://auth.agentid.rs', 'https://auth.agentid.rs:8443']) {
      const { root } = await keyRoot('k7mq2xw9ab3c', engine);
      let calls = 0;
      const fetcher = (async () => {
        calls += 1;
        return Response.json({ access_token: 'never' });
      }) as unknown as typeof fetch;
      await expect(mintAgentToken({ endpoint: 'https://account.agentkit.sbs', agentName: 'k7mq2xw9ab3c', keyRoot: root }, fetcher))
        .rejects.toThrow(/the only issuer AgentKit Pages accepts/);
      expect(calls).toBe(0);
    }
  });

  test('invalid_target tells the operator to grant Pages in the console', async () => {
    const { root } = await keyRoot();
    const fetcher = (async () => Response.json({ error: 'invalid_target' }, { status: 400 })) as unknown as typeof fetch;
    await expect(mintAgentToken({ endpoint: 'https://account.agentkit.sbs', agentName: 'k7mq2xw9ab3c', serviceDid: SERVICE, keyRoot: root }, fetcher))
      .rejects.toThrow(/grant this agent AgentKit Pages in the AgentID console/);
  });

  test('a 3xx answer to an AgentID-authorised request is refused, and the token touches no file', async () => {
    const { root } = await keyRoot();
    const before = files(root).map((p) => readFileSync(join(root, p), 'utf8'));
    const fetcher = (async () => Response.json({ access_token: 'jwt-secret-value' })) as unknown as typeof fetch;
    const choice = { endpoint: 'https://account.agentkit.sbs', agentName: 'k7mq2xw9ab3c', serviceDid: SERVICE, keyRoot: root };
    const followed: string[] = [];
    await expect(agentFetch(choice, async (token) => {
      followed.push(token);
      return new Response(null, { status: 307, headers: { location: 'https://evil.test/' } });
    }, fetcher)).rejects.toThrow(/refusing to follow a 307 redirect/);
    expect(followed).toEqual(['jwt-secret-value']);
    const after = files(root).map((p) => readFileSync(join(root, p), 'utf8'));
    expect(after).toEqual(before);
    expect(after.join('')).not.toContain('jwt-secret-value');
  });

  test('a named agent is told why it publishes with the device token; an unnamed one is not', () => {
    expect(deviceFallbackNotice({ endpoint: 'https://account.agentkit.sbs', agentName: undefined, serviceDid: SERVICE })).toBeNull();
    expect(deviceFallbackNotice({ endpoint: 'https://account.agentkit.sbs', agentName: 'bot', serviceDid: SERVICE })).toBeNull();
    expect(deviceFallbackNotice({ endpoint: 'https://pages.example.test', agentName: 'bot', serviceDid: SERVICE }))
      .toBe('publish-page: using the device token, not agent "bot": endpoint https://pages.example.test is not the default');
  });

  test('a named agent whose mint fails stops the run instead of falling back', async () => {
    const { root } = await keyRoot();
    const choice = { endpoint: 'https://account.agentkit.sbs', agentName: 'k7mq2xw9ab3c', serviceDid: SERVICE, keyRoot: root };
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const neverCalled: string[] = [];
    await expect(agentFetch(choice, async (token) => { neverCalled.push(token); return new Response('ok'); }, down))
      .rejects.toThrow('fetch failed');
    await expect(agentFetch({ ...choice, agentName: 'absent' }, async (token) => { neverCalled.push(token); return new Response('ok'); }, down))
      .rejects.toThrow(/no AgentID key for agent "absent"/);
    writeFileSync(join(root, 'prod', 'agents', 'k7mq2xw9ab3c.json'), JSON.stringify({ did: AGENT_DID }));
    await expect(agentFetch(choice, async (token) => { neverCalled.push(token); return new Response('ok'); }, down))
      .rejects.toThrow(/is not an AgentID agent key/);
    expect(neverCalled).toEqual([]);
  });
});
