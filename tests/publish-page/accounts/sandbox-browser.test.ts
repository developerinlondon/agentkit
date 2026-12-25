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
const served: string[] = [];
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
  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const response = await worker.fetch(request, setup.env);
      const url = new URL(request.url);
      served.push(`${url.pathname}${url.searchParams.get('embed') ? '?embed=1' : ''} ${response.status}`);
      return response;
    },
  });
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

// A block link at the top of each page, so a real click lands on it.
const linked = (link: string) =>
  `<!doctype html><style>body{margin:0}a{display:block;width:300px;height:80px}</style>${link}`
  + '<div style="height:3000px"></div><h2 id="far">far</h2>'
  + '<script>addEventListener("hashchange", () => parent.postMessage("hash:" + location.hash, "*"));'
  + 'parent.postMessage("ran", "*");</script>';

type Target = { id: string; type: string; url: string; webSocketDebuggerUrl: string };

async function targets(launch: Launched) {
  const list = new URL('/json/list', launch.endpoint.replace(/^ws/, 'http'));
  return await (await fetch(list)).json() as Target[];
}

async function click(session: Session, y: number) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await session.send('Input.dispatchMouseEvent', { type, x: 60, y, button: 'left', clickCount: 1 });
  }
}

describe.skipIf(!chrome)('links in a real browser', () => {
  // The shell's content frame starts under its 42px bar.
  const views = [
    ['the owner shell', 82, (slug: string) => `${account}/access?return_to=${encodeURIComponent(`${pages}/${slug}`)}`, 'session-a'],
    ['an invited reader', 40, (slug: string) => `${account}/access?return_to=${encodeURIComponent(`${pages}/${slug}`)}`, 'session-b'],
    ['a share link', 40, (slug: string) => `${pages}/${slug}?plain=1`, null],
  ] as const;
  let count = 0;

  for (const [view, y, address, viewer] of views) {
    for (const [kind, link] of [
      ['plain', '<a href="/OTHER">go</a>'],
      ['new-tab', '<a href="/OTHER" target="_blank">go</a>'],
      ['in-page', '<a href="#far">go</a>'],
    ] as const) {
      test(`${view}: a ${kind} link`, () =>
        inBrowser(`${view}, ${kind} link`, async (session, launch) => {
          count += 1;
          // A share link is a generated slug with sharing on: the URL is the key.
          const shared = viewer === null;
          const id = count.toString().padStart(2, '0');
          const slug = shared ? `${'a'.repeat(18)}${id}` : `links-${id}`;
          const other = shared ? `${'b'.repeat(18)}${id}` : `other-${id}`;
          addPage(slug, 'user-a', linked(link.replace('OTHER', other)), shared);
          addPage(other, 'user-a', '<p>the other page</p><script>parent.postMessage("ran", "*")</script>', shared);
          if (viewer === 'session-b') {
            for (const page of [slug, other]) {
              setup.database.sqlite.run(
                "INSERT INTO page_invites (page_slug, email, created_at) VALUES (?, 'other@example.com', 1)",
                [page],
              );
            }
          }
          if (viewer) await session.send('Network.setCookie', { name: 'agentkit_session', value: viewer, url: account });
          await session.send('Page.addScriptToEvaluateOnNewDocument', {
            source: 'window.got = []; addEventListener("message", (event) => window.got.push(event.data));',
          });
          await session.send('Page.navigate', { url: address(slug) });
          const framed = view === 'the owner shell';
          await until(session, framed ? 'window.got && window.got.includes("ran")' : `location.pathname === "/${slug}" && document.readyState === "complete"`);
          const before = await evaluate(session, 'location.pathname');
          await Bun.sleep(300);
          await click(session, y);

          if (kind === 'in-page') {
            await until(session, framed ? 'window.got.includes("hash:#far")' : 'location.hash === "#far" && scrollY > 1000');
            expect((await targets(launch)).filter((target) => target.url.includes(`/${other}`))).toEqual([]);
            return;
          }
          if (!framed && kind === 'plain') {
            await until(session, `location.pathname === "/${other}" && document.body?.textContent.includes("the other page")`);
            return;
          }
          let popup: Target | undefined;
          const deadline = Date.now() + 10_000;
          while (!popup && Date.now() < deadline) {
            popup = (await targets(launch)).find((target) => target.type === 'page' && target.url.includes(`/${other}`));
            await Bun.sleep(100);
          }
          expect(popup).toBeDefined();
          const tab = await attach(popup!.webSocketDebuggerUrl);
          try {
            if (framed) {
              // The owner's tab is the shell. Sandboxed like the frame it came
              // from, it could not load its own content.
              await until(tab, 'document.readyState === "complete" && !!document.getElementById("content")');
              expect(await evaluate(tab, 'self.origin')).toBe(pages);
              while (!served.includes(`/${other}?embed=1 200`) && Date.now() < deadline) await Bun.sleep(100);
              expect(served).toContain(`/${other}?embed=1 200`);
            } else {
              await until(tab, 'document.readyState === "complete" && document.body?.textContent.includes("the other page")');
            }
            expect(await evaluate(tab, 'window.opener === null')).toBe(true);
          } finally {
            tab.close();
          }
          expect(await evaluate(session, 'location.pathname')).toBe(before);
        }), 120_000);
    }
  }

  test('only links that leave the page are sent to a new tab', () =>
    inBrowser('which links are routed', async (session) => {
      addPage('kinds', 'user-a', [
        '<base href="/docs/">',
        '<a id="plain" href="next" rel="author">a</a>',
        '<a id="abs" href="https://example.test/x">a</a>',
        '<a id="self" href="/a" target="_self">a</a>',
        '<a id="top" href="/a" target="_TOP">a</a>',
        '<a id="named" href="/a" target="side">a</a>',
        '<a id="down" href="/a" download>a</a>',
        '<a id="mail" href="mailto:x@example.test">a</a>',
        '<a id="js" href="javascript:void 0">a</a>',
        '<a id="bare">a</a>',
        '<a id="nested" href="/a"><b id="inner">a</b></a>',
        '<svg><a id="svg" href="/a"><text id="text" y="10">a</text></a></svg>',
      ].join(''), true);
      setup.database.sqlite.run("UPDATE pages SET visibility = 'public' WHERE slug = 'kinds'");
      await open(session, `${pages}/kinds?embed=1`, 'document.getElementById("svg")');
      const routed = await evaluate(session, `(() => {
        addEventListener('click', () => addEventListener('click', (event) => event.preventDefault(), { once: true }), true);
        for (const id of ['plain','abs','self','top','named','down','mail','js','bare','inner','text']) {
          document.getElementById(id).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
        }
        return JSON.stringify(Object.fromEntries(['plain','abs','self','top','named','down','mail','js','bare','nested','svg']
          .map((id) => { const a = document.getElementById(id); return [id, a.getAttribute('target') + ' ' + a.getAttribute('rel')]; })));
      })()`);
      expect(JSON.parse(routed as string)).toEqual({
        plain: '_blank author noopener',
        abs: '_blank noopener',
        self: '_blank noopener',
        top: '_blank noopener',
        named: 'side null',
        down: 'null null',
        mail: 'null null',
        js: 'null null',
        bare: 'null null',
        nested: '_blank noopener',
        svg: '_blank noopener',
      });
    }), 120_000);

  test('an in-page link stays put whatever its target says', () =>
    inBrowser('in-page links', async (session) => {
      addPage('anchors', 'user-a', '<a id="a" href="#x">a</a><a id="b" href="#x" target="_self">b</a><a id="c" href="">c</a><h2 id="x">x</h2>', true);
      setup.database.sqlite.run("UPDATE pages SET visibility = 'public' WHERE slug = 'anchors'");
      await open(session, `${pages}/anchors?embed=1`, 'document.getElementById("c")');
      const seen = await evaluate(session, `(() => {
        addEventListener('click', () => addEventListener('click', (event) => event.preventDefault(), { once: true }), true);
        for (const id of ['a','b','c']) document.getElementById(id).click();
        return ['a','b','c'].map((id) => document.getElementById(id).getAttribute('target')).join();
      })()`);
      expect(seen).toBe(',_self,');
    }), 120_000);
});

