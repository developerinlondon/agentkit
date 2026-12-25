import { describe, expect, test } from 'bun:test';
import worker from '../../../pages/worker/src/worker.js';
import { ensureOrgAccount } from '../../../pages/worker/src/core-account.js';
import { fitText } from '../../../pages/worker/src/core-reply.js';
import { resolveSignIn } from '../../../pages/worker/src/identities.js';
import { ACCOUNT_URL, PAGES_URL, accountPost, digest, pageAccessUrl, publish, signedIn } from '../account-harness.ts';
import {
  AGENT,
  MATE,
  ORG,
  type Result,
  type Setup,
  addPage,
  agentDid,
  coreRequest,
  linkOrg,
  rows,
  setup,
  tool,
  useCoreKeys,
  view,
  written,
} from './core-mcp-harness.ts';

useCoreKeys();

const ORG_USER = `neutroncore-org:${ORG}`;
const OUTSIDER = agentDid('org_beta');
const HTML = '<!doctype html><h1>report</h1>';

describe('the tool list', () => {
  test('is one small page of tools Core accepts', async () => {
    const s = await setup();
    const response = await worker.fetch(await coreRequest({ method: 'tools/list', params: { _meta: {} } }), s.env);
    const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThan(8 * 1024);
    const { result } = JSON.parse(text);
    expect(result.nextCursor).toBeUndefined();
    expect(result.tools.map((entry: Result) => entry.name))
      .toEqual(['publish_page', 'list_pages', 'read_page', 'share_page', 'delete_page']);
    for (const entry of result.tools) {
      expect(entry.name).toMatch(/^[A-Za-z0-9_-]{1,43}$/);
      expect(entry.inputSchema.type).toBe('object');
      expect(typeof entry.inputSchema.properties).toBe('object');
      expect((entry.inputSchema.required ?? []).every((name: unknown) => typeof name === 'string')).toBe(true);
    }
    expect(result.tools[0].description).toContain('external');
    expect(rows(s, 'SELECT id FROM users').length).toBe(2);
  });

  test('another method is a JSON-RPC error', async () => {
    const s = await setup();
    const response = await worker.fetch(await coreRequest({ method: 'resources/list' }), s.env);
    expect((await response.json() as Result).error.code).toBe(-32601);
  });
});

