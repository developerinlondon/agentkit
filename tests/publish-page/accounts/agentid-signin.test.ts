import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import worker from '../../../pages/worker/src/worker.js';
import { provisionAgentOwner } from '../../../pages/worker/src/identities.js';
import {
  ACCOUNT_URL,
  accountEnv,
  accountPost,
  digest,
  openDatabases,
  pageAccessUrl,
  publish,
} from '../account-harness.ts';

type Setup = Awaited<ReturnType<typeof accountEnv>>;
type Userinfo = { sub: string; email?: string; email_verified?: boolean; name?: string };

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
});

function stubIssuer(setup: Setup, userinfo: Userinfo) {
  setup.env.OIDC_FETCH = async (request: RequestInfo | URL, init?: RequestInit) => {
    const incoming = new Request(request, init);
    if (incoming.url.endsWith('/token')) return Response.json({ access_token: 'access' });
    return Response.json(userinfo);
  };
}

async function signIn(setup: Setup, userinfo: Userinfo, opts: { cookie?: string | null; iss?: string } = {}) {
  const login = await worker.fetch(new Request(`${ACCOUNT_URL}/login`), setup.env);
  const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
  stubIssuer(setup, userinfo);
  const url = new URL(`${ACCOUNT_URL}/auth/callback?code=code&state=${state}`);
  if (opts.iss) url.searchParams.set('iss', opts.iss);
  const cookie = opts.cookie === undefined ? `__Host-agentkit_oauth=${state}` : opts.cookie;
  const response = await worker.fetch(new Request(url, cookie ? { headers: { cookie } } : {}), setup.env);
  const session = /agentkit_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1];
  const row = session
    ? setup.database.sqlite.query('SELECT user_id FROM sessions WHERE token_hash = ?').get(await digest(session)) as
      | { user_id: string }
      | null
    : null;
  return { login, response, userId: row?.user_id };
}

