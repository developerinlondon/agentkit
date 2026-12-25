import { describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ACCOUNT_URL, content, objects, publish } from '../account-harness.ts';
import { linkOrg, MATE, ORG, rows, type Setup, setup, tool, useCoreKeys, view } from './core-mcp-harness.ts';

useCoreKeys();

// Runs `act` when the next object is about to be stored or deleted: after the
// request's checks, before the storage write that relied on them.
function meanwhile(s: Setup, step: 'put' | 'delete' | 'get', act: () => Promise<unknown> | unknown) {
  const bucket = s.pages as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = bucket[step]!;
  bucket[step] = async (...args) => {
    bucket[step] = original;
    await act();
    return original(...args);
  };
}

const remove = (s: Setup, slug: string) =>
  worker.fetch(
    new Request(`${ACCOUNT_URL}/api/pages/${slug}`, { method: 'DELETE', headers: { authorization: 'Bearer device-a' } }),
    s.env,
  );
const put = (s: Setup, body: string) => worker.fetch(publish('device-a', body, 'p'), s.env);
const publishCore = (s: Setup, html: string, agent?: string, share?: boolean) =>
  tool(s, 'publish_page', { html, slug: 'p', ...(share === undefined ? {} : { share }) }, agent);

async function withColleague() {
  const s = await setup();
  linkOrg(s, ORG);
  s.database.sqlite.run("UPDATE users SET agents_may_share = 1 WHERE id = 'user-a'");
  await publishCore(s, 'first');
  return s;
}

describe('a slow write never touches a newer page', () => {
  test('a publish that outlives its page leaves the recreated page alone', async () => {
    const s = await withColleague();
    let theirs: Record<string, any> = {};
    meanwhile(s, 'put', async () => {
      await tool(s, 'delete_page', { slug: 'p' });
      theirs = await publishCore(s, 'colleague words', MATE, true);
    });
    expect(await publishCore(s, 'private words', undefined, false)).toMatchObject({ ok: false, error: 'conflict' });
    expect(await (await view(s, theirs.share_url)).text()).toBe('colleague words');
    expect(objects(s, 'p')).toHaveLength(1);
  });

  test('a publish whose page was handed to another agent is not stored', async () => {
    const s = await withColleague();
    meanwhile(s, 'put', () => s.database.sqlite.run('UPDATE pages SET publisher_did = ?', [MATE]));
    expect(await publishCore(s, 'late')).toMatchObject({ ok: false, error: 'conflict' });
    expect(content(s, 'p')).toBe('first');
    expect(objects(s, 'p')).toHaveLength(1);
  });

  test('the page API says the page changed', async () => {
    const s = await setup();
    await put(s, 'first');
    meanwhile(s, 'put', () => remove(s, 'p'));
    expect((await put(s, 'late')).status).toBe(409);
    expect(objects(s, 'p')).toEqual([]);
  });

  test('a delete that outlives its page leaves the recreated page alone', async () => {
    const s = await withColleague();
    meanwhile(s, 'delete', async () => {
      await remove(s, 'p');
      await publishCore(s, 'colleague words', MATE);
    });
    await tool(s, 'delete_page', { slug: 'p' });
    expect(content(s, 'p')).toBe('colleague words');
    expect(rows(s, 'SELECT publisher_did FROM pages')).toEqual([{ publisher_did: MATE }]);
  });
});

describe('publishing and deleting at once never locks a name', () => {
  for (const by of ['agent', 'device'] as const) {
    test(`a ${by} delete during a publish leaves the slug free for its owner`, async () => {
      const s = await setup();
      await (by === 'agent' ? publishCore(s, 'first') : put(s, 'first'));
      meanwhile(s, 'put', () => by === 'agent' ? tool(s, 'delete_page', { slug: 'p' }) : remove(s, 'p'));
      await (by === 'agent' ? publishCore(s, 'second') : put(s, 'second'));
      expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
      expect(objects(s, 'p')).toEqual([]);
      if (by === 'agent') expect(await publishCore(s, 'third')).toMatchObject({ ok: true });
      else expect((await put(s, 'third')).status).toBe(200);
      expect(content(s, 'p')).toBe('third');
    });
  }

  test('a publish that lands during a delete is deleted with the page', async () => {
    const s = await setup();
    await put(s, 'first');
    meanwhile(s, 'delete', () => put(s, 'second'));
    expect((await remove(s, 'p')).status).toBe(200);
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
    expect(objects(s, 'p')).toEqual([]);
  });
});