describe('publishing', () => {
  test('a new page gets a random address and stays private', async () => {
    const s = await setup();
    const result = await tool(s, 'publish_page', { html: HTML, title: 'Report' });
    expect(result.ok).toBe(true);
    expect(result.slug).toMatch(/^[0-9a-f]{20}$/);
    expect(result).toMatchObject({ url: `${PAGES_URL}/${result.slug}`, shared: false, share_url: null, updated: false });
    expect((await view(s, result.url)).status).toBe(302);
    expect(rows(s, 'SELECT publisher_did, title, owner_id FROM pages'))
      .toEqual([{ publisher_did: AGENT, title: 'Report', owner_id: ORG_USER }]);
    expect((await tool(s, 'publish_page', { html: HTML })).slug).not.toBe(result.slug);
  });

  test('share true hands back a link that opens without signing in', async () => {
    const s = await setup();
    const result = await tool(s, 'publish_page', { html: HTML, share: true });
    expect(result).toMatchObject({ shared: true, share_url: result.url });
    const seen = await view(s, result.share_url);
    expect(seen.status).toBe(200);
    expect(await seen.text()).toBe(HTML);
  });

  test('a chosen slug needs its token in the share link', async () => {
    const s = await setup();
    const result = await tool(s, 'publish_page', { html: HTML, slug: 'weekly', share: true });
    expect(result.share_url).toStartWith(`${PAGES_URL}/weekly?share=`);
    expect((await view(s, result.share_url)).status).toBe(200);
    expect((await view(s, result.url)).status).toBe(302);
  });

  test('publishing the same slug again keeps the address, the title and the sharing', async () => {
    const s = await setup();
    const first = await tool(s, 'publish_page', { html: HTML, title: 'Kept', share: true });
    const second = await tool(s, 'publish_page', { html: '<h1>two</h1>', slug: first.slug });
    expect(second).toMatchObject({ slug: first.slug, url: first.url, shared: true, share_url: first.url, updated: true });
    expect(await (await view(s, second.url)).text()).toBe('<h1>two</h1>');
    expect(rows(s, 'SELECT title FROM pages')).toEqual([{ title: 'Kept' }]);
  });

  test('a page whose content has no row is never claimed', async () => {
    const s = await setup();
    s.pages.writes.set('pages/orphan/index.html', { body: 'someone else' });
    expect(await tool(s, 'publish_page', { html: HTML, slug: 'orphan' })).toMatchObject({ ok: false, error: 'slug_taken' });
    expect(s.pages.writes.get('pages/orphan/index.html')?.body).toBe('someone else');
    expect(rows(s, 'SELECT id FROM users').length).toBe(2);
  });

  test('html of exactly 1 MB is accepted and one byte more is refused', async () => {
    const s = await setup();
    expect((await tool(s, 'publish_page', { html: '"'.repeat(1024 * 1024), slug: 'full' })).ok).toBe(true);
    const before = written(s).pages;
    expect(await tool(s, 'publish_page', { html: 'é'.repeat(512 * 1024) + 'x', slug: 'over' }))
      .toMatchObject({ ok: false, error: 'too_large' });
    expect(written(s).pages).toEqual(before);
  });

  test('a share that fails does not report the publish as failed', async () => {
    const s = await setup();
    s.database.sqlite.run(
      `CREATE TRIGGER no_share BEFORE UPDATE OF share_enabled ON pages BEGIN SELECT RAISE(ABORT, 'no'); END`,
    );
    const result = await tool(s, 'publish_page', { html: HTML, slug: 'half', share: true });
    expect(result).toMatchObject({ ok: true, shared: false, share_url: null });
    expect(result.share_error).toStartWith('share_failed');
    expect(s.pages.writes.has('pages/half/index.html')).toBe(true);
  });

  test('an owner who turned agent sharing off gets a published, unshared page', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    const result = await tool(s, 'publish_page', { html: HTML, slug: 'held', share: true });
    expect(result).toMatchObject({ ok: true, shared: false });
    expect(result.share_error).toStartWith('sharing_off');
    expect(await tool(s, 'share_page', { slug: 'held', enabled: true })).toMatchObject({ ok: false, error: 'sharing_off' });
    expect(rows(s, 'SELECT share_enabled FROM pages')).toEqual([{ share_enabled: 0 }]);
    expect(rows(s, "SELECT outcome FROM page_audit WHERE action = 'share'")).toEqual([{ outcome: 'refused:share-off' }]);
  });
});

describe('arguments', () => {
  const cases: [string, string, unknown][] = [
    ['no html', 'publish_page', {}],
    ['empty html', 'publish_page', { html: '' }],
    ['html not a string', 'publish_page', { html: 5 }],
    ['unknown property', 'publish_page', { html: HTML, owner: 'user-a' }],
    ['bad slug', 'publish_page', { html: HTML, slug: '../_site' }],
    ['site slug', 'publish_page', { html: HTML, slug: '_site' }],
    ['title too long', 'publish_page', { html: HTML, title: 'x'.repeat(201) }],
    ['share as a string', 'publish_page', { html: HTML, share: 'true' }],
    ['limit zero', 'list_pages', { limit: 0 }],
    ['limit too big', 'list_pages', { limit: 101 }],
    ['limit fractional', 'list_pages', { limit: 1.5 }],
    ['negative offset', 'read_page', { slug: 'a', offset: -1 }],
    ['fractional offset', 'list_pages', { offset: 0.5 }],
    ['enabled missing', 'share_page', { slug: 'a' }],
    ['slug missing', 'read_page', {}],
    ['arguments an array', 'delete_page', ['a']],
    ['arguments null', 'list_pages', null],
  ];
  test('a name every object inherits is an unknown argument', async () => {
    const s = await setup();
    const result = await tool(s, 'publish_page', { html: HTML, toString: 'x' });
    expect(result.message).toBe('unknown argument: toString');
  });

  for (const [name, target, args] of cases) {
    test(`${name} is a readable refusal`, async () => {
      const s = await setup();
      expect(await tool(s, target, args)).toMatchObject({ ok: false, error: 'bad_arguments' });
      expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
      expect(rows(s, 'SELECT id FROM users').length).toBe(2);
    });
  }

  test('an unknown tool is a readable refusal', async () => {
    const s = await setup();
    expect(await tool(s, 'drop_all')).toMatchObject({ ok: false, error: 'unknown_tool' });
  });
});

