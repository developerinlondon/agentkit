import { expect, test } from 'bun:test';
import { type Cloudflare, deleteOrphans, deleteStale, listOrphans, listStale, orphanKeys } from '../../pages/worker/tools/orphans.ts';

test('only account-page content without a row is an orphan', () => {
  const keys = [
    'pages/kept/index.html',
    'pages/gone/index.html',
    'pages/skill-test/deck/index.html',
    'pages/skill-test/index.html',
    'pages/nested/gone/index.html',
    'pages/odd-file.txt',
  ];
  expect(orphanKeys(keys, new Set(['kept', 'skill-test', 'skill-test/deck'])))
    .toEqual(['pages/gone/index.html', 'pages/nested/gone/index.html']);
});

function fake(rowsFor: (sql: string, params: string[]) => unknown[] | null, keys = ['pages/a/index.html', 'pages/b/index.html']) {
  const deleted: string[] = [];
  const paths: string[] = [];
  const api: Cloudflare = async (path, init = {}) => {
    paths.push(path);
    if (init.method === 'DELETE') {
      deleted.push(decodeURIComponent(path.split('/objects/')[1]));
      return { success: true };
    }
    if (path.includes('/d1/')) {
      const { sql, params } = JSON.parse(String(init.body));
      const rows = rowsFor(sql, params);
      return rows === null ? { success: true, result: [] } : { success: true, result: [{ results: rows }] };
    }
    return { success: true, result: keys.map((key) => ({ key })), result_info: { is_truncated: false } };
  };
  return { api, deleted, paths };
}

test('an empty or shapeless D1 answer makes listing fail, not call every page an orphan', async () => {
  await expect(listOrphans(fake(() => []).api)).rejects.toThrow('no pages at all');
  await expect(listOrphans(fake(() => null).api)).rejects.toThrow('without a result set');
});

test('a versioned object is an orphan only when its slug has no row', () => {
  const kept = `pages/kept/v/${crypto.randomUUID()}.html`;
  const gone = `pages/nested/gone/v/${crypto.randomUUID()}.html`;
  expect(orphanKeys([kept, gone], new Set(['kept']))).toEqual([gone]);
});

test('listing names only the slugs without a row', async () => {
  expect(await listOrphans(fake(() => [{ slug: 'a' }]).api)).toEqual(['pages/b/index.html']);
});

test('the R2 cursor is URL-encoded', async () => {
  let calls = 0;
  const paths: string[] = [];
  const api: Cloudflare = async (path) => {
    paths.push(path);
    if (path.includes('/d1/')) return { success: true, result: [{ results: [{ slug: 'a' }] }] };
    calls += 1;
    return calls === 1
      ? { success: true, result: [{ key: 'pages/a/index.html' }], result_info: { is_truncated: true, cursor: 'a+b/c=' } }
      : { success: true, result: [], result_info: { is_truncated: false } };
  };
  await listOrphans(api);
  expect(paths[1]).toEndWith('&cursor=a%2Bb%2Fc%3D');
});

test('delete removes exactly the named slugs once each is confirmed rowless', async () => {
  const version = `pages/b/v/${crypto.randomUUID()}.html`;
  const { api, deleted } = fake(() => [], ['pages/b/index.html', version, 'pages/b/nested/index.html', 'pages/x/y/index.html']);
  const named = ['pages/b/index.html', version, 'pages/x/y/index.html'];
  expect(await deleteOrphans(api, ['b', 'x/y'], () => {})).toEqual(named);
  expect(deleted).toEqual(named);
});

test('a named slug that has a row stops the run before anything is deleted', async () => {
  const { api, deleted } = fake((_sql, params) => (params[0] === 'kept' ? [{ 1: 1 }] : []));
  await expect(deleteOrphans(api, ['b', 'kept'], () => {})).rejects.toThrow('kept has an owner record');
  expect(deleted).toEqual([]);
});

test('a failed recheck deletes nothing', async () => {
  const { api, deleted } = fake(() => null);
  await expect(deleteOrphans(api, ['b'], () => {})).rejects.toThrow('without a result set');
  expect(deleted).toEqual([]);
});

test('delete with no slugs named does nothing', async () => {
  const { api, deleted } = fake(() => []);
  await expect(deleteOrphans(api, [], () => {})).rejects.toThrow('name the slugs');
  expect(deleted).toEqual([]);
});

test.each([['../secret'], ['pages/x/index.html'], ['UPPER'], ['a//b'], ['']])(
  'a name that is not a page slug (%p) stops the run before any check or delete',
  async (bad) => {
    const { api, deleted, paths } = fake(() => []);
    await expect(deleteOrphans(api, ['b', bad], () => {})).rejects.toThrow('not page slugs');
    expect(deleted).toEqual([]);
    expect(paths).toEqual([]);
  },
);

const OLD = '2000-01-01T00:00:00Z';
const version = () => `pages/live/v/${crypto.randomUUID()}.html`;

function bucketWith(objects: { key: string; last_modified?: string }[], rows: { slug: string; content_key: string | null }[]) {
  const deleted: string[] = [];
  const api: Cloudflare = async (path, init = {}) => {
    if (init.method === 'DELETE') {
      deleted.push(decodeURIComponent(path.split('/objects/')[1]!));
      return { success: true };
    }
    if (path.includes('/d1/')) {
      const { sql, params } = JSON.parse(String(init.body));
      const found = sql.includes('WHERE') ? rows.filter((row) => row.slug === params[0]) : rows;
      return { success: true, result: [{ results: found }] };
    }
    return { success: true, result: objects, result_info: { is_truncated: false } };
  };
  return { api, deleted };
}

test('objects a live page no longer points at are listed, recent ones left alone', async () => {
  const current = version();
  const left = version();
  const stale = [left, 'pages/live/index.html'];
  const { api, deleted } = bucketWith(
    [
      { key: current, last_modified: OLD },
      { key: left, last_modified: OLD },
      { key: 'pages/live/index.html', last_modified: OLD },
      { key: version(), last_modified: new Date().toISOString() },
      { key: version() },
      { key: 'pages/older/index.html', last_modified: OLD },
      { key: 'pages/gone/index.html', last_modified: OLD },
    ],
    [{ slug: 'live', content_key: current }, { slug: 'older', content_key: null }],
  );
  expect(await listStale(api)).toEqual(stale);
  expect(await deleteStale(api, () => {})).toEqual(stale);
  expect(deleted).toEqual(stale);
});

test('an object that becomes current before its delete is kept', async () => {
  const back = version();
  const rows = [{ slug: 'live', content_key: version() as string | null }];
  const { api, deleted } = bucketWith([{ key: back, last_modified: OLD }], rows);
  let reads = 0;
  const flipping: Cloudflare = async (path, init) => {
    if (path.includes('/d1/') && (reads += 1) > 1) rows[0]!.content_key = back;
    return api(path, init);
  };
  expect(await deleteStale(flipping, () => {})).toEqual([]);
  expect(deleted).toEqual([]);
});