describe('AgentID sign-in keeps existing accounts', () => {
  test('a verified AgentID email lands on the existing account and its pages', async () => {
    const setup = await accountEnv();
    expect((await worker.fetch(publish('device-a'), setup.env)).status).toBe(200);

    const first = await signIn(setup, { sub: 'usr_owner', email: 'Owner@Example.com', email_verified: true });
    expect(first.response.status).toBe(302);
    expect(first.userId).toBe('user-a');
    expect(first.login.headers.get('set-cookie')).toContain('__Host-agentkit_oauth=');
    expect(first.login.headers.get('set-cookie')).toContain('Path=/; HttpOnly; Secure');
  });

  test('a linked subject follows its new verified email, so the old address stops matching invites', async () => {
    const setup = await accountEnv();
    await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    const again = await signIn(setup, { sub: 'usr_owner', email: 'moved@example.com', email_verified: true });

    expect(again.userId).toBe('user-a');
    expect(setup.database.sqlite.query("SELECT email FROM users WHERE id = 'user-a'").get())
      .toEqual({ email: 'moved@example.com' });
  });

  test('an email change that collides with another account keeps the old email and still signs in', async () => {
    const setup = await accountEnv();
    await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    const again = await signIn(setup, { sub: 'usr_owner', email: 'OTHER@example.com', email_verified: true });

    expect(again.response.status).toBe(302);
    expect(again.userId).toBe('user-a');
    expect(setup.database.sqlite.query("SELECT email FROM users WHERE id = 'user-a'").get())
      .toEqual({ email: 'owner@example.com' });
  });

  test('a Unicode look-alike email never lands on the ASCII account', async () => {
    const setup = await accountEnv();
    setup.database.sqlite.run("UPDATE users SET email = 'kelly@example.com' WHERE id = 'user-b'");
    const result = await signIn(setup, { sub: 'usr_kelvin', email: '\u212Aelly@example.com', email_verified: true });

    expect(result.userId).not.toBe('user-b');
  });

  test('a callback that lost the race to its own twin still signs the same person in', async () => {
    const setup = await accountEnv();
    setup.database.sqlite.run(
      "INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_twin', 'twin@example.com', 'Twin', 1)",
    );
    const result = await signIn(setup, { sub: 'usr_twin', email: 'twin@example.com', email_verified: true });

    expect(result.userId).toBe('usr_twin');
    expect(setup.database.sqlite.query("SELECT COUNT(*) AS n FROM identities WHERE subject = 'usr_twin'").get())
      .toEqual({ n: 1 });
  });

  test('every link is audited', async () => {
    const setup = await accountEnv();
    await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    await signIn(setup, { sub: 'usr_new', email: 'new@example.com', email_verified: true });

    expect(setup.database.sqlite.query('SELECT subject, user_id, how FROM identity_audit ORDER BY rowid').all()).toEqual([
      { subject: 'usr_owner', user_id: 'user-a', how: 'verified_email' },
      { subject: 'usr_new', user_id: 'usr_new', how: 'new_account' },
    ]);
  });

  test('a missing email_verified claim is refused and creates nothing', async () => {
    const setup = await accountEnv();
    const counts = () =>
      ['users', 'identities', 'sessions'].map((table) =>
        (setup.database.sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
      );
    const before = counts();
    for (const email_verified of [undefined, false]) {
      const result = await signIn(setup, { sub: 'usr_passkey_only', email: 'fresh@example.com', email_verified });
      expect(result.response.status).toBe(403);
    }
    expect(counts()).toEqual(before);
  });

  test('an account another AgentID subject already claimed is not taken over by email', async () => {
    const setup = await accountEnv();
    await signIn(setup, { sub: 'usr_first', email: 'owner@example.com', email_verified: true });
    const second = await signIn(setup, { sub: 'usr_second', email: 'owner@example.com', email_verified: true });

    expect(second.response.status).toBe(409);
    expect(second.userId).toBeUndefined();
  });

  test('a new verified person gets a new account keyed by their AgentID subject', async () => {
    const setup = await accountEnv();
    const result = await signIn(setup, { sub: 'usr_new', email: 'New@Example.com', email_verified: true });

    expect(result.userId).toBe('usr_new');
    expect(setup.database.sqlite.query("SELECT email FROM users WHERE id = 'usr_new'").get())
      .toEqual({ email: 'new@example.com' });
  });
});

// Runs `competitor` the first time the worker prepares SQL starting with
// `prefix`, which is where a concurrent callback would interleave.
function raceBefore(setup: Setup, prefix: string, competitor: string) {
  const binding = setup.env.DB;
  const prepare = binding.prepare.bind(binding);
  let fired = false;
  setup.env.DB = {
    ...binding,
    prepare(sql: string) {
      if (!fired && sql.trimStart().startsWith(prefix)) {
        fired = true;
        setup.database.sqlite.run(competitor);
      }
      return prepare(sql);
    },
  };
}

describe('concurrent first sign-ins', () => {
  test('two subjects racing on one new email: the loser gets a 409, not a 500', async () => {
    const setup = await accountEnv();
    raceBefore(
      setup,
      'INSERT INTO users',
      "INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_winner', 'race@example.com', 'W', 1)",
    );
    const loser = await signIn(setup, { sub: 'usr_loser', email: 'race@example.com', email_verified: true });

    expect(loser.response.status).toBe(409);
    expect(setup.database.sqlite.query("SELECT 1 AS x FROM users WHERE id = 'usr_loser'").get()).toBeNull();
  });

  test('two subjects racing to link one existing account: only one identity lands', async () => {
    const setup = await accountEnv();
    raceBefore(
      setup,
      'INSERT INTO identities',
      `INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at)
       VALUES ('agentid', 'usr_winner', 'user-a', 'owner@example.com', 1, 1)`,
    );
    const loser = await signIn(setup, { sub: 'usr_loser', email: 'owner@example.com', email_verified: true });

    expect(loser.response.status).toBe(409);
    expect(setup.database.sqlite.query(
      "SELECT subject FROM identities WHERE user_id = 'user-a' AND provider = 'agentid'",
    ).all()).toEqual([{ subject: 'usr_winner' }]);
  });

  test('the database itself refuses a second AgentID identity on one account', async () => {
    const setup = await accountEnv();
    setup.database.sqlite.run(
      "INSERT INTO identities (provider, subject, user_id, linked_at) VALUES ('agentid', 'usr_one', 'user-a', 1)",
    );
    expect(() =>
      setup.database.sqlite.run(
        "INSERT INTO identities (provider, subject, user_id, linked_at) VALUES ('agentid', 'usr_two', 'user-a', 1)",
      )
    ).toThrow();
  });
});

describe('the callback belongs to the browser that started it', () => {
  test('a callback without the state cookie signs nobody in', async () => {
    const setup = await accountEnv();
    const result = await signIn(setup, { sub: 'usr_x', email: 'x@example.com', email_verified: true }, {
      cookie: null,
    });
    expect(result.response.status).toBe(400);
    expect(result.userId).toBeUndefined();
  });

  test('a callback carrying another sign-in state cookie is refused', async () => {
    const setup = await accountEnv();
    const result = await signIn(setup, { sub: 'usr_x', email: 'x@example.com', email_verified: true }, {
      cookie: '__Host-agentkit_oauth=someone-else',
    });
    expect(result.response.status).toBe(400);
  });

  test('a callback whose iss names another issuer is refused', async () => {
    const setup = await accountEnv();
    const result = await signIn(setup, { sub: 'usr_x', email: 'x@example.com', email_verified: true }, {
      iss: 'https://auth.assay.rs/auth',
    });
    expect(result.response.status).toBe(400);
    expect(result.userId).toBeUndefined();
  });
});

describe('one invite predicate for grant and revoke', () => {
  test('a Unicode look-alike of an invited address grants nothing', async () => {
    const setup = await accountEnv();
    expect((await worker.fetch(publish('device-a'), setup.env)).status).toBe(200);
    const invited = await worker.fetch(
      accountPost(`${ACCOUNT_URL}/api/pages/private-page/invites`, { email: '\u212Aelly@example.com' }),
      setup.env,
    );
    expect(invited.status).toBe(200);
    setup.database.sqlite.run("UPDATE users SET email = 'kelly@example.com' WHERE id = 'user-b'");

    const access = await pageAccessUrl(setup, 'private-page', 'session-b');
    expect(access.response.status).not.toBe(302);
  });

  test('revoking an invite kills the pass of an AgentID-linked user in the same request', async () => {
    const setup = await accountEnv();
    expect((await worker.fetch(publish('device-a'), setup.env)).status).toBe(200);
    await signIn(setup, { sub: 'usr_other', email: 'other@example.com', email_verified: true });
    await worker.fetch(
      accountPost(`${ACCOUNT_URL}/api/pages/private-page/invites`, { email: 'other@example.com' }),
      setup.env,
    );
    expect((await pageAccessUrl(setup, 'private-page', 'session-b')).response.status).toBe(302);

    await worker.fetch(
      accountPost(`${ACCOUNT_URL}/api/pages/private-page/invites/remove`, { email: 'other@example.com' }),
      setup.env,
    );
    expect(setup.database.sqlite.query("SELECT COUNT(*) AS n FROM page_access_tokens WHERE user_id = 'user-b'").get())
      .toEqual({ n: 0 });
  });

  test('revoking an invite kills the pass of a user whose stored email has capitals', async () => {
    const setup = await accountEnv();
    expect((await worker.fetch(publish('device-a'), setup.env)).status).toBe(200);
    setup.database.sqlite.run("UPDATE users SET email = 'Other@Example.com' WHERE id = 'user-b'");
    await worker.fetch(
      accountPost(`${ACCOUNT_URL}/api/pages/private-page/invites`, { email: 'other@example.com' }),
      setup.env,
    );
    const access = await pageAccessUrl(setup, 'private-page', 'session-b');
    expect(access.response.status).toBe(302);

    const removed = await worker.fetch(
      new Request(`${ACCOUNT_URL}/api/pages/private-page/invites/remove`, {
        method: 'POST',
        headers: { cookie: 'agentkit_session=session-a', origin: ACCOUNT_URL, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'other@example.com' }),
      }),
      setup.env,
    );
    expect(removed.status).toBeLessThan(400);
    expect(setup.database.sqlite.query("SELECT COUNT(*) AS n FROM page_access_tokens WHERE user_id = 'user-b'").get())
      .toEqual({ n: 0 });
    expect((await worker.fetch(new Request(access.location!), setup.env)).status).not.toBe(200);
  });
});