describe('reading and listing', () => {
  test('an organisation reads and lists every page its agents published', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: HTML, slug: 'mine', title: 'Mine' });
    await tool(s, 'publish_page', { html: '<p>theirs</p>', slug: 'theirs' }, MATE);
    s.database.sqlite.run("UPDATE pages SET updated_at = 10 WHERE slug = 'mine'");
    s.database.sqlite.run("UPDATE pages SET updated_at = 20 WHERE slug = 'theirs'");
    const listed = await tool(s, 'list_pages');
    expect(listed).toMatchObject({ has_more: false, next_offset: null });
    expect(listed.pages).toEqual([
      { slug: 'theirs', title: null, url: `${PAGES_URL}/theirs`, shared: false, share_url: null, publisher_did: MATE, mine: false, updated_at: 20 },
      { slug: 'mine', title: 'Mine', url: `${PAGES_URL}/mine`, shared: false, share_url: null, publisher_did: AGENT, mine: true, updated_at: 10 },
    ]);
    expect(await tool(s, 'list_pages', { limit: 1 }))
      .toMatchObject({ has_more: true, next_offset: 1, pages: [{ slug: 'theirs' }] });
    expect(await tool(s, 'list_pages', { limit: 1, offset: 1 }))
      .toMatchObject({ has_more: false, next_offset: null, pages: [{ slug: 'mine' }] });
    expect(await tool(s, 'read_page', { slug: 'theirs' })).toMatchObject({ ok: true, html: '<p>theirs</p>', truncated: false });
  });

  test('only the publisher changes, shares or deletes a page', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: HTML, slug: 'mine', title: 'Mine' });
    const before = written(s).pages;
    for (const [name, args] of [
      ['publish_page', { html: 'taken over', slug: 'mine' }],
      ['share_page', { slug: 'mine', enabled: true }],
      ['delete_page', { slug: 'mine' }],
    ] as const) {
      expect(await tool(s, name, args, MATE)).toMatchObject({ ok: false, error: 'not_yours' });
    }
    expect(written(s).pages).toEqual(before);
    expect(s.pages.writes.get('pages/mine/index.html')?.body).toBe(HTML);
  });

  async function reply(s: Setup, name: string, args: unknown) {
    const request = await coreRequest({ params: { name, arguments: args } });
    const text = await (await worker.fetch(request, s.env)).text();
    expect(Buffer.byteLength(text)).toBeLessThan(64 * 1024);
    const { result } = JSON.parse(text);
    return { bytes: Buffer.byteLength(text), note: result.content[0].text as string, ...result.structuredContent };
  }

  for (const [name, unit] of [
    ['mixed', '<p class="a">é 界 \u{1F600} "quoted"\\\n\t</p>'],
    ['astral', '\u{1F600}'],
    ['control', '\u0001"'],
  ] as const) {
    test(`a 1 MB ${name} page reassembles exactly from chunks`, async () => {
      const s = await setup();
      const html = unit.repeat(Math.floor(1024 * 1024 / Buffer.byteLength(unit)));
      expect((await tool(s, 'publish_page', { html, slug: 'long', title: '"'.repeat(200) })).ok).toBe(true);
      const chunks: string[] = [];
      const versions = new Set<string>();
      let offset: number | null = 0;
      while (offset !== null) {
        const part: Result = await reply(s, 'read_page', { slug: 'long', offset });
        expect(part).toMatchObject({ ok: true, offset, total: [...html].length });
        expect(part.html.isWellFormed()).toBe(true);
        expect(part.truncated).toBe(part.next_offset !== null);
        if (part.next_offset !== null) {
          expect(part.next_offset).toBe(offset + [...part.html].length);
          expect(part.note).toContain(`offset ${part.next_offset}`);
          expect(part.bytes).toBeGreaterThan(58 * 1024);
          expect(part.bytes).toBeLessThanOrEqual(60 * 1024);
        }
        chunks.push(part.html);
        versions.add(part.version);
        offset = part.next_offset;
        expect(chunks.length).toBeLessThan(200);
      }
      expect(chunks.join('')).toBe(html);
      expect([...versions]).toEqual([await digest(html)]);
    });
  }

  test('the version changes when the page does, and an offset past the end is refused', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: 'a\u{1F600}c', slug: 'small' });
    const first = await tool(s, 'read_page', { slug: 'small', offset: 2 });
    expect(first).toMatchObject({ html: 'c', total: 3, next_offset: null });
    expect(await tool(s, 'read_page', { slug: 'small', offset: 3 })).toMatchObject({ html: '', next_offset: null });
    expect(await tool(s, 'read_page', { slug: 'small', offset: 4 })).toMatchObject({ ok: false, error: 'bad_arguments' });
    await tool(s, 'publish_page', { html: 'changed', slug: 'small' });
    expect((await tool(s, 'read_page', { slug: 'small' })).version).not.toBe(first.version);
  });

  test('a cut never splits a surrogate pair, wherever the budget falls', () => {
    const text = 'a\u{1F600}\u{1F600}\u{1F600}';
    for (let budget = 2; budget < 40; budget += 1) {
      const cut = fitText(text, budget);
      expect(cut.isWellFormed()).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(cut))).toBeLessThanOrEqual(budget);
      expect(text.startsWith(cut)).toBe(true);
    }
    expect(fitText(text, 100)).toBe(text);
  });

  test('a list too long for one reply says so and the rest can be fetched', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    for (let index = 0; index < 200; index += 1) addPage(s, `p${index}`, AGENT, '界'.repeat(200));
    const seen: string[] = [];
    let offset: number | null = 0;
    let replies = 0;
    while (offset !== null) {
      const part: Result = await reply(s, 'list_pages', { limit: 100, offset });
      replies += 1;
      expect(part.has_more).toBe(part.next_offset !== null);
      if (part.next_offset !== null) expect(part.note).toContain(`offset ${part.next_offset}`);
      seen.push(...part.pages.map((page: Result) => page.slug));
      offset = part.next_offset;
    }
    expect(replies).toBeGreaterThan(2);
    expect(seen.length).toBe(200);
    expect(new Set(seen).size).toBe(200);
  });
});

