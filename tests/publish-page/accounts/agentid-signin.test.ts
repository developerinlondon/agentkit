import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, accountEnv, digest, openDatabases, publish } from '../account-harness.ts';

type Setup = Awaited<ReturnType<typeof accountEnv>>;
type Userinfo = { sub: string; email?: string; email_verified?: boolean; name?: string };

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
});

function stubIssuer(setup: Setup, userinfo: Userinfo) {
  const calls: string[] = [];
  setup.env.OIDC_FETCH = async (request: RequestInfo | URL, init?: RequestInit) => {
    const incoming = new Request(request, init);
    calls.push(incoming.url);
    if (incoming.url.endsWith('/token')) return Response.json({ access_token: 'access' });
    return Response.json(userinfo);
  };
  return calls;
}

async function callback(setup: Setup, location: string, cookie?: string, iss?: string) {
  const state = new URL(location).searchParams.get('state')!;
  const url = new URL(`${ACCOUNT_URL}/auth/callback?code=code&state=${state}`);
  if (iss) url.searchParams.set('iss', iss);
  return worker.fetch(new Request(url, cookie ? { headers: { cookie } } : {}), setup.env);
}

async function signIn(setup: Setup, userinfo: Userinfo) {
  const login = await worker.fetch(new Request(`${ACCOUNT_URL}/login`), setup.env);
  stubIssuer(setup, userinfo);
  const response = await callback(setup, login.headers.get('location')!);
  const session = /agentkit_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1];
  const user = session
    ? setup.database.sqlite.query('SELECT user_id FROM sessions WHERE token_hash = ?').get(await digest(session)) as
      | { user_id: string }
      | null
    : null;
  return { response, session, userId: user?.user_id };
}

function startLink(setup: Setup, session: string, origin = ACCOUNT_URL) {
  return worker.fetch(
    new Request(`${ACCOUNT_URL}/link/legacy`, {
      method: 'POST',
      headers: { cookie: `agentkit_session=${session}`, origin },
    }),
    setup.env,
  );
}

function ownerOf(setup: Setup, slug: string) {
  return (setup.database.sqlite.query('SELECT owner_id FROM pages WHERE slug = ?').get(slug) as { owner_id: string })
    .owner_id;
}

