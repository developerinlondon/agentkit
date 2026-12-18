import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PUBLISH = new URL('../../../skills/publish-page/publish.ts', import.meta.url).pathname;
const RECORDER = new URL('./fixtures/record-fetch.ts', import.meta.url).pathname;
const STUB = new URL('./fixtures/stub-agent-fetch.ts', import.meta.url).pathname;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('a named agent with an overridden endpoint never contacts the engine and says so', async () => {
  const home = mkdtempSync(join(tmpdir(), 'publish-process-'));
  roots.push(home);
  mkdirSync(join(home, '.config/agentid/prod/agents'), { recursive: true });
  writeFileSync(join(home, '.config/agentid/prod/agents/k7mq2xw9ab3c.json'), JSON.stringify({
    did: 'did:web:agentid.rs:usr_owner:k7mq2xw9ab3c',
    private_key: Buffer.alloc(32, 7).toString('base64url'),
    engine: 'https://auth.agentid.rs',
  }));
  mkdirSync(join(home, '.config/agentkit'), { recursive: true });
  writeFileSync(join(home, '.config/agentkit/pages-token'), 'device-x\n', { mode: 0o600 });
  writeFileSync(join(home, 'page.md'), '# hello\n');

  const seen: { method: string; path: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      seen.push({ method: request.method, path: url.pathname, authorization: request.headers.get('authorization') });
      return Response.json({ ok: true, slug: 'probe', url: `${url.origin}/probe` });
    },
  });
  try {
    const endpoint = `http://127.0.0.1:${server.port}`;
    const run = Bun.spawn(['bun', '--preload', RECORDER, PUBLISH, '--slug', 'probe', '--file', join(home, 'page.md')], {
      env: {
        PATH: process.env.PATH!,
        HOME: home,
        AGENTKIT_PAGES_AGENT: 'k7mq2xw9ab3c',
        AGENTKIT_PAGES_ENDPOINT: endpoint,
        AGENTKIT_PAGES_REPO: join(home, 'no-repo'),
        FETCH_LOG: join(home, 'fetch.log'),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);

    expect(code).toBe(0);
    expect(stderr).toContain(`publish-page: using the device token, not agent "k7mq2xw9ab3c": endpoint ${endpoint} is not the default`);
    const fetched = existsSync(join(home, 'fetch.log')) ? readFileSync(join(home, 'fetch.log'), 'utf8').trim().split('\n') : [];
    expect(fetched.length).toBeGreaterThan(0);
    expect(fetched.every((url) => url.startsWith(endpoint))).toBe(true);
    expect(seen.filter((request) => request.method === 'PUT').map((request) => request.authorization)).toEqual(['Bearer device-x']);
  } finally {
    server.stop(true);
  }
});

for (const status of [200, 401, 500]) {
  test(`the minted AgentID token never reaches stdout or stderr (Pages answers ${status})`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'publish-process-'));
    roots.push(home);
    mkdirSync(join(home, '.config/agentid/prod/agents'), { recursive: true });
    writeFileSync(join(home, '.config/agentid/prod/agents/k7mq2xw9ab3c.json'), JSON.stringify({
      did: 'did:web:agentid.rs:usr_owner:k7mq2xw9ab3c',
      private_key: Buffer.alloc(32, 7).toString('base64url'),
      engine: 'https://auth.agentid.rs',
    }));
    writeFileSync(join(home, 'page.md'), '# hello\n');
    const token = `eyJ.sentinel-${crypto.randomUUID()}.sig`;

    const run = Bun.spawn(['bun', '--preload', STUB, PUBLISH, '--slug', 'probe', '--file', join(home, 'page.md')], {
      env: {
        PATH: process.env.PATH!,
        HOME: home,
        AGENTKIT_PAGES_AGENT: 'k7mq2xw9ab3c',
        AGENTKIT_PAGES_REPO: join(home, 'no-repo'),
        FETCH_LOG: join(home, 'fetch.log'),
        STUB_TOKEN: token,
        STUB_PAGES_STATUS: String(status),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()]);

    expect(code === 0).toBe(status === 200);
    expect(readFileSync(join(home, 'fetch.log'), 'utf8')).toContain(`Bearer ${token}`);
    expect(stdout).not.toContain('sentinel');
    expect(stderr).not.toContain('sentinel');
  });
}