describe('the link to hand out', () => {
  test('share_url opens a shared page with a chosen slug, wherever it is reported', async () => {
    const s = await setup();
    const published = await tool(s, 'publish_page', { html: HTML, slug: 'q4-report', share: true });
    await tool(s, 'publish_page', { html: HTML, slug: 'quiet' });
    const listed = (await tool(s, 'list_pages')).pages as Result[];
    const entry = listed.find((page) => page.slug === 'q4-report')!;
    expect(entry.share_url).toBe(published.share_url);
    expect((await tool(s, 'share_page', { slug: 'q4-report', enabled: true })).share_url).toBe(published.share_url);
    expect((await view(s, entry.share_url)).status).toBe(200);
    expect((await view(s, entry.url)).status).toBe(302);
    expect(listed.find((page) => page.slug === 'quiet')!.share_url).toBeNull();
  });

  test('the tool list tells an agent which link that is', async () => {
    const s = await setup();
    const response = await worker.fetch(await coreRequest({ method: 'tools/list' }), s.env);
    const described = (await response.json() as Result).result.tools as Result[];
    const text = (name: string) => described.find((entry) => entry.name === name)!.description as string;
    for (const name of ['publish_page', 'list_pages', 'share_page']) expect(text(name)).toContain('share_url');
    expect(text('publish_page')).toContain('leave share out to keep');
  });
});

