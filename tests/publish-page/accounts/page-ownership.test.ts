import { describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, publish } from '../account-harness.ts';
import { rows, type Setup, setup, tool, useCoreKeys, view } from './core-mcp-harness.ts';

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