test('migration 0007 links every account and leaves every child row in place', () => {
  const migrationsUrl = new URL('../../../pages/worker/migrations/', import.meta.url);
  const sqlite = new Database(':memory:');
  sqlite.run('PRAGMA foreign_keys = ON');
  try {
    const files = readdirSync(migrationsUrl).filter((name) => name.endsWith('.sql')).sort();
    for (const file of files.filter((name) => name < '0007')) sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));
    sqlite.run(`
      INSERT INTO users (id, email, display_name, created_at) VALUES ('usr_old', 'old@example.com', 'Old', 5);
      INSERT INTO pages (slug, owner_id, created_at, updated_at, share_enabled, share_generation)
        VALUES ('kept', 'usr_old', 1, 1, 1, 2);
      INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ('s', 'usr_old', 9, 1);
      INSERT INTO device_tokens (token_hash, user_id, name, created_at) VALUES ('d', 'usr_old', 'Mac', 1);
      INSERT INTO page_invites (page_slug, email, created_at) VALUES ('kept', 'guest@example.com', 1);
      INSERT INTO page_access_tokens (token_hash, page_slug, user_id, expires_at, created_at)
        VALUES ('a', 'kept', 'usr_old', 9, 1);
      INSERT INTO page_manage_tokens (token_hash, page_slug, user_id, expires_at, created_at)
        VALUES ('m', 'kept', 'usr_old', 9, 1);
    `);
    const counts = () =>
      ['users', 'pages', 'sessions', 'device_tokens', 'page_invites', 'page_access_tokens', 'page_manage_tokens'].map((table) =>
        (sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
      );
    const before = counts();
    for (const file of files.filter((name) => name >= '0007')) sqlite.run(readFileSync(new URL(file, migrationsUrl), 'utf8'));

    expect(counts()).toEqual(before);
    expect(sqlite.query("SELECT share_enabled, share_generation FROM pages WHERE slug = 'kept'").get())
      .toEqual({ share_enabled: 1, share_generation: 2 });
    expect(sqlite.query('SELECT provider, subject, user_id, email_verified FROM identities').all()).toEqual([
      { provider: 'assay', subject: 'usr_old', user_id: 'usr_old', email_verified: 1 },
    ]);
  } finally {
    sqlite.close();
  }
});