describe('publishing with share false', () => {
  async function shared(s: Setup) {
    return tool(s, 'publish_page', { html: 'public words', slug: 'note', share: true });
  }

  test('the link is off before the new content is stored', async () => {
    const s = await setup();
    const { share_url } = await shared(s);
    const put = s.pages.put;
    let enabledAtStore: unknown;
    s.pages.put = async (key, body) => {
      enabledAtStore = rows(s, 'SELECT share_enabled AS on_ FROM pages')[0]!.on_;
      return put(key, body);
    };
    const result = await tool(s, 'publish_page', { html: 'private words', slug: 'note', share: false });
    expect(enabledAtStore).toBe(0);
    expect(result).toMatchObject({ ok: true, shared: false, share_url: null });
    expect((await view(s, share_url)).status).toBe(302);
    expect(rows(s, 'SELECT action FROM page_audit ORDER BY rowid').map((row) => row.action))
      .toEqual(['publish', 'share', 'unshare', 'publish']);
  });

  test('a link that cannot be turned off stops the publish', async () => {
    const s = await setup();
    await shared(s);
    s.database.sqlite.run(
      `CREATE TRIGGER stuck BEFORE UPDATE OF share_enabled ON pages BEGIN SELECT RAISE(IGNORE); END`,
    );
    const result = await tool(s, 'publish_page', { html: 'private words', slug: 'note', share: false });
    expect(result).toMatchObject({ ok: false, error: 'share_failed' });
    expect(s.pages.writes.get('pages/note/index.html')?.body).toBe('public words');
  });

  test('leaving share out keeps the link, and an owner who bars agent sharing can still be obeyed', async () => {
    const s = await setup();
    const { share_url } = await shared(s);
    expect(await tool(s, 'publish_page', { html: 'more', slug: 'note' })).toMatchObject({ shared: true, share_url });
    s.database.sqlite.run('UPDATE users SET agents_may_share = 0 WHERE id = ?', [ORG_USER]);
    expect(await tool(s, 'publish_page', { html: 'less', slug: 'note', share: false })).toMatchObject({ shared: false });
  });

  test('share false records no unshare when there was no link', async () => {
    const s = await setup();
    const { slug } = await tool(s, 'publish_page', { html: HTML, share: false });
    await tool(s, 'publish_page', { html: HTML, slug, share: false });
    expect(rows(s, 'SELECT action FROM page_audit')).toEqual([{ action: 'publish' }, { action: 'publish' }]);
  });
});

describe('sharing and deleting', () => {
  test('the link turns on and off', async () => {
    const s = await setup();
    const { slug, url } = await tool(s, 'publish_page', { html: HTML });
    expect(await tool(s, 'share_page', { slug, enabled: true })).toMatchObject({ ok: true, shared: true, share_url: url });
    expect((await view(s, url)).status).toBe(200);
    expect(await tool(s, 'share_page', { slug, enabled: false })).toMatchObject({ ok: true, shared: false, share_url: null });
    expect((await view(s, url)).status).toBe(302);
  });

  test('delete removes the content and the row', async () => {
    const s = await setup();
    const { slug } = await tool(s, 'publish_page', { html: HTML });
    expect(await tool(s, 'delete_page', { slug })).toEqual({ ok: true, deleted: slug });
    expect(s.pages.writes.size).toBe(0);
    expect(rows(s, 'SELECT slug FROM pages')).toEqual([]);
    expect(await tool(s, 'delete_page', { slug })).toMatchObject({ ok: false, error: 'not_found' });
    expect(rows(s, 'SELECT via, action, outcome FROM page_audit ORDER BY rowid')).toEqual([
      { via: 'neutroncore', action: 'publish', outcome: 'ok' },
      { via: 'neutroncore', action: 'delete', outcome: 'ok' },
    ]);
  });

  test('a row is kept when the content will not go', async () => {
    const s = await setup();
    const { slug } = await tool(s, 'publish_page', { html: HTML });
    s.pages.delete = async () => {};
    expect(await tool(s, 'delete_page', { slug })).toMatchObject({ ok: false, error: 'delete_failed' });
    expect(rows(s, 'SELECT slug FROM pages').length).toBe(1);
  });
});

