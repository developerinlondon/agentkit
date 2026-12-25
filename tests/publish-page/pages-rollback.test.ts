import { afterEach, expect, test } from 'bun:test';
import worker from '../../pages/worker/src/worker.js';
import { type Fetcher, prepareRollback } from '../../pages/worker/tools/rollback.ts';
import { accountEnv, content, openDatabases, publish } from './account-harness.ts';

afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close();
});

type Setup = Awaited<ReturnType<typeof accountEnv>>;

// The two Cloudflare APIs the tool calls, answered from the Worker's own stores.
function cloudflare(s: Setup, hooks: { beforeUpdate?: () => Promise<unknown>; lose?: string } = {}): Fetcher {
  return async (path, init = {}) => {
    if (path.includes('/d1/')) {
      const { sql, params } = JSON.parse(String(init.body));
      if (sql.startsWith('UPDATE')) await hooks.beforeUpdate?.();
      const statement = s.database.sqlite.query(sql);
      const results = sql.startsWith('UPDATE') ? [] : statement.all(...params);
      const changes = sql.startsWith('UPDATE') ? statement.run(...params).changes : 0;
      return Response.json({ success: true, result: [{ results, meta: { changes } }] });
    }
    const key = decodeURIComponent(path.split('/objects/')[1]!);
    if (init.method === 'PUT') {
      s.pages.writes.set(key, { body: new TextDecoder().decode(init.body as ArrayBuffer) });
      return Response.json({ success: true });
    }
    const object = key === hooks.lose ? undefined : s.pages.writes.get(key);
    return object ? new Response(object.body) : new Response('{"success":false}', { status: 404 });
  };
}

const keys = (s: Setup) =>
  s.database.sqlite.query('SELECT slug, content_key FROM pages ORDER BY slug').all() as
    { slug: string; content_key: string | null }[];
const put = (s: Setup, slug: string, body: string) => worker.fetch(publish('device-a', body, slug), s.env);

async function published() {
  const s = await accountEnv();
  await put(s, 'one', 'first of one');
  await put(s, 'two', 'first of two');
  return s;
}

test('a dry run names the pages and changes nothing', async () => {
  const s = await published();
  const before = [keys(s), [...s.pages.writes.keys()]];
  const report = await prepareRollback(cloudflare(s), { confirm: false, log: () => {} });
  expect(report).toEqual({ pending: ['one', 'two'], copied: [], failed: [], remaining: 2 });
  expect([keys(s), [...s.pages.writes.keys()]]).toEqual(before);
});

test('every page ends up where the old Worker reads it, and the new one still serves it', async () => {
  const s = await published();
  const report = await prepareRollback(cloudflare(s), { confirm: true, log: () => {} });
  expect(report).toMatchObject({ copied: ['one', 'two'], failed: [], remaining: 0 });
  expect(keys(s)).toEqual([{ slug: 'one', content_key: null }, { slug: 'two', content_key: null }]);
  expect(s.pages.writes.get('pages/one/index.html')?.body).toBe('first of one');
  expect(content(s, 'two')).toBe('first of two');
  await put(s, 'one', 'rolled forward');
  expect(content(s, 'one')).toBe('rolled forward');
});

test('a page published during the copy keeps its newer content and is reported', async () => {
  const s = await published();
  let raced = false;
  const api = cloudflare(s, {
    beforeUpdate: async () => {
      if (raced) return;
      raced = true;
      await put(s, 'one', 'published meanwhile');
    },
  });
  const report = await prepareRollback(api, { confirm: true, log: () => {} });
  expect(report).toMatchObject({ copied: ['two'], failed: ['one'], remaining: 1 });
  expect(content(s, 'one')).toBe('published meanwhile');
});

test('a page whose object cannot be read keeps its pointer and is reported', async () => {
  const s = await published();
  const lose = keys(s)[0]!.content_key!;
  const report = await prepareRollback(cloudflare(s, { lose }), { confirm: true, log: () => {} });
  expect(report).toMatchObject({ copied: ['two'], failed: ['one'], remaining: 1 });
  expect(keys(s)[0]!.content_key).toBe(lose);
  expect(s.pages.writes.has('pages/one/index.html')).toBe(false);
});
