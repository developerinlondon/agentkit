import { afterEach, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, accountEnv, openDatabases, PAGES_URL, publish } from '../account-harness.ts';

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
});

test('a page whose row is gone is never served, even with its content still stored', async () => {
  const setup = await accountEnv();
  expect((await worker.fetch(publish('device-a', '<h1>secret</h1>'), setup.env)).status).toBe(200);
  setup.database.sqlite.run("DELETE FROM pages WHERE slug = 'private-page'");

  const response = await worker.fetch(new Request(`${PAGES_URL}/private-page`), setup.env);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain('secret');
});

test('content without a row is never served, examples included', async () => {
  const setup = await accountEnv();
  setup.pages.writes.set('pages/0f50a9187f053ad1a416/index.html', { body: '<h1>internal</h1>' });

  const response = await worker.fetch(new Request(`${PAGES_URL}/0f50a9187f053ad1a416`), setup.env);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain('internal');
});

test.each(['skill-test', 'design/agentkit-pages', '0f50a9187f053ad1a416'])(
  'content without a row is not served and cannot be claimed: %s',
  async (slug) => {
    const setup = await accountEnv();
    setup.pages.writes.set(`pages/${slug}/index.html`, { body: '<h1>original</h1>' });
    expect((await worker.fetch(new Request(`${PAGES_URL}/${slug}`), setup.env)).status).toBe(404);
    const takeover = await worker.fetch(publish('device-a', '<h1>replaced</h1>', slug), setup.env);
    expect(takeover.status).toBe(403);
    expect(setup.pages.writes.get(`pages/${slug}/index.html`)?.body).toBe('<h1>original</h1>');
    expect(setup.database.sqlite.query('SELECT COUNT(*) AS n FROM pages WHERE slug = ?').get(slug)).toEqual({ n: 0 });
  },
);

test('a delete whose content survives keeps the row and reports failure', async () => {
  const setup = await accountEnv();
  expect((await worker.fetch(publish('device-a', '<h1>secret</h1>'), setup.env)).status).toBe(200);
  setup.pages.delete = async () => {};

  const response = await worker.fetch(
    new Request(`${ACCOUNT_URL}/api/pages/private-page`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer device-a' },
    }),
    setup.env,
  );

  expect(response.status).toBe(500);
  expect(setup.database.sqlite.query("SELECT owner_id FROM pages WHERE slug = 'private-page'").get())
    .toEqual({ owner_id: 'user-a' });
  const read = await worker.fetch(new Request(`${PAGES_URL}/private-page`), setup.env);
  expect(await read.text()).not.toContain('secret');
});