async function untouchable(s: Setup, slug: string, title: string, agent: string) {
  const before = written(s).pages;
  const body = s.pages.writes.get(`pages/${slug}/index.html`)?.body;
  const listed = await tool(s, 'list_pages', {}, agent);
  expect(listed.pages.map((page: Result) => page.slug)).not.toContain(slug);
  for (const [name, args, error] of [
    ['read_page', { slug }, 'not_found'],
    ['share_page', { slug, enabled: true }, 'not_found'],
    ['delete_page', { slug }, 'not_found'],
    ['publish_page', { html: 'taken over', slug }, 'slug_taken'],
  ] as const) {
    const result = await tool(s, name, args, agent);
    expect(result).toMatchObject({ ok: false, error });
    expect(JSON.stringify(result)).not.toContain(title);
  }
  expect(written(s).pages).toEqual(before);
  expect(s.pages.writes.get(`pages/${slug}/index.html`)?.body).toBe(body);
}

describe('what stays out of reach', () => {
  test("another organisation's page", async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: HTML, slug: 'alpha-plan', title: 'Secret plan' });
    await untouchable(s, 'alpha-plan', 'Secret plan', OUTSIDER);
    await tool(s, 'publish_page', { html: HTML, slug: 'beta-own' }, OUTSIDER);
    await untouchable(s, 'alpha-plan', 'Secret plan', OUTSIDER);
  });

  const inLinkedAccount: [string, string | null][] = [
    ["the owner's own private page", null],
    ['a page by an AgentID agent', 'did:web:agentid.rs:org_alpha:k7mq2xw9ab3c'],
    ['a page of an organisation whose id only matches with _ as a wildcard', agentDid('orgXalpha')],
    ['a page of an organisation whose id extends this one', agentDid('org_alphabet')],
  ];
  test("a page one of the organisation's agents published, now held by another account", async () => {
    const s = await setup();
    linkOrg(s, ORG);
    addPage(s, 'moved', AGENT, 'Moved away', 'user-b');
    await untouchable(s, 'moved', 'Moved away', AGENT);
  });

  for (const [name, publisher] of inLinkedAccount) {
    test(`in the linked account, ${name}`, async () => {
      const s = await setup();
      linkOrg(s, ORG);
      addPage(s, 'private-thing', publisher, 'Salary review');
      await untouchable(s, 'private-thing', 'Salary review', AGENT);
    });
  }

  test('a page with no sharing ever opens without signing in', async () => {
    const s = await setup();
    const { url } = await tool(s, 'publish_page', { html: HTML, share: false });
    expect((await view(s, url)).status).toBe(302);
  });
});

