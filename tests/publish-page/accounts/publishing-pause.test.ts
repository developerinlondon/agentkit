import { describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, content, publish } from '../account-harness.ts';
import { rows, type Setup, setup, tool, useCoreKeys, view } from './core-mcp-harness.ts';

useCoreKeys();

const pause = (s: Setup) =>
  s.database.sqlite.run("INSERT INTO settings (name, value) VALUES ('publishing_paused', '1')");
const remove = (s: Setup, slug: string) =>
  worker.fetch(
    new Request(`${ACCOUNT_URL}/api/pages/${slug}`, { method: 'DELETE', headers: { authorization: 'Bearer device-a' } }),
    s.env,
  );

describe('while publishing is paused', () => {
  test('the page API refuses publish, update and delete with 503, and pages still read', async () => {
    const s = await setup();
    await worker.fetch(publish('device-a', 'before', 'p'), s.env);
    const { url } = await tool(s, 'publish_page', { html: 'shared', share: true });
    pause(s);
    const objects = [...s.pages.writes.keys()];
    for (const response of [
      await worker.fetch(publish('device-a', 'after', 'p'), s.env),
      await worker.fetch(publish('device-a', 'after', 'new'), s.env),
      await remove(s, 'p'),
    ]) {
      expect(response.status).toBe(503);
      expect(await response.text()).toContain('publishing is paused');
    }
    expect([...s.pages.writes.keys()]).toEqual(objects);
    expect(content(s, 'p')).toBe('before');
    expect((await view(s, url)).status).toBe(200);
  });

  test('a Core agent is told in words, and can still list and read', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: 'before', slug: 'p' });
    pause(s);
    const users = rows(s, 'SELECT id FROM users').length;
    for (const [name, args] of [
      ['publish_page', { html: 'after', slug: 'p' }],
      ['publish_page', { html: 'after' }],
      ['delete_page', { slug: 'p' }],
    ] as const) {
      const result = await tool(s, name, args);
      expect(result).toMatchObject({ ok: false, error: 'paused' });
      expect(result.message).toContain('publishing is paused');
    }
    expect(content(s, 'p')).toBe('before');
    expect(rows(s, 'SELECT id FROM users').length).toBe(users);
    expect(await tool(s, 'read_page', { slug: 'p' })).toMatchObject({ ok: true, html: 'before' });
    expect((await tool(s, 'list_pages')).pages).toHaveLength(1);
  });
});
