import { afterEach, expect, test } from 'bun:test';
import worker from '../../pages/worker/src/worker.js';
import { listStale } from '../../pages/worker/tools/orphans.ts';
import { carryForward, type Fetcher, prepareRollback, setPaused } from '../../pages/worker/tools/rollback.ts';
import { accountEnv, content, openDatabases, publish } from './account-harness.ts';

afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close();
});

type Setup = Awaited<ReturnType<typeof accountEnv>> & { times: Map<string, number>; clock: () => number };
type Hooks = {
  beforeUpdate?: () => unknown;
  lose?: string;
  refuseStore?: boolean;
  refuseDelete?: boolean;
  undated?: boolean;
  types?: string[];
};
const quiet = () => {};

// R2 stamps every write; the stand-in counts them instead.
async function stores(): Promise<Setup> {
  const s = await accountEnv() as Setup;
  s.times = new Map();
  let now = Date.parse('2000-01-01T00:00:00Z');
  s.clock = () => (now += 1000);
  const put = s.pages.put;
  s.pages.put = async (key, body) => {
    s.times.set(key, s.clock());
    return put(key, body);
  };
  return s;
}

// The Cloudflare APIs the tools call, answered from the Worker's own stores.
function cloudflare(s: Setup, hooks: Hooks = {}): Fetcher {
  return async (path, init = {}) => {
    if (path.includes('/d1/')) {
      const { sql, params } = JSON.parse(String(init.body));
      if (sql.startsWith('UPDATE')) await hooks.beforeUpdate?.();
      const statement = s.database.sqlite.query(sql);
      const read = sql.startsWith('SELECT');
      const results = read ? statement.all(...params) : [];
      const changes = read ? 0 : statement.run(...params).changes;
      return Response.json({ success: true, result: [{ results, meta: { changes } }] });
    }
    if (path.includes('/objects?prefix=')) {
      const prefix = new URL(`https://r2.test${path}`).searchParams.get('prefix')!;
      const result = [...s.pages.writes.keys()].filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, last_modified: hooks.undated ? undefined : new Date(s.times.get(key)!).toISOString() }));
      return Response.json({ success: true, result, result_info: { is_truncated: false } });
    }
    const key = decodeURIComponent(path.split('/objects/')[1]!);
    if (init.method === 'DELETE') {
      if (hooks.refuseDelete) return Response.json({ success: false }, { status: 500 });
      s.pages.writes.delete(key);
      return Response.json({ success: true });
    }
    if (init.method === 'PUT') {
      if (hooks.refuseStore) return Response.json({ success: false }, { status: 500 });
      hooks.types?.push(new Headers(init.headers).get('content-type') ?? '');
      s.times.set(key, s.clock());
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
// What a Worker from before content keys does on an update.
const oldWorkerUpdate = (s: Setup, slug: string, body: string) => {
  s.times.set(`pages/${slug}/index.html`, s.clock());
  s.pages.writes.set(`pages/${slug}/index.html`, { body });
};
const snapshot = (s: Setup) => [keys(s), [...s.pages.writes.keys()]];

async function published(pause = true) {
  const s = await stores();
  await put(s, 'one', 'first of one');
  await put(s, 'two', 'first of two');
  if (pause) await setPaused(cloudflare(s), true);
  return s;
}

const run = (s: Setup, hooks: Hooks = {}, confirm = true) => prepareRollback(cloudflare(s, hooks), { confirm, log: quiet });

test('nothing is moved while publishing is open', async () => {
  const s = await published(false);
  const before = snapshot(s);
  await expect(run(s)).rejects.toThrow('not paused');
  await expect(carryForward(cloudflare(s), { confirm: true, log: quiet })).rejects.toThrow('not paused');
  expect(snapshot(s)).toEqual(before);
});

test('a dry run names the pages and changes nothing', async () => {
  const s = await published(false);
  const before = snapshot(s);
  expect(await run(s, {}, false)).toEqual({ pending: ['one', 'two'], copied: [], failed: [], remaining: 2 });
  expect(snapshot(s)).toEqual(before);
});

test('every page ends up where the old Worker reads it, and the new one still serves it', async () => {
  const s = await published();
  const types: string[] = [];
  expect(await run(s, { types })).toMatchObject({ copied: ['one', 'two'], failed: [], remaining: 0 });
  expect(types).toEqual(['text/html; charset=utf-8', 'text/html; charset=utf-8']);
  expect(keys(s)).toEqual([{ slug: 'one', content_key: null }, { slug: 'two', content_key: null }]);
  expect(s.pages.writes.get('pages/one/index.html')?.body).toBe('first of one');
  expect(content(s, 'two')).toBe('first of two');
  await setPaused(cloudflare(s), false);
  expect((await put(s, 'one', 'rolled forward')).status).toBe(200);
  expect(content(s, 'one')).toBe('rolled forward');
});

test('newer content at the old key is never written over', async () => {
  const s = await published();
  oldWorkerUpdate(s, 'one', 'updated under the old Worker');
  expect(await run(s)).toMatchObject({ copied: ['two'], failed: ['one'], remaining: 1 });
  expect(s.pages.writes.get('pages/one/index.html')?.body).toBe('updated under the old Worker');
});

test('carrying it forward points the page at what the old Worker stored', async () => {
  const s = await published();
  oldWorkerUpdate(s, 'one', 'updated under the old Worker');
  expect(await listStale(async (path, init) => (await cloudflare(s)(path, init)).json())).toEqual([]);
  const dry = await carryForward(cloudflare(s), { confirm: false, log: quiet });
  expect(dry).toEqual({ newer: ['one'], carried: [] });
  expect(content(s, 'one')).toBe('first of one');
  expect(await carryForward(cloudflare(s), { confirm: true, log: quiet })).toEqual({ newer: ['one'], carried: ['one'] });
  expect(content(s, 'one')).toBe('updated under the old Worker');
  expect(content(s, 'two')).toBe('first of two');
});

test('a copy left by a run that stopped early is not mistaken for newer content', async () => {
  const s = await published();
  oldWorkerUpdate(s, 'one', 'first of one');
  expect(await run(s)).toMatchObject({ copied: ['one', 'two'], failed: [], remaining: 0 });
});

test('a page published during the copy keeps its newer content, and no copy is left behind', async () => {
  const s = await published();
  let raced = false;
  const report = await run(s, {
    beforeUpdate: async () => {
      if (raced) return;
      raced = true;
      // A publish already under way when the pause began.
      s.database.sqlite.run('DELETE FROM settings');
      await put(s, 'one', 'published meanwhile');
      await setPaused(cloudflare(s), true);
    },
  });
  expect(report).toMatchObject({ copied: ['two'], failed: ['one'], remaining: 1 });
  expect(content(s, 'one')).toBe('published meanwhile');
  expect(s.pages.writes.has('pages/one/index.html')).toBe(false);
});

test('a page another run moved back first keeps its copy', async () => {
  const s = await published();
  const report = await run(s, {
    beforeUpdate: () => s.database.sqlite.run("UPDATE pages SET content_key = NULL WHERE slug = 'one'"),
  });
  expect(report).toMatchObject({ failed: [], remaining: 0 });
  expect(s.pages.writes.get('pages/one/index.html')?.body).toBe('first of one');
});

test('a page deleted during the copy leaves nothing and is not a failure', async () => {
  const s = await published();
  const report = await run(s, {
    beforeUpdate: () => s.database.sqlite.run("DELETE FROM pages WHERE slug = 'one'"),
  });
  expect(report).toMatchObject({ failed: [], remaining: 0 });
  expect(s.pages.writes.has('pages/one/index.html')).toBe(false);
});

for (const [name, hooks] of [
  ['object cannot be read', (s: Setup) => ({ lose: keys(s)[0]!.content_key! })],
  ['copy cannot be stored', () => ({ refuseStore: true })],
] as const) {
  test(`a page whose ${name} keeps its pointer and is reported`, async () => {
    const s = await published();
    const pointer = keys(s)[0]!.content_key;
    const report = await run(s, hooks(s));
    expect(report.failed).toContain('one');
    expect(keys(s)[0]!.content_key).toBe(pointer);
    expect(s.pages.writes.has('pages/one/index.html')).toBe(false);
  });
}

test('a dry run says whether publishing is paused', async () => {
  for (const [pause, said] of [[false, 'publishing is open'], [true, 'publishing is paused']] as const) {
    const s = await published(pause);
    const lines: string[] = [];
    await prepareRollback(cloudflare(s), { confirm: false, log: (line) => lines.push(line) });
    expect(lines).toEqual([said]);
  }
});

test('the newer-content message says when carrying forward is right, and what to do otherwise', async () => {
  const s = await published();
  oldWorkerUpdate(s, 'one', 'updated');
  const lines: string[] = [];
  await prepareRollback(cloudflare(s), { confirm: true, log: (line) => lines.push(line) });
  expect(lines[0]).toContain('If an older Worker has been live since, run --carry-forward');
  expect(lines[0]).toContain('delete pages/one/index.html and run again');
});

test('an object of unknown age at the old key counts as newer', async () => {
  const s = await published();
  oldWorkerUpdate(s, 'one', 'of unknown age');
  expect(await run(s, { undated: true })).toMatchObject({ failed: ['one'] });
  expect(s.pages.writes.get('pages/one/index.html')?.body).toBe('of unknown age');
});

test('carrying forward leaves a page that was published while it ran', async () => {
  const s = await published();
  oldWorkerUpdate(s, 'one', 'older Worker words');
  const report = await carryForward(
    cloudflare(s, { beforeUpdate: () => s.database.sqlite.run("UPDATE pages SET content_key = 'pages/one/v/new.html'") }),
    { confirm: true, log: quiet },
  );
  expect(report).toEqual({ newer: ['one'], carried: [] });
  expect(keys(s)[0]!.content_key).toBe('pages/one/v/new.html');
});

test('a leftover copy that cannot be removed stops the run with an error', async () => {
  const s = await published();
  const hooks = {
    refuseDelete: true,
    beforeUpdate: () => s.database.sqlite.run("DELETE FROM pages WHERE slug = 'one'"),
  };
  await expect(run(s, hooks)).rejects.toThrow('HTTP 500');
});