describe('limits are readable refusals', () => {
  test('the agent page quota and the account page quota', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    s.database.sqlite.run("UPDATE users SET agent_page_quota = 1 WHERE id = 'user-a'");
    await tool(s, 'publish_page', { html: HTML, slug: 'one' });
    const agent = await tool(s, 'publish_page', { html: HTML, slug: 'two' });
    expect(agent).toMatchObject({ ok: false, error: 'quota' });
    expect(agent.message).toContain('agent page quota');
    s.env.MAX_PAGES_PER_USER = '1';
    const account = await tool(s, 'publish_page', { html: HTML, slug: 'three' });
    expect(account.message).toStartWith('page quota');
    expect(s.pages.writes.size).toBe(1);
  });

  test('the per-agent write limit, before any account is created', async () => {
    const s = await setup();
    s.env.WRITE_RATE_LIMIT_PER_MINUTE = '1';
    s.database.sqlite.run(
      'INSERT INTO agent_write_limits VALUES (?, unixepoch() - (unixepoch() % 60), 5)',
      [AGENT],
    );
    expect(await tool(s, 'publish_page', { html: HTML })).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(rows(s, 'SELECT id FROM users').length).toBe(2);
    expect(s.pages.writes.size).toBe(0);
  });

  test('a refused change still spends the per-agent limit', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: HTML, slug: 'one' });
    await tool(s, 'share_page', { slug: 'one', enabled: true }, MATE);
    await tool(s, 'delete_page', { slug: 'one' }, MATE);
    expect(rows(s, 'SELECT request_count FROM agent_write_limits WHERE token_hash = ?', MATE))
      .toEqual([{ request_count: 2 }]);
    s.env.WRITE_RATE_LIMIT_PER_MINUTE = '2';
    expect(await tool(s, 'delete_page', { slug: 'one' }, MATE)).toMatchObject({ error: 'rate_limited' });
  });

  test('every write tool spends the per-agent and per-account limits', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: HTML, slug: 'one' });
    await tool(s, 'share_page', { slug: 'one', enabled: true });
    await tool(s, 'delete_page', { slug: 'one' });
    expect(rows(s, 'SELECT token_hash, request_count FROM agent_write_limits'))
      .toEqual([{ token_hash: AGENT, request_count: 3 }]);
    expect(rows(s, 'SELECT token_hash, request_count FROM account_agent_write_limits'))
      .toEqual([{ token_hash: ORG_USER, request_count: 3 }]);
  });

  for (const [name, args] of [
    ['publish_page', { html: 'again', slug: 'one' }],
    ['share_page', { slug: 'one', enabled: true }],
    ['delete_page', { slug: 'one' }],
  ] as const) {
    test(`${name} stops at the account limit`, async () => {
      const s = await setup();
      await tool(s, 'publish_page', { html: HTML, slug: 'one' });
      s.env.ACCOUNT_AGENT_WRITE_LIMIT_PER_MINUTE = '1';
      const before = written(s).pages;
      expect(await tool(s, name, args)).toMatchObject({ ok: false, error: 'rate_limited' });
      expect(written(s).pages).toEqual(before);
      expect(s.pages.writes.get('pages/one/index.html')?.body).toBe(HTML);
    });
  }
});

describe('the organisation account', () => {
  test('only a publish creates it', async () => {
    const s = await setup();
    expect(await tool(s, 'list_pages')).toEqual({ ok: true, pages: [], has_more: false, next_offset: null });
    for (const [name, args] of [
      ['read_page', { slug: 'x' }],
      ['share_page', { slug: 'x', enabled: true }],
      ['delete_page', { slug: 'x' }],
    ] as const) {
      expect(await tool(s, name, args)).toMatchObject({ error: 'not_found' });
    }
    expect(rows(s, 'SELECT id FROM users').length).toBe(2);
    await tool(s, 'publish_page', { html: HTML });
    expect(rows(s, 'SELECT email, agents_may_share FROM users WHERE id = ?', ORG_USER))
      .toEqual([{ email: `${ORG}@neutroncore-org.invalid`, agents_may_share: 1 }]);
    expect(rows(s, "SELECT subject, user_id, email_verified FROM identities WHERE provider = 'neutroncore-org'"))
      .toEqual([{ subject: ORG, user_id: ORG_USER, email_verified: 0 }]);
    expect(rows(s, 'SELECT how FROM identity_audit WHERE user_id = ?', ORG_USER)).toEqual([{ how: 'new_account' }]);
  });

  test('two first publishes at once share one account', async () => {
    const s = await setup();
    const results = await Promise.all([
      tool(s, 'publish_page', { html: HTML }),
      tool(s, 'publish_page', { html: HTML }, MATE),
    ]);
    expect(results.map((result) => result.ok)).toEqual([true, true]);
    expect(rows(s, 'SELECT id FROM users').length).toBe(3);
    expect(rows(s, 'SELECT DISTINCT owner_id FROM pages')).toEqual([{ owner_id: ORG_USER }]);
    expect(rows(s, 'SELECT how FROM identity_audit WHERE user_id = ?', ORG_USER).length).toBe(1);
  });

  test('creating it twice in step records one link', async () => {
    const s = await setup();
    const [first, second] = await Promise.all([ensureOrgAccount(s.env, ORG), ensureOrgAccount(s.env, ORG)]);
    expect(first).toEqual(second);
    expect(rows(s, 'SELECT id FROM users').length).toBe(3);
    expect(rows(s, 'SELECT how FROM identity_audit WHERE user_id = ?', ORG_USER).length).toBe(1);
  });

  test('a linked account receives the pages instead', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    await tool(s, 'publish_page', { html: HTML });
    expect(rows(s, 'SELECT owner_id FROM pages')).toEqual([{ owner_id: 'user-a' }]);
    expect(rows(s, 'SELECT id FROM users').length).toBe(2);
  });

  test('no human sign-in can land in it', async () => {
    const s = await setup();
    await tool(s, 'publish_page', { html: HTML });
    const attempts = [
      { sub: 'usr_human', email: `${ORG}@neutroncore-org.invalid` },
      { sub: 'usr_human', email: `${ORG.toUpperCase()}@NEUTRONCORE-ORG.invalid` },
      { sub: ORG_USER, email: 'someone@example.com' },
      { sub: ORG, email: 'else@example.com' },
    ];
    for (const attempt of attempts) {
      expect(await resolveSignIn(s.env, 'neutroncore', attempt)).not.toBe(ORG_USER);
    }
    expect(rows(s, 'SELECT provider FROM identities WHERE user_id = ?', ORG_USER))
      .toEqual([{ provider: 'neutroncore-org' }]);
    expect(rows(s, 'SELECT email FROM users WHERE id = ?', ORG_USER))
      .toEqual([{ email: `${ORG}@neutroncore-org.invalid` }]);
  });
});

