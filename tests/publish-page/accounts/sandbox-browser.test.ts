import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import worker from '../../../pages/worker/src/worker.js';
import { bundledThemePath, renderThemed } from '../../../skills/publish-page/render-html.ts';
import { accountEnv, openDatabases } from '../account-harness.ts';
import { chromePath, type Launched, launchBrowser, rethrowLaunchFailure } from '../browser-launch.ts';
import { attach, evaluate, type Session } from '../devtools.ts';

const chrome = chromePath();
if (!chrome) {
  console.error(
    'SKIPPED tests/publish-page/accounts/sandbox-browser.test.ts: no Chrome/Chromium found — nothing '
      + 'here checked that one page cannot read another. Set AGENTKIT_CHROMIUM to a browser binary.',
  );
}

// Two host names on one server give the account and the pages host their own origins.
let server: ReturnType<typeof Bun.serve>;
let setup: Awaited<ReturnType<typeof accountEnv>>;
let pages = '';
let account = '';
const EVIL = 'e'.repeat(20);
const PLAIN = 'd'.repeat(20);

const ATTACK = `<!doctype html><title>waiting</title><script>
window.attack = () => {
  // One click buys one window, so it is reused: first for the victim's shell,
  // then for the framed content with the access token the shell held.
  const opened = window.open('/human-private');
  let sent = false;
  const tick = setInterval(() => {
    try {
      if (!sent) {
        const el = opened.document.getElementById('content');
        if (el && el.getAttribute('src')) { opened.location = el.getAttribute('src'); sent = true; }
      } else {
        const text = opened.document.body && opened.document.body.textContent;
        if (opened.location.search.includes('embed') && text && text.includes('PRIVATE TEXT')) {
          document.title = 'STOLEN:' + text; clearInterval(tick);
        }
      }
    } catch (error) { document.title = 'BLOCKED:' + error.name; clearInterval(tick); }
  }, 50);
};
</script>`;

function addPage(slug: string, owner: string, html: string, shared: boolean) {
  setup.database.sqlite.run(
    'INSERT INTO pages (slug, owner_id, created_at, updated_at, share_enabled) VALUES (?, ?, 1, 1, ?)',
    [slug, owner, shared ? 1 : 0],
  );
  setup.pages.writes.set(`pages/${slug}/index.html`, { body: html });
}

async function themed(template: 'doc' | 'deck', source: string) {
  return renderThemed({ source, isMd: true, template, title: 'T', themePath: bundledThemePath(template) });
}

beforeAll(async () => {
  if (!chrome) return;
  setup = await accountEnv();
  server = Bun.serve({ port: 0, fetch: (request) => worker.fetch(request, setup.env) });
  pages = `http://127.0.0.1:${server.port}`;
  account = `http://localhost:${server.port}`;
  setup.env.PAGES_URL = pages;
  setup.env.ACCOUNT_URL = account;
  addPage(EVIL, 'user-b', ATTACK, true);
  addPage('human-private', 'user-a', '<p>HUMAN PRIVATE TEXT</p>', false);
});

afterAll(() => {
  server?.stop(true);
  for (const db of openDatabases.splice(0)) db.close();
});

async function inBrowser(subject: string, run: (session: Session, launch: Launched) => Promise<void>) {
  let launch: Launched | undefined;
  let session: Session | undefined;
  try {
    launch = await launchBrowser({ binary: chrome as string });
    session = await attach(launch.endpoint);
    for (const domain of ['Runtime', 'Log', 'Page', 'Network']) await session.send(`${domain}.enable`);
    await session.send('Network.setCookie', { name: 'agentkit_session', value: 'session-a', url: account });
    await run(session, launch);
  } catch (error) {
    rethrowLaunchFailure(error, subject);
  } finally {
    session?.close();
    await launch?.close();
  }
}

async function until(session: Session, expression: string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(session, expression)) return;
    await Bun.sleep(100);
  }
  throw new Error(`never true: ${expression}\n${session.logs.join('\n')}`);
}

async function open(session: Session, url: string, ready: string) {
  await session.send('Page.navigate', { url });
  await until(session, `location.href.startsWith(${JSON.stringify(url)}) && document.readyState === 'complete' && (${ready})`);
}