describe('AgentID sign-in keeps existing accounts', () => {
  test('a verified AgentID email lands on the existing account and its pages', async () => {
    const setup = await accountEnv();
    expect((await worker.fetch(publish('device-a'), setup.env)).status).toBe(200);

    const first = await signIn(setup, { sub: 'usr_agentid_owner', email: 'Owner@Example.com', email_verified: true });
    expect(first.response.status).toBe(302);
    expect(first.userId).toBe('user-a');
    expect(ownerOf(setup, 'private-page')).toBe('user-a');

    setup.database.sqlite.run("UPDATE users SET email = 'renamed@example.com' WHERE id = 'user-a'");
    const again = await signIn(setup, { sub: 'usr_agentid_owner', email: 'new-address@example.com', email_verified: true });
    expect(again.userId).toBe('user-a');
  });

  test('an unverified email never links an existing account or matches its invites', async () => {
    const setup = await accountEnv();
    const result = await signIn(setup, { sub: 'usr_unverified', email: 'owner@example.com', email_verified: false });

    expect(result.response.status).toBe(302);
    expect(result.userId).toBe('usr_unverified');
    const row = setup.database.sqlite.query('SELECT email FROM users WHERE id = ?').get('usr_unverified') as {
      email: string;
    };
    expect(row.email.endsWith('@unverified.invalid')).toBe(true);
  });

  test('a missing email_verified claim counts as unverified', async () => {
    const setup = await accountEnv();
    const result = await signIn(setup, { sub: 'usr_passkey_only', email: 'other@example.com' });

    expect(result.userId).toBe('usr_passkey_only');
  });

  test('an account another AgentID subject already claimed is not taken over by email', async () => {
    const setup = await accountEnv();
    await signIn(setup, { sub: 'usr_first', email: 'owner@example.com', email_verified: true });
    const second = await signIn(setup, { sub: 'usr_second', email: 'owner@example.com', email_verified: true });

    expect(second.userId).toBe('usr_second');
    expect(second.userId).not.toBe('user-a');
  });

  test('a callback whose iss names another issuer is refused', async () => {
    const setup = await accountEnv();
    const login = await worker.fetch(new Request(`${ACCOUNT_URL}/login`), setup.env);
    stubIssuer(setup, { sub: 'usr_x', email: 'x@example.com', email_verified: true });

    const response = await callback(setup, login.headers.get('location')!, undefined, 'https://auth.assay.rs/auth');
    expect(response.status).toBe(400);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('linking a pre-AgentID account', () => {
  async function agentIdOnlyUser(setup: Setup) {
    const result = await signIn(setup, { sub: 'usr_fresh', email: 'fresh@example.com', email_verified: true });
    expect(result.userId).toBe('usr_fresh');
    return result.session!;
  }

  test('the legacy sign-in moves its pages, devices and invites to the signed-in account', async () => {
    const setup = await accountEnv();
    expect((await worker.fetch(publish('device-b', '<p>b</p>', 'legacy-page'), setup.env)).status).toBe(200);
    setup.database.sqlite.run(
      "INSERT INTO page_invites (page_slug, email, created_at) VALUES ('legacy-page', 'other@example.com', 1)",
    );
    const session = await agentIdOnlyUser(setup);

    const start = await startLink(setup, session);
    expect(start.status).toBe(303);
    const target = new URL(start.headers.get('location')!);
    expect(`${target.origin}${target.pathname}`).toBe('https://auth.assay.rs/auth/authorize');
    const calls = stubIssuer(setup, { sub: 'user-b', email: 'other@example.com', email_verified: true });
    const done = await callback(setup, target.toString(), `agentkit_session=${session}`);

    expect(done.status).toBe(303);
    expect(calls[0]).toBe('https://auth.assay.rs/auth/token');
    expect(ownerOf(setup, 'legacy-page')).toBe('usr_fresh');
    expect(setup.database.sqlite.query("SELECT user_id FROM device_tokens WHERE name = 'Other Mac'").get())
      .toEqual({ user_id: 'usr_fresh' });
    expect(setup.database.sqlite.query("SELECT 1 AS gone FROM users WHERE id = 'user-b'").get()).toBeNull();
    expect(
      setup.database.sqlite.query("SELECT email FROM page_invites WHERE page_slug = 'legacy-page' ORDER BY email").all(),
    ).toEqual([{ email: 'fresh@example.com' }, { email: 'other@example.com' }]);
    expect(setup.database.sqlite.query("SELECT user_id FROM identities WHERE provider = 'assay' AND subject = 'user-b'").get())
      .toEqual({ user_id: 'usr_fresh' });
  });

  test('a legacy account already linked to AgentID cannot be pulled into another account', async () => {
    const setup = await accountEnv();
    await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    const session = await agentIdOnlyUser(setup);

    const start = await startLink(setup, session);
    stubIssuer(setup, { sub: 'user-a', email: 'owner@example.com', email_verified: true });
    const done = await callback(setup, start.headers.get('location')!, `agentkit_session=${session}`);

    expect(done.status).toBe(409);
    expect(setup.database.sqlite.query("SELECT 1 AS kept FROM users WHERE id = 'user-a'").get()).toEqual({ kept: 1 });
  });

  test('linking completes only for the account that started it', async () => {
    const setup = await accountEnv();
    const session = await agentIdOnlyUser(setup);
    const start = await startLink(setup, session);
    stubIssuer(setup, { sub: 'user-b', email: 'other@example.com', email_verified: true });

    const done = await callback(setup, start.headers.get('location')!, 'agentkit_session=session-a');
    expect(done.status).toBe(403);
    expect(setup.database.sqlite.query("SELECT 1 AS kept FROM users WHERE id = 'user-b'").get()).toEqual({ kept: 1 });
  });

  test('a cross-origin form cannot start linking', async () => {
    const setup = await accountEnv();
    const response = await startLink(setup, 'session-a', 'https://attacker.example');
    expect(response.status).toBe(403);
  });

  test('linking is gone once the legacy issuer is unconfigured', async () => {
    const setup = await accountEnv();
    delete setup.env.LEGACY_OIDC_ISSUER;
    expect((await startLink(setup, 'session-a')).status).toBe(410);
    const dashboard = await worker.fetch(
      new Request(`${ACCOUNT_URL}/dashboard`, { headers: { cookie: 'agentkit_session=session-a' } }),
      setup.env,
    );
    expect(await dashboard.text()).not.toContain('/link/legacy');
  });
});

test('migration 0007 links every existing account to its Assay subject', () => {
  const migrationsUrl = new URL('../../../pages/worker/migrations/', import.meta.url);
  const sqlite = new Database(':memory:');
  try {
    const files = readdirSync(migrationsUrl).filter((name) => name.endsWith('.sql')).sort();
    for (const file of files.filter((name) => name < '0007')) sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));
    sqlite.run("INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_old', 'old@example.com', 'Old', 5)");
    sqlite.run(
      "INSERT INTO oauth_states (state_hash, verifier, return_to, expires_at) VALUES ('pending', 'v', '/dashboard', 9)",
    );
    for (const file of files.filter((name) => name >= '0007')) sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));

    expect(sqlite.query('SELECT provider, subject, user_id, email_verified FROM identities').all()).toEqual([
      { provider: 'assay', subject: 'usr_old', user_id: 'usr_old', email_verified: 1 },
    ]);
    expect(sqlite.query('SELECT provider FROM oauth_states').get()).toEqual({ provider: 'assay' });
  } finally {
    sqlite.close();
  }
});