describe('the dashboard of a linked account', () => {
  async function published() {
    const s = await setup();
    linkOrg(s, ORG);
    await tool(s, 'publish_page', { html: HTML, slug: 'from-core' });
    return s;
  }
  const transfer = (s: Setup, did: string) =>
    worker.fetch(accountPost(`${ACCOUNT_URL}/api/pages/from-core/publisher`, { publisher_did: did }), s.env);

  test('shows the Core agent as the selected publisher', async () => {
    const s = await published();
    const html = await (await worker.fetch(signedIn(`${ACCOUNT_URL}/dashboard`), s.env)).text();
    expect(html).toContain(`<option value="${AGENT}" selected>`);
    expect((await transfer(s, AGENT)).status).toBe(200);
    expect(rows(s, 'SELECT publisher_did FROM pages')).toEqual([{ publisher_did: AGENT }]);
  });

  test('offers no agent of another organisation, nor one never seen here', async () => {
    const s = await published();
    addPage(s, 'stray', OUTSIDER, 'stray');
    for (const did of [OUTSIDER, MATE, agentDid('orgXalpha')]) {
      expect((await transfer(s, did)).status).toBe(400);
    }
    const html = await (await worker.fetch(signedIn(`${ACCOUNT_URL}/dashboard`), s.env)).text();
    expect(html).not.toContain(`<option value="${OUTSIDER}"`);
  });

  test('the owner can still update a page an agent published', async () => {
    const s = await published();
    expect((await worker.fetch(publish('device-a', '<h1>edited</h1>', 'from-core'), s.env)).status).toBe(200);
    expect(await tool(s, 'read_page', { slug: 'from-core' })).toMatchObject({ html: '<h1>edited</h1>' });
  });
});

describe('pages run in an origin of their own', () => {
  const SANDBOX = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
  const csp = async (s: Setup, url: string) => (await view(s, url)).headers.get('content-security-policy') ?? '';

  test('the page and the embedded view are sandboxed, the owner shell is not', async () => {
    const s = await setup();
    linkOrg(s, ORG);
    s.database.sqlite.run("UPDATE users SET agents_may_share = 1 WHERE id = 'user-a'");
    const { url, slug } = await tool(s, 'publish_page', { html: HTML, share: true });
    expect(await csp(s, url)).toContain(`; ${SANDBOX}`);
    expect(await csp(s, `${url}?embed=1`)).toContain(`; ${SANDBOX}`);
    const access = await pageAccessUrl(s, slug);
    const shell = await view(s, access.location!);
    expect(await shell.text()).toContain('aks-bar');
    expect(shell.headers.get('content-security-policy')).not.toContain('sandbox allow');
  });
});