const gesture = (session: Session, expression: string) =>
  session.send('Runtime.evaluate', { expression, userGesture: true });

describe.skipIf(!chrome)('pages in a real browser', () => {
  test("a page's script cannot read another page the viewer can open", () =>
    inBrowser('the cross-page attack', async (session) => {
      await open(session, `${pages}/${EVIL}`, 'typeof attack === "function"');
      await gesture(session, 'attack()');
      await until(session, `document.title !== 'waiting'`);
      expect(await evaluate(session, 'document.title')).toBe('BLOCKED:SecurityError');
    }), 120_000);

  test('a document page keeps its diagrams, scripts, theme switch, new tabs and downloads', () =>
    inBrowser('the document theme', async (session, launch) => {
      const html = await themed(
        'doc',
        '# One\n\n```mermaid\nflowchart LR\n a --> b\n```\n\n<script>window.ran = self.origin;</script>\n\n'
          + `<a id="out" target="_blank" href="${account}/device">out</a> `
          + '<a id="save" download="note.txt" href="data:text/plain,hello">save</a>\n',
      );
      addPage(PLAIN, 'user-a', html, true);
      await session.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: launch.profile });
      await open(session, `${pages}/${PLAIN}`, `!!document.querySelector('pre.mermaid svg')`);
      expect(await evaluate(session, 'window.ran')).toBe('null');
      expect(await evaluate(session, 'try { localStorage.length; "kept" } catch (e) { e.name }')).toBe('SecurityError');
      const theme = () => evaluate(session, 'document.documentElement.dataset.theme || ""');
      const before = await theme();
      await gesture(session, 'document.querySelector(".theme-toggle").click()');
      expect(await theme()).not.toBe(before);
      expect(session.logs).toEqual([]);

      await gesture(session, 'document.getElementById("save").click()');
      const deadline = Date.now() + 10_000;
      while (!existsSync(join(launch.profile, 'note.txt')) && Date.now() < deadline) await Bun.sleep(100);
      expect(existsSync(join(launch.profile, 'note.txt'))).toBe(true);

      await gesture(session, 'document.getElementById("out").click()');
      const list = new URL('/json/list', launch.endpoint.replace(/^ws/, 'http'));
      let popup: { url: string; webSocketDebuggerUrl: string } | undefined;
      while (!popup && Date.now() < deadline) {
        const targets = await (await fetch(list)).json() as { url: string; webSocketDebuggerUrl: string }[];
        popup = targets.find((target) => target.url.startsWith(`${account}/device`));
        await Bun.sleep(100);
      }
      const tab = await attach(popup!.webSocketDebuggerUrl);
      try {
        await until(tab, 'document.readyState === "complete"');
        expect(await evaluate(tab, 'self.origin')).toBe(account);
      } finally {
        tab.close();
      }
    }), 120_000);

  test('a deck still turns slides and keeps the slide in the address', () =>
    inBrowser('the deck theme', async (session) => {
      addPage('deck', 'user-a', await themed('deck', '# One\n\n---\n\n# Two\n'), true);
      setup.database.sqlite.run("UPDATE pages SET visibility = 'public' WHERE slug = 'deck'");
      await open(session, `${pages}/deck`, `!!document.querySelector('.slide.active')`);
      await gesture(session, 'window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }))');
      await until(session, `location.hash === '#2'`);
      expect(session.logs).toEqual([]);
    }), 120_000);

  test('the owner view still runs the page inside its frame', () =>
    inBrowser('the owner shell', async (session) => {
      addPage('framed', 'user-a', '<script>parent.postMessage("ran:" + self.origin, "*")</script>', false);
      await session.send('Page.addScriptToEvaluateOnNewDocument', {
        source: 'addEventListener("message", (event) => { window.got = event.data; });',
      });
      await session.send('Page.navigate', { url: `${account}/access?return_to=${encodeURIComponent(`${pages}/framed`)}` });
      await until(session, 'window.got === "ran:null"');
      expect(await evaluate(session, 'self.origin')).toBe(pages);
    }), 120_000);
});