// The owner view of a page, waited for until the page's own script has run.
async function framed(session: Session, slug: string) {
  await session.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'window.got = []; addEventListener("message", (event) => window.got.push(event.data));',
  });
  await session.send('Page.navigate', { url: `${account}/access?return_to=${encodeURIComponent(`${pages}/${slug}`)}` });
  await until(session, 'window.got && window.got.includes("ran")');
  await Bun.sleep(300);
}

describe.skipIf(!chrome)('a page that handles its own links', () => {
  const ROUTER = `<!doctype html><style>a{display:block;width:300px;height:80px}body{margin:0}</style>
<a id="a" href="/next">go</a><script>
document.addEventListener("click", function (event) {
  var link = event.target.closest("a");
  if (!link || link.target === "_blank") return;
  event.preventDefault();
  parent.postMessage("routed", "*");
});
parent.postMessage("ran", "*");</script>`;
  const STOPPER = (cancel: boolean) => `<!doctype html><style>a{display:block;width:300px;height:80px}body{margin:0}</style>
<a id="a" href="/human-private">go</a><script>
document.getElementById("a").addEventListener("click", function (event) {
  event.stopPropagation();
  ${cancel ? 'event.preventDefault(); parent.postMessage("routed", "*");' : ''}
});
parent.postMessage("ran", "*");</script>`;

  // Stops first and only then looks at the target, all in one handler.
  const LATE_ROUTER = ROUTER.replace('var link = event.target.closest("a");', 'event.stopPropagation();\n  var link = event.target.closest("a");');

  for (const [name, html, opens] of [
    ['a router that stops propagation before reading the target keeps routing', LATE_ROUTER, false],
    ['a router that leaves new-tab links to the browser keeps routing', ROUTER, false],
    ['a page that stops propagation and cancels stays', STOPPER(true), false],
    ['a page that only stops propagation still gets a new tab', STOPPER(false), true],
  ] as const) {
    test(name, () =>
      inBrowser(name, async (session, launch) => {
        const slug = `own-${name.length}-${opens}`;
        addPage(slug, 'user-a', html, false);
        await session.send('Page.addScriptToEvaluateOnNewDocument', {
          source: 'window.got = []; addEventListener("message", (event) => window.got.push(event.data));',
        });
        await session.send('Page.navigate', { url: `${account}/access?return_to=${encodeURIComponent(`${pages}/${slug}`)}` });
        await until(session, 'window.got && window.got.includes("ran")');
        await Bun.sleep(300);
        await click(session, 82);
        const tabs = async () => (await targets(launch)).filter((target) => target.type === 'page').length;
        if (opens) {
          const deadline = Date.now() + 10_000;
          while ((await tabs()) < 2 && Date.now() < deadline) await Bun.sleep(100);
          expect(await tabs()).toBe(2);
        } else {
          await until(session, 'window.got.includes("routed")');
          await Bun.sleep(500);
          expect(await tabs()).toBe(1);
        }
      }), 120_000);
  }

  // Real clicks: a microtask can run between two listeners only then.
  test('a router that reads the target from a second listener on a stopped link keeps routing', () =>
    inBrowser('two listeners on one link', async (session, launch) => {
      addPage('two-listeners', 'user-a', `<!doctype html><style>a{display:block;width:300px;height:80px}body{margin:0}</style>
<a id="a" href="/next">go</a><script>
var a = document.getElementById("a");
a.addEventListener("click", function (event) { event.stopPropagation(); parent.postMessage("stopped:" + event.cancelBubble, "*"); });
a.addEventListener("click", function (event) {
  if (a.target === "_blank") return;
  event.preventDefault();
  parent.postMessage("routed", "*");
});
document.body.addEventListener("click", function () { parent.postMessage("leaked", "*"); });
parent.postMessage("ran", "*");</script>`, false);
      await framed(session, 'two-listeners');
      await click(session, 82);
      await until(session, 'window.got.includes("routed")');
      await Bun.sleep(500);
      expect(await evaluate(session, 'window.got.join()')).toBe('ran,stopped:true,routed');
      expect((await targets(launch)).filter((target) => target.type === 'page')).toHaveLength(1);
    }), 120_000);

  const LINK = 'document.getElementById("a")';
  const REPLACE = 'window.addEventListener = EventTarget.prototype.addEventListener = function () {}; window.queueMicrotask = function () {};';
  for (const [name, stop, where, capture, replace] of [
    ['a stop made through the prototype', 'Event.prototype.stopPropagation.call(event)', LINK, false, ''],
    ['a stop in window capture', 'event.cancelBubble = true', 'window', true, ''],
    ['a stop in a capture listener above the link', 'event.stopPropagation()', 'document', true, ''],
    ['an immediate stop', 'event.stopImmediatePropagation()', LINK, false, ''],
    ['a page that replaces addEventListener', 'event.stopPropagation()', LINK, false, REPLACE],
    ['a page that replaces queueMicrotask and stops in window capture', 'event.stopPropagation()', 'window', true, REPLACE],
  ] as const) {
    test(`${name} still gets a new tab`, () =>
      inBrowser(name, async (session, launch) => {
        const slug = `stop-${name.length}`;
        addPage(slug, 'user-a', `<!doctype html><style>a{display:block;width:300px;height:80px}body{margin:0}</style>
<a id="a" href="/human-private">go</a><script>
${where}.addEventListener("click", function (event) { ${stop}; }, ${capture});
${replace}
parent.postMessage("ran", "*");</script>`, false);
        await framed(session, slug);
        await click(session, 82);
        const tabs = async () => (await targets(launch)).filter((target) => target.type === 'page').length;
        const deadline = Date.now() + 10_000;
        while ((await tabs()) < 2 && Date.now() < deadline) await Bun.sleep(100);
        expect(await tabs()).toBe(2);
      }), 120_000);
  }

  test('an immediate stop still keeps later listeners from running', () =>
    inBrowser('an immediate stop', async (session) => {
      addPage('immediate', 'user-a', '<a id="a" href="/next">a</a>', true);
      setup.database.sqlite.run("UPDATE pages SET visibility = 'public' WHERE slug = 'immediate'");
      await open(session, `${pages}/immediate?embed=1`, 'document.getElementById("a")');
      expect(await evaluate(session, `(() => {
        const a = document.getElementById('a');
        let later = false;
        a.addEventListener('click', (e) => e.stopImmediatePropagation());
        a.addEventListener('click', () => { later = true; });
        a.click();
        return String(later);
      })()`)).toBe('false');
    }), 120_000);

  test('a cancelled click leaves the link as it was, for the router to see again', () =>
    inBrowser('a cancelled click', async (session) => {
      addPage('cancelled', 'user-a', '<a id="a" href="/next">a</a>', true);
      setup.database.sqlite.run("UPDATE pages SET visibility = 'public' WHERE slug = 'cancelled'");
      await open(session, `${pages}/cancelled?embed=1`, 'document.getElementById("a")');
      expect(await evaluate(session, `(() => {
        const a = document.getElementById('a');
        a.addEventListener('click', (e) => e.preventDefault());
        a.click();
        return String(a.getAttribute('target'));
      })()`)).toBe('null');
    }), 120_000);

  test('a click a script makes is routed even if propagation stops', () =>
    inBrowser('a scripted click', async (session) => {
      addPage('scripted', 'user-a', '<a id="a" href="/next">a</a><a id="b" href="/next">b</a>', true);
      setup.database.sqlite.run("UPDATE pages SET visibility = 'public' WHERE slug = 'scripted'");
      await open(session, `${pages}/scripted?embed=1`, 'document.getElementById("b")');
      // No gesture, so the new tab is blocked and only the attribute shows.
      const seen = await evaluate(session, `(() => {
        document.getElementById('a').addEventListener('click', (e) => e.stopPropagation());
        document.getElementById('b').addEventListener('click', (e) => { e.cancelBubble = true; });
        return ['a', 'b'].map((id) => {
          const link = document.getElementById(id);
          link.click();
          return link.getAttribute('target');
        }).join();
      })()`);
      expect(seen).toBe('_blank,_blank');
    }), 120_000);
});