describe('an account an agent token created first', () => {
  async function agentProvisioned(setup: Setup, subject: string) {
    expect(await provisionAgentOwner(setup.env, subject)).toBe(true);
    setup.database.sqlite.run(
      `INSERT INTO pages (slug, owner_id, created_at, updated_at, publisher_did) VALUES ('agent-page', ?, 1, 1, ?)`,
      [subject, `did:web:agentid.rs:${subject}:k7mq2xw9ab3c`],
    );
    setup.database.sqlite.run(
      `INSERT INTO page_audit (at, account_id, slug, actor, via, action, outcome) VALUES (1, ?, 'agent-page', 'did', 'agentid', 'publish', 'ok')`,
      [subject],
    );
  }
  const query = (setup: Setup, sql: string, ...args: string[]) => setup.database.sqlite.query(sql).all(...args);

  test('folds into the account holding the verified email, pages and all', async () => {
    const setup = await accountEnv();
    await agentProvisioned(setup, 'usr_owner');

    const first = await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    expect(first.response.status).toBe(302);
    expect(first.userId).toBe('user-a');
    expect(query(setup, "SELECT owner_id FROM pages WHERE slug = 'agent-page'")).toEqual([{ owner_id: 'user-a' }]);
    expect(query(setup, "SELECT account_id FROM page_audit WHERE slug = 'agent-page'")).toEqual([{ account_id: 'user-a' }]);
    expect(query(setup, "SELECT id FROM users WHERE id = 'usr_owner'")).toEqual([]);
    expect(query(setup, "SELECT user_id, email_verified FROM identities WHERE provider = 'agentid' AND subject = 'usr_owner'"))
      .toEqual([{ user_id: 'user-a', email_verified: 1 }]);
    expect(query(setup, "SELECT how FROM identity_audit WHERE subject = 'usr_owner' ORDER BY at, how"))
      .toEqual([{ how: 'agent_token' }, { how: 'folded_agent_account' }]);
  });

  test('becomes a normal account with the real email when no account holds it', async () => {
    const setup = await accountEnv();
    await agentProvisioned(setup, 'usr_fresh');

    const first = await signIn(setup, { sub: 'usr_fresh', email: 'fresh@example.com', email_verified: true, name: 'Fresh' });
    expect(first.userId).toBe('usr_fresh');
    expect(query(setup, "SELECT email, display_name FROM users WHERE id = 'usr_fresh'"))
      .toEqual([{ email: 'fresh@example.com', display_name: 'Fresh' }]);
    expect(query(setup, "SELECT email, email_verified FROM identities WHERE provider = 'agentid' AND subject = 'usr_fresh'"))
      .toEqual([{ email: 'fresh@example.com', email_verified: 1 }]);

    const again = await signIn(setup, { sub: 'usr_fresh', email: 'owner@example.com', email_verified: true });
    expect(again.userId).toBe('usr_fresh');
    expect(query(setup, "SELECT owner_id FROM pages WHERE slug = 'agent-page'")).toEqual([{ owner_id: 'usr_fresh' }]);
  });

  test('is never matched by another sign-in through its placeholder email', async () => {
    const setup = await accountEnv();
    await agentProvisioned(setup, 'usr_fresh');

    const other = await signIn(setup, { sub: 'usr_intruder', email: 'usr_fresh@agentid.invalid', email_verified: true });
    expect(other.userId).not.toBe('usr_fresh');
    expect(query(setup, "SELECT owner_id FROM pages WHERE slug = 'agent-page'")).toEqual([{ owner_id: 'usr_fresh' }]);
  });
  test('an email holder already linked to another AgentID subject goes to an operator, as a plain sign-in does', async () => {
    const setup = await accountEnv();
    setup.database.sqlite.run(
      "INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at) VALUES ('agentid', 'usr_other', 'user-a', 'owner@example.com', 1, 0)",
    );
    await agentProvisioned(setup, 'usr_owner');

    const first = await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    expect(first.response.status).toBe(409);
    expect(query(setup, "SELECT owner_id FROM pages WHERE slug = 'agent-page'")).toEqual([{ owner_id: 'usr_owner' }]);
  });

  test('an agent provisioning the subject mid-callback still lands the owner on their real account', async () => {
    const setup = await accountEnv();
    const database = setup.env.DB;
    let raced = false;
    setup.env.DB = new Proxy(database, {
      get(target, key) {
        if (key !== 'prepare') return Reflect.get(target, key);
        return (sql: string) => {
          if (raced || !sql.includes('VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING')) return target.prepare(sql);
          raced = true;
          return {
            bind: (...args: unknown[]) => ({
              run: async () => {
                await provisionAgentOwner({ ...setup.env, DB: database }, 'usr_owner');
                return target.prepare(sql).bind(...args).run();
              },
            }),
          };
        };
      },
    });

    const first = await signIn(setup, { sub: 'usr_owner', email: 'owner@example.com', email_verified: true });
    expect(raced).toBe(true);
    expect(first.userId).toBe('user-a');
    expect(query(setup, "SELECT id FROM users WHERE id = 'usr_owner'")).toEqual([]);
  });

  test('an identity linked elsewhere leaves no orphan placeholder account behind', async () => {
    const setup = await accountEnv();
    setup.database.sqlite.run(
      "INSERT INTO identities (provider, subject, user_id, email, email_verified, linked_at) VALUES ('agentid', 'usr_owner', 'user-a', 'owner@example.com', 1, 0)",
    );
    expect(await provisionAgentOwner(setup.env, 'usr_owner')).toBe(false);
    expect(query(setup, "SELECT id FROM users WHERE id = 'usr_owner'")).toEqual([]);
  });

  test('subjects differing only in case get separate accounts', async () => {
    const setup = await accountEnv();
    expect(await provisionAgentOwner(setup.env, 'usr_aB')).toBe(true);
    expect(await provisionAgentOwner(setup.env, 'usr_Ab')).toBe(true);
  });
});