describe('each publish stores a new object', () => {
  test('the one before is discarded, also for a page from before content keys', async () => {
    const s = await setup();
    s.database.sqlite.run(`INSERT INTO pages (slug, owner_id, created_at, updated_at) VALUES ('p', 'user-a', 1, 1)`);
    s.pages.writes.set('pages/p/index.html', { body: 'old' });
    await put(s, 'second');
    expect(objects(s, 'p')).toHaveLength(1);
    expect(s.pages.writes.has('pages/p/index.html')).toBe(false);
    await put(s, 'third');
    expect(objects(s, 'p')).toHaveLength(1);
    expect(content(s, 'p')).toBe('third');
  });

  test('two publishes at once keep one object, the later swap', async () => {
    const s = await setup();
    await put(s, 'first');
    meanwhile(s, 'put', () => put(s, 'inner'));
    expect((await put(s, 'outer')).status).toBe(200);
    expect(content(s, 'p')).toBe('outer');
    expect(objects(s, 'p')).toHaveLength(1);
  });

  test('a swap that loses to another between read and write is tried again', async () => {
    const s = await setup();
    await put(s, 'first');
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    let raced = false;
    const other = `pages/p/v/${crypto.randomUUID()}.html`;
    s.env.DB.prepare = (sql: string) => {
      if (!raced && sql.startsWith('UPDATE pages SET content_key')) {
        raced = true;
        s.pages.writes.set(other, { body: 'landed in between' });
        s.database.sqlite.run('UPDATE pages SET content_key = ?', [other]);
      }
      return prepare(sql);
    };
    expect((await put(s, 'mine')).status).toBe(200);
    expect(content(s, 'p')).toBe('mine');
    expect(s.pages.writes.has(other)).toBe(false);
  });

  test('a discard that fails does not fail the publish', async () => {
    const s = await setup();
    await put(s, 'first');
    meanwhile(s, 'delete', () => {
      throw new Error('storage down');
    });
    expect((await put(s, 'second')).status).toBe(200);
    expect(content(s, 'p')).toBe('second');
  });

  test('a reader whose object was just replaced still gets the page', async () => {
    const s = await setup();
    const { url } = await publishCore(s, 'first', undefined, true).then(() =>
      tool(s, 'list_pages').then((listed) => ({ url: listed.pages[0].share_url as string }))
    );
    meanwhile(s, 'get', () => publishCore(s, 'second'));
    const seen = await view(s, url);
    expect(seen.status).toBe(200);
    expect(await seen.text()).toBe('second');
  });

  test('but is never given a page recreated at the slug', async () => {
    const s = await withColleague();
    const { share_url } = await tool(s, 'share_page', { slug: 'p', enabled: true });
    meanwhile(s, 'get', async () => {
      await tool(s, 'delete_page', { slug: 'p' });
      await publishCore(s, 'colleague words', MATE);
    });
    const seen = await view(s, share_url);
    expect(seen.status).toBe(404);
    expect(await seen.text()).not.toContain('colleague');
  });
});

describe('a page recreated by the same holder is a new page', () => {
  test('an agent publish that outlives its page is not stored in the recreated one', async () => {
    const s = await withColleague();
    let theirs: Record<string, any> = {};
    meanwhile(s, 'put', async () => {
      await tool(s, 'delete_page', { slug: 'p' });
      theirs = await publishCore(s, 'shared words', undefined, true);
    });
    expect(await publishCore(s, 'private words', undefined, false)).toMatchObject({ ok: false, error: 'conflict' });
    expect(await (await view(s, theirs.share_url)).text()).toBe('shared words');
    expect(objects(s, 'p')).toHaveLength(1);
  });

  test('the same for an owner device, whatever holds the recreated page', async () => {
    const s = await withColleague();
    meanwhile(s, 'put', async () => {
      await remove(s, 'p');
      await publishCore(s, 'agent words', MATE);
    });
    expect((await put(s, 'owner words')).status).toBe(409);
    expect(content(s, 'p')).toBe('agent words');
  });

  test('a page from before page ids is told apart from its successor', async () => {
    const s = await setup();
    await put(s, 'first');
    s.database.sqlite.run('UPDATE pages SET page_id = NULL');
    meanwhile(s, 'put', async () => {
      await remove(s, 'p');
      await put(s, 'second');
    });
    expect((await put(s, 'late')).status).toBe(409);
    expect(content(s, 'p')).toBe('second');
  });

  test('recreated between the last read and the swap is still refused', async () => {
    const s = await setup();
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    let recreated = false;
    s.env.DB.prepare = (sql: string) => {
      if (!recreated && sql.startsWith('UPDATE pages SET content_key')) {
        recreated = true;
        s.database.sqlite.run('DELETE FROM pages');
        s.database.sqlite.run(
          "INSERT INTO pages (slug, owner_id, created_at, updated_at, page_id) VALUES ('p', 'user-a', 1, 1, 'successor')",
        );
      }
      return prepare(sql);
    };
    expect((await put(s, 'for the first page')).status).toBe(409);
    expect(rows(s, 'SELECT content_key FROM pages')).toEqual([{ content_key: null }]);
    expect(objects(s, 'p')).toEqual([]);
  });

  test('a share change during a publish does not fail it', async () => {
    const s = await setup();
    await put(s, 'first');
    meanwhile(s, 'put', () => s.database.sqlite.run('UPDATE pages SET share_generation = share_generation + 1'));
    expect((await put(s, 'second')).status).toBe(200);
  });

  test('a delete stops at the page it removed, not one published right after', async () => {
    const s = await setup();
    await put(s, 'first');
    const batch = s.env.DB.batch.bind(s.env.DB);
    s.env.DB.batch = async (statements) => {
      s.env.DB.batch = batch;
      const results = await batch(statements);
      expect((await put(s, 'republished')).status).toBe(200);
      return results;
    };
    expect((await remove(s, 'p')).status).toBe(200);
    expect(content(s, 'p')).toBe('republished');
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([{ slug: 'p' }]);
  });
});

describe('what a delete leaves', () => {
  test('a copy at the old key goes with the page, so the name can be used again', async () => {
    const s = await setup();
    await put(s, 'first');
    s.pages.writes.set('pages/p/index.html', { body: 'copy a stopped rollback left' });
    expect((await remove(s, 'p')).status).toBe(200);
    expect(objects(s, 'p')).toEqual([]);
    expect((await put(s, 'again')).status).toBe(200);
  });

  test('succeeds when the account already holds its limit of reserved slugs', async () => {
    const s = await setup();
    const insert = s.database.sqlite.query('INSERT INTO released_slugs (slug, owner_id) VALUES (?, ?)');
    for (let index = 0; index < 1000; index += 1) insert.run(`held-${index}`, 'user-a');
    await put(s, 'first');
    expect((await remove(s, 'p')).status).toBe(200);
  });
});