describe.skipIf(!chrome)('sign-in and the device flow', () => {
  test('still work under the opener policy', async () => {
    const issuer = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', 'c');
        back.searchParams.set('state', url.searchParams.get('state')!);
        return Response.redirect(back.toString(), 302);
      },
    });
    const before = { issuer: setup.env.ACCOUNT_OIDC_ISSUER, fetch: setup.env.OIDC_FETCH };
    // Another host name, so the sign-in really leaves the account's origin and returns.
    setup.env.ACCOUNT_OIDC_ISSUER = `http://[::1]:${issuer.port}`;
    setup.env.OIDC_FETCH = async (input) =>
      String(input).endsWith('/token')
        ? Response.json({ access_token: 't' })
        : Response.json({ sub: 'user-a', email: 'owner@example.com', email_verified: true });
    try {
      await inBrowser('sign-in and device approval', async (session) => {
        await session.send('Network.clearBrowserCookies');
        const started = await (await fetch(`${account}/api/device/authorize`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ device_name: 'Laptop', scopes: ['pages:write'] }),
        })).json() as { user_code: string; verification_uri: string };
        await session.send('Page.navigate', { url: started.verification_uri });
        await until(session, `location.pathname === "/device" && !!document.querySelector('input[name=user_code]')`);
        expect(await evaluate(session, `document.querySelector('input[name=user_code]').value`)).toBe('');
        await gesture(session, `document.querySelector('input[name=user_code]').value = ${JSON.stringify(started.user_code)}; document.querySelector('form').requestSubmit()`);
        await until(session, 'document.body?.textContent.includes("Device connected")');
      });
    } finally {
      setup.env.ACCOUNT_OIDC_ISSUER = before.issuer;
      setup.env.OIDC_FETCH = before.fetch;
      issuer.stop(true);
    }
  }, 120_000);
});
