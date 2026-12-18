import { expect, test } from 'bun:test';
import { type Cloudflare, deleteOrphans, listOrphans, orphanKeys } from '../../pages/worker/tools/orphans.ts';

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
  const { api, deleted } = fake(() => []);
  expect(await deleteOrphans(api, ['b', 'x/y'], () => {})).toEqual(['pages/b/index.html', 'pages/x/y/index.html']);
  expect(deleted).toEqual(['pages/b/index.html', 'pages/x/y/index.html']);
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
