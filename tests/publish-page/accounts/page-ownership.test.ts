import { describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, accountPost, pageAccessUrl, PAGES_URL, publish } from '../account-harness.ts';
import {
  agentDid,
  linkOrg,
  MATE,
  ORG,
  rows,
  type Setup,
  setup,
  tool,
  useCoreKeys,
  view,
} from './core-mcp-harness.ts';

useCoreKeys();

const api = (s: Setup, method: string, path: string, body?: unknown, token = 'device-a') =>
  worker.fetch(
    new Request(`${ACCOUNT_URL}/api/pages/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    s.env,
  );
const shareLink = async (s: Setup, slug: string) =>
  (await (await api(s, 'POST', `${slug}/share`, { enabled: true })).json() as { url: string }).url;
const generations = (s: Setup) =>
  rows(s, 'SELECT share_generation AS n FROM pages ORDER BY slug').map((row) => row.n as number);

describe('a share link never outlives the page it was made for', () => {
  test('every way of creating a page starts its links somewhere new', async () => {
    const s = await setup();
    await worker.fetch(publish('device-a', '<h1>x</h1>', 'by-device'), s.env);
    await tool(s, 'publish_page', { html: '<h1>x</h1>', slug: 'by-core' });
    await tool(s, 'publish_page', { html: '<h1>x</h1>', slug: 'by-core-two' });
    const started = generations(s);
    expect(new Set(started).size).toBe(3);
    for (const n of started) expect(Number.isSafeInteger(n) && n > 1000).toBe(true);
  });

  test('a link to a deleted page does not open the next page at that slug', async () => {
    const s = await setup();
    await worker.fetch(publish('device-a', 'first', 'q4-report'), s.env);
    const old = await shareLink(s, 'q4-report');
    expect((await view(s, old)).status).toBe(200);
    await api(s, 'DELETE', 'q4-report');
    await worker.fetch(publish('device-a', 'second', 'q4-report'), s.env);
    const fresh = await shareLink(s, 'q4-report');
    expect(fresh).not.toBe(old);
    expect((await view(s, old)).status).toBe(302);
    expect((await view(s, fresh)).status).toBe(200);
  });

  test('a link made for a page that already existed keeps working', async () => {
    const s = await setup();
    s.database.sqlite.run(
      `INSERT INTO pages (slug, owner_id, created_at, updated_at) VALUES ('older', 'user-a', 1, 1)`,
    );
    s.pages.writes.set('pages/older/index.html', { body: 'older' });
    const link = await shareLink(s, 'older');
    expect(rows(s, 'SELECT share_generation AS n FROM pages')).toEqual([{ n: 1 }]);
    await worker.fetch(publish('device-a', 'updated', 'older'), s.env);
    expect(await (await view(s, link)).text()).toBe('updated');
  });
});

// Runs `act` as the first statement matching `pattern` is prepared: after the
// request's ownership check, before the write that relies on it.
function meanwhile(s: Setup, pattern: RegExp, act: () => void) {
  const database = s.env.DB;
  const prepare = database.prepare.bind(database);
  let fired = false;
  database.prepare = (sql: string) => {
    if (!fired && pattern.test(sql)) {
      fired = true;
      act();
    }
    return prepare(sql);
  };
  return () => fired;
}

const state = (s: Setup) =>
  rows(s, 'SELECT owner_id, publisher_did, share_enabled, share_generation FROM pages WHERE slug = ?', 'p');
const handTo = (s: Setup, owner: string, publisher: string | null) => () => {
  s.database.sqlite.run('UPDATE pages SET owner_id = ?, publisher_did = ? WHERE slug = ?', [owner, publisher, 'p']);
};
const SHARE_WRITE = /UPDATE pages SET\s+share_/;

async function ownPage(s: Setup, shared = false) {
  await worker.fetch(publish('device-a', 'mine', 'p'), s.env);
  if (shared) await shareLink(s, 'p');
}

async function manageToken(s: Setup) {
  const { location } = await pageAccessUrl(s, 'p');
  return new URL(location!).searchParams.get('manage')!;
}

const shareWrites: [string, boolean, (s: Setup) => Promise<() => Promise<Response>>][] = [
  ['a device turning it on', false, async (s) => () => api(s, 'POST', 'p/share', { enabled: true })],
  ['a device turning it off', true, async (s) => () => api(s, 'POST', 'p/share', { enabled: false })],
  ['the dashboard', false, async (s) => () =>
    worker.fetch(accountPost(`${ACCOUNT_URL}/api/pages/p/share`, { enabled: true }), s.env)],
  ...(['enable', 'rotate', 'off'] as const).map((action) =>
    [`the share menu: ${action}`, action !== 'enable', async (s: Setup) => {
      const manage = await manageToken(s);
      return () =>
        worker.fetch(
          new Request(`${PAGES_URL}/api/pages/p/share`, {
            method: 'POST',
            headers: { origin: PAGES_URL, authorization: `Bearer ${manage}`, 'content-type': 'application/json' },
            body: JSON.stringify({ action }),
          }),
          s.env,
        );
    }] as [string, boolean, (s: Setup) => Promise<() => Promise<Response>>]
  ),
];

describe('a write lands only on the page whose ownership was checked', () => {
  for (const [name, shared, prepare] of shareWrites) {
    test(`sharing, ${name}: the page changed owner meanwhile`, async () => {
      const s = await setup();
      await ownPage(s, shared);
      const send = await prepare(s);
      let after: unknown;
      const fired = meanwhile(s, SHARE_WRITE, () => {
        handTo(s, 'user-b', null)();
        after = state(s);
      });
      expect((await send()).status).toBe(404);
      expect(fired()).toBe(true);
      expect(state(s)).toEqual(after as Record<string, unknown>[]);
    });
  }

  for (const enabled of [true, false]) {
    test(`sharing by an agent (enabled ${enabled}): the page changed publisher meanwhile`, async () => {
      const s = await setup();
      await tool(s, 'publish_page', { html: 'mine', slug: 'p', share: !enabled });
      let after: unknown;
      meanwhile(s, SHARE_WRITE, () => {
        handTo(s, `neutroncore-org:${ORG}`, MATE)();
        after = state(s);
      });
      expect(await tool(s, 'share_page', { slug: 'p', enabled })).toMatchObject({ ok: false });
      expect(state(s)).toEqual(after as Record<string, unknown>[]);
    });
  }

  test('publish with share: the page changed publisher meanwhile', async () => {
    const s = await setup();
    meanwhile(s, SHARE_WRITE, handTo(s, 'user-b', agentDid('org_beta')));
    const result = await tool(s, 'publish_page', { html: 'mine', slug: 'p', share: true });
    expect(result.share_error).toBeDefined();
    expect(state(s)).toMatchObject([{ owner_id: 'user-b', share_enabled: 0 }]);
  });

  test('a device delete: the row changed owner meanwhile', async () => {
    const s = await setup();
    await ownPage(s);
    meanwhile(s, /DELETE FROM pages|INTO released_slugs/, handTo(s, 'user-b', null));
    await api(s, 'DELETE', 'p');
    expect(state(s)).toMatchObject([{ owner_id: 'user-b' }]);
    expect(rows(s, 'SELECT slug FROM released_slugs')).toEqual([]);
  });

  test('an agent delete: the row changed publisher meanwhile', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    await tool(s, 'publish_page', { html: 'mine', slug: 'p' });
    meanwhile(s, /DELETE FROM pages|INTO released_slugs/, handTo(s, 'user-a', MATE));
    await tool(s, 'delete_page', { slug: 'p' });
    expect(state(s)).toMatchObject([{ publisher_did: MATE }]);
    expect(rows(s, 'SELECT slug FROM released_slugs')).toEqual([]);
  });
});

describe('a deleted slug stays with the account that had it', () => {
  async function released(s: Setup) {
    await tool(s, 'publish_page', { html: 'first', slug: 'p' });
    expect(await tool(s, 'delete_page', { slug: 'p' })).toMatchObject({ ok: true });
  }

  test('no other account, device or organisation, can take it', async () => {
    const s = await setup();
    await released(s);
    const other = await worker.fetch(publish('device-b', 'theirs', 'p'), s.env);
    expect(other.status).toBe(403);
    const users = rows(s, 'SELECT id FROM users').length;
    expect(await tool(s, 'publish_page', { html: 'theirs', slug: 'p' }, agentDid('org_beta')))
      .toMatchObject({ ok: false, error: 'slug_taken' });
    expect(rows(s, 'SELECT id FROM users').length).toBe(users);
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
    expect(s.pages.writes.has('pages/p/index.html')).toBe(false);
  });

  test('the check is part of the insert, not only asked beforehand', async () => {
    const s = await setup();
    meanwhile(s, /INSERT INTO pages/, () => {
      s.database.sqlite.run('INSERT INTO released_slugs (slug, owner_id) VALUES (?, ?)', ['p', 'user-b']);
    });
    expect((await worker.fetch(publish('device-a', 'x', 'p'), s.env)).status).toBe(403);
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
  });

  test('its own account can publish it again, and delete it again', async () => {
    const s = await setup();
    await released(s);
    expect(await tool(s, 'publish_page', { html: 'second', slug: 'p' }, MATE)).toMatchObject({ ok: true });
    expect(await tool(s, 'delete_page', { slug: 'p' }, MATE)).toMatchObject({ ok: true });
    expect(rows(s, 'SELECT owner_id FROM released_slugs')).toEqual([{ owner_id: `neutroncore-org:${ORG}` }]);
  });

  test('a device owner keeps theirs the same way', async () => {
    const s = await setup();
    await ownPage(s);
    await api(s, 'DELETE', 'p');
    expect((await worker.fetch(publish('device-b', 'theirs', 'p'), s.env)).status).toBe(403);
    expect((await worker.fetch(publish('device-a', 'again', 'p'), s.env)).status).toBe(200);
  });
});

const storageDown = (s: Setup) => {
  const put = s.pages.put;
  s.pages.put = async () => {
    throw new Error('storage down');
  };
  return () => {
    s.pages.put = put;
  };
};

describe('a failure part way leaves nothing stuck', () => {
  test('a row whose content never arrived can be deleted by its agent', async () => {
    const s = await setup();
    const restore = storageDown(s);
    await expect(tool(s, 'publish_page', { html: 'x', slug: 'p' })).rejects.toThrow('storage down');
    restore();
    expect(await tool(s, 'delete_page', { slug: 'p' })).toEqual({ ok: true, deleted: 'p' });
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
  });

  test('a slug with no row is still not found', async () => {
    const s = await setup();
    expect((await api(s, 'DELETE', 'never')).status).toBe(404);
    expect(await tool(s, 'delete_page', { slug: 'never' })).toMatchObject({ ok: false, error: 'not_found' });
    expect(rows(s, 'SELECT slug FROM released_slugs')).toEqual([]);
  });

  const rival = (s: Setup, owner: string, publisher: string | null) => () => {
    s.database.sqlite.run(
      'INSERT INTO pages (slug, owner_id, publisher_did, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
      ['p', owner, publisher],
    );
  };

  test('losing a new slug to a colleague is a readable refusal, to another account a 403', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    meanwhile(s, /INSERT INTO pages/, rival(s, 'user-a', MATE));
    expect(await tool(s, 'publish_page', { html: 'x', slug: 'p' })).toMatchObject({ ok: false, error: 'slug_taken' });
    expect(state(s)).toMatchObject([{ publisher_did: MATE }]);
    const other = await setup();
    meanwhile(other, /INSERT INTO pages/, rival(other, 'user-b', null));
    expect((await worker.fetch(publish('device-a', 'x', 'p'), other.env)).status).toBe(403);
    expect(other.pages.writes.has('pages/p/index.html')).toBe(false);
  });

  test('losing a new slug to yourself publishes as an update', async () => {
    const s = await setup();
    meanwhile(s, /INSERT INTO pages/, rival(s, 'user-a', null));
    expect((await worker.fetch(publish('device-a', 'x', 'p'), s.env)).status).toBe(200);
    expect(s.pages.writes.get('pages/p/index.html')?.body).toBe('x');
  });

  test('an audit entry that cannot be written does not fail a finished action', async () => {
    const s = await setup();
    s.database.sqlite.run(`CREATE TRIGGER deaf BEFORE INSERT ON page_audit BEGIN SELECT RAISE(ABORT, 'deaf'); END`);
    expect(await tool(s, 'publish_page', { html: 'x', slug: 'p', share: true })).toMatchObject({ ok: true, shared: true });
    expect(await tool(s, 'share_page', { slug: 'p', enabled: false })).toMatchObject({ ok: true, shared: false });
    expect(await tool(s, 'delete_page', { slug: 'p' })).toMatchObject({ ok: true });
  });
});

describe('an account reserves at most 1000 slugs', () => {
  async function deletedWith(held: number) {
    const s = await setup();
    const insert = s.database.sqlite.query('INSERT INTO released_slugs (slug, owner_id) VALUES (?, ?)');
    for (let index = 0; index < held; index += 1) insert.run(`held-${index}`, 'user-a');
    await ownPage(s);
    expect((await api(s, 'DELETE', 'p')).status).toBe(200);
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
    return s;
  }
  const taken = async (s: Setup) => (await worker.fetch(publish('device-b', 'theirs', 'p'), s.env)).status;

  test('the thousandth is still reserved', async () => {
    expect(await taken(await deletedWith(999))).toBe(403);
  });

  test('past that the page is deleted and its slug is free again', async () => {
    expect(await taken(await deletedWith(1000))).toBe(200);
  });

  test('another account at the cap does not use up this one', async () => {
    const s = await setup();
    const insert = s.database.sqlite.query('INSERT INTO released_slugs (slug, owner_id) VALUES (?, ?)');
    for (let index = 0; index < 1000; index += 1) insert.run(`held-${index}`, 'user-b');
    await ownPage(s);
    await api(s, 'DELETE', 'p');
    expect(await taken(s)).toBe(403);
  });

  test('the count is read through the owner index', async () => {
    const s = await setup();
    const plan = rows(s, 'EXPLAIN QUERY PLAN SELECT COUNT(*) FROM released_slugs WHERE owner_id = ?', 'user-a');
    expect(JSON.stringify(plan)).toContain('released_slugs_owner');
  });
});

describe('turning a link off', () => {
  test('is recorded as unshare, and stays possible when agents may no longer share', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: 'x', slug: 'p', share: true });
    s.database.sqlite.run('UPDATE users SET agents_may_share = 0');
    expect(await tool(s, 'share_page', { slug: 'p', enabled: true })).toMatchObject({ ok: false, error: 'sharing_off' });
    expect(await tool(s, 'share_page', { slug: 'p', enabled: false })).toMatchObject({ ok: true, shared: false });
    expect(rows(s, "SELECT action FROM page_audit WHERE outcome = 'ok' ORDER BY rowid").map((row) => row.action))
      .toEqual(['publish', 'share', 'unshare']);
  });
});
