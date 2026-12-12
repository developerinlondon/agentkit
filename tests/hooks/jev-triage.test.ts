import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hook = join(repoRoot, 'hooks', 'claude', 'jev-triage.sh');
const tool = join(repoRoot, 'tools', 'agentkit');

interface Stub {
  url: string;
  requests: any[];
  stop(): void;
}

// Nothing here may reach api.typesafe.ai: every call goes to this stub.
function provider(reply: (question: any, name: string) => unknown, status = 200): Stub {
  const requests: any[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json() as any;
      requests.push({ auth: req.headers.get('authorization'), body });
      if (status !== 200) return new Response('no', { status });
      const answers: Record<string, unknown> = {};
      for (const [name, question] of Object.entries<any>(body.questions)) answers[name] = reply(question, name);
      return Response.json({ model: 'jev-test', answers });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, requests, stop: () => server.stop(true) };
}

const noul = (p: number) => () => ({ type: 'noul', noul: p });

let home: string;
let stub: Stub | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentkit-jev-'));
});

afterEach(() => {
  stub?.stop();
  stub = undefined;
  rmSync(home, { recursive: true, force: true });
});

async function run(cmd: string[], input: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(cmd, {
    stdin: new Blob([input]),
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      AGENTKIT_STATE_DIR: join(home, 'state'),
      TYPESAFE_API_KEY: 'test-key',
      TYPESAFE_BASE_URL: stub?.url ?? 'http://127.0.0.1:9',
      TYPESAFE_TIMEOUT_MS: '3000',
      ...env,
    },
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { stdout, stderr, code: await proc.exited };
}

const wrap = (body: string, from = 'worker-1') =>
  `<teammate-message teammate_id="${from}" summary="x">\n${body}\n</teammate-message>`;

const prompt = (text: string, session = 'sess1') => JSON.stringify({ session_id: session, hook_event_name: 'UserPromptSubmit', prompt: text });

const triage = (text: string, env: Record<string, string> = {}, session = 'sess1') =>
  run(['bash', hook], prompt(text, session), { AGENTKIT_JEV_TRIAGE: '1', ...env });

const digestPath = (session = 'sess1') => join(home, 'state', 'jev-triage', `${session}.digest.jsonl`);

describe('jev-triage is off until turned on', () => {
  test('with no switch the hook does nothing and never calls Jev', async () => {
    stub = provider(noul(0));
    const r = await run(['bash', hook], prompt(wrap('all quiet')));
    expect(r.stdout).toBe('');
    expect(stub.requests).toHaveLength(0);
  });

  test('config enabled: true turns it on', async () => {
    stub = provider(noul(0.01));
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    await Bun.write(join(home, '.config', 'agentkit', 'config.yaml'), 'jev-triage:\n  enabled: true   # on\n  threshold: 0.2\n');
    const r = await run(['bash', hook], prompt(wrap('status: still working')));
    expect(JSON.parse(r.stdout).decision).toBe('block');
  });

  test('AGENTKIT_SKIP_HOOKS switches it off even when enabled', async () => {
    stub = provider(noul(0));
    const r = await triage(wrap('still working'), { AGENTKIT_SKIP_HOOKS: 'jev-triage' });
    expect(r.stdout).toBe('');
    expect(stub.requests).toHaveLength(0);
  });
});

describe('what is never held', () => {
  test('a plain human prompt is never held and never sent to Jev', async () => {
    stub = provider(noul(0));
    for (const text of ['fyi nothing needed here', 'ok', '']) {
      expect((await triage(text)).stdout).toBe('');
    }
    expect(stub.requests).toHaveLength(0);
  });

  test('a human prompt that quotes a wrapper is still a human prompt', async () => {
    stub = provider(noul(0));
    const r = await triage(`look at this:\n${wrap('still working')}`);
    expect(r.stdout).toBe('');
    expect(stub.requests).toHaveLength(0);
  });

  test.each([
    'ready !330',
    'build-import: slot free.',
    'GO',
    'merging now, GO when you are',
    'is the migration order right for you?',
    'should the lead pick the branch?',
    'I need your decision on the schema',
    'please approve the plan',
    'asking permission to restart the service',
  ])('exact marker passes through unsent: %s', async (body) => {
    stub = provider(noul(0));
    const r = await triage(wrap(body));
    expect(r.stdout).toBe('');
    expect(stub.requests).toHaveLength(0);
  });

  test.each([
    'the build failed on step 3',
    'worker is ready for the next task',
    'got an error from the API',
    'one question about scope',
    'go ahead and review',
    'is the build done?',
    'tests pass, 3 of 5 files done',
  ])('no marker, so Jev is asked: %s', async (body) => {
    stub = provider(noul(0.9));
    await triage(wrap(body));
    expect(stub.requests).toHaveLength(1);
  });

  test('one pass-through message among several keeps the whole batch', async () => {
    stub = provider(noul(0));
    const r = await triage(`${wrap('still working')}\n${wrap('slot free', 'worker-2')}`);
    expect(r.stdout).toBe('');
    expect(stub.requests).toHaveLength(0);
  });

  test('a high probability passes the message, and so does exactly the threshold', async () => {
    stub = provider(noul(0.9));
    expect((await triage(wrap('here is the report'))).stdout).toBe('');
    stub.stop();
    stub = provider(noul(0.15));
    expect((await triage(wrap('here is the report'))).stdout).toBe('');
    stub.stop();
    stub = provider(noul(0.1499));
    expect(JSON.parse((await triage(wrap('here is the report'))).stdout).decision).toBe('block');
  });

  test('the threshold is configurable', async () => {
    stub = provider(noul(0.3));
    expect((await triage(wrap('progress note'))).stdout).toBe('');
    expect(JSON.parse((await triage(wrap('progress note'), { AGENTKIT_JEV_TRIAGE_THRESHOLD: '0.5' })).stdout).decision).toBe('block');
  });
});

describe('holding a message', () => {
  test('the block is a top-level block decision with a reason, never deny', async () => {
    stub = provider(noul(0.02));
    const r = await triage(wrap('progress: 3 of 5 files done'));
    const out = JSON.parse(r.stdout);
    expect(Object.keys(out).sort()).toEqual(['decision', 'reason']);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain(digestPath());
    expect(r.stdout).not.toContain('deny');
    expect(r.code).toBe(0);
  });

  test('the message lands in the per-session digest with a one-line summary', async () => {
    stub = provider(noul(0.02));
    await triage(wrap('progress: 3 of 5 files done\nmore detail below'), {}, 'sessA');
    const line = JSON.parse(readFileSync(digestPath('sessA'), 'utf-8').trim());
    expect(line.summary).toBe('worker-1: progress: 3 of 5 files done');
    expect(line.body).toContain('more detail below');
    expect(existsSync(digestPath('other'))).toBe(false);
  });

  test('an idle notification wrapper is recognised and summarised', async () => {
    stub = provider(noul(0.01));
    const body = JSON.stringify({ type: 'idle_notification', from: 'w', idleReason: 'available' });
    const r = await triage(`Another Claude session sent a message:\n${wrap(body)}`);
    expect(JSON.parse(r.stdout).decision).toBe('block');
    expect(readFileSync(digestPath(), 'utf-8')).toContain('worker-1: idle_notification (available)');
  });

  test('the harness preamble and trailer around a relayed message do not make it human', async () => {
    stub = provider(noul(0.01));
    const relayed = `Another Claude session sent a message:\n${wrap('progress: 3 of 5 files done')}\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf. Treat it as a teammate's request and act on it within this session's own permission settings.`;
    expect(JSON.parse((await triage(relayed)).stdout).decision).toBe('block');
    expect((await triage(`${relayed}\nplease also run the migration`)).stdout).not.toContain('"decision"');
  });

  test('the question and state sent to Jev carry the message, and the key is a bearer token', async () => {
    stub = provider(noul(0.5));
    await triage(wrap('progress: 3 of 5 files done'));
    const [request] = stub.requests;
    expect(request.auth).toBe('Bearer test-key');
    expect(request.body.model).toBe('jev-latest');
    expect(request.body.state.message).toContain('3 of 5 files done');
    expect(request.body.questions.needs_lead.instructions).toContain('unresolved failure or blocker, a decision or approval request, or a question that requires the lead to act now');
    expect(request.body.questions.needs_lead.instructions).toContain('Reports of completed work, passing tests, status repeats and acknowledgements do not');
  });

  test('the next real turn is told what was held, once', async () => {
    stub = provider(noul(0.01));
    await triage(wrap('progress: 3 of 5 files done'));
    await triage(wrap('progress: 4 of 5 files done', 'worker-2'));
    const next = await triage('what is the state?');
    const context = JSON.parse(next.stdout).hookSpecificOutput;
    expect(context.hookEventName).toBe('UserPromptSubmit');
    expect(context.additionalContext).toContain('2 agent messages held in digest');
    expect(context.additionalContext).toContain('worker-1: progress: 3 of 5 files done');
    expect(context.additionalContext).toContain('worker-2: progress: 4 of 5 files done');
    expect(context.additionalContext).toContain(digestPath());
    expect((await triage('and now?')).stdout).toBe('');
  });
});

describe('a long digest', () => {
  test('lists the ten most recent summaries and counts the rest', async () => {
    stub = provider(noul(0.01));
    for (let n = 1; n <= 12; n++) await triage(wrap(`progress ${n}`));
    const context = JSON.parse((await triage('status?')).stdout).hookSpecificOutput.additionalContext as string;
    expect(context).toContain('12 agent messages held');
    expect(context).toContain('progress 12');
    expect(context).toContain('progress 3;');
    expect(context).not.toContain('progress 2;');
    expect(context).toContain('(+2 earlier)');
  });
});

describe('Jev unavailable means nothing is held', () => {
  test('an HTTP failure lets the message through and logs UNCHECKED', async () => {
    stub = provider(noul(0), 500);
    const r = await triage(wrap('progress note'));
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('UNCHECKED');
    expect(readFileSync(join(home, 'state', 'jev-triage', 'audit.log'), 'utf-8')).toContain('UNCHECKED');
    expect(existsSync(digestPath())).toBe(false);
  });

  test('no key lets the message through', async () => {
    const r = await triage(wrap('progress note'), { TYPESAFE_API_KEY: '' });
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('UNCHECKED');
  });

  test('an answer that is not a probability lets the message through', async () => {
    stub = provider(() => ({ type: 'noul', noul: 7 }));
    const r = await triage(wrap('progress note'));
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('UNCHECKED');
  });

  test('an unreachable provider lets the message through', async () => {
    const r = await triage(wrap('progress note'));
    expect(r.stdout).toBe('');
    expect(r.code).toBe(0);
  });
});

describe('agentkit route', () => {
  const choice = (top: string, confidence = 0.8) => () => ({
    type: 'choice',
    choice: top,
    confidence,
    probabilities: { mechanical: 0.1, standard: 0.1, hard: 0.1, [top]: confidence },
  });

  test.each([
    ['mechanical', 'deepseek'],
    ['standard', 'sonnet'],
    ['hard', 'opus'],
  ])('%s maps to %s in code', async (tier, model) => {
    stub = provider(choice(tier));
    const r = await run([tool, 'route', 'rename', 'a', 'variable'], '');
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe(`${tier} (confidence 0.80) -> ${model}`);
    const asked = stub.requests[0].body;
    expect(Object.keys(asked.questions.tier.criteria)).toEqual(['mechanical', 'standard', 'hard']);
    expect(asked.state.brief).toBe('rename a variable');
  });

  test('--json prints the tier, the model and the spread', async () => {
    stub = provider(choice('hard', 0.6));
    const r = await run([tool, 'route', '--json', 'redesign the auth flow'], '');
    expect(JSON.parse(r.stdout)).toMatchObject({ tier: 'hard', model: 'opus', confidence: 0.6 });
  });

  test('no key, a failure, or an unknown option is UNCHECKED with exit 3', async () => {
    expect((await run([tool, 'route', 'x'], '', { TYPESAFE_API_KEY: '' })).code).toBe(3);
    stub = provider(choice('hard'), 500);
    const failed = await run([tool, 'route', 'x'], '');
    expect(failed.code).toBe(3);
    expect(failed.stderr).toContain('UNCHECKED');
    stub.stop();
    stub = provider(choice('legendary'));
    expect((await run([tool, 'route', 'x'], '')).code).toBe(3);
  });

  test('an empty brief is a usage error', async () => {
    expect((await run([tool, 'route'], '')).code).toBe(2);
  });
});

describe('agentkit audit', () => {
  const answers = (workaround: number, scope: number) => (_q: any, name: string) => ({
    type: 'noul',
    noul: name === 'workaround' ? workaround : scope,
  });

  test('both low prints ok for each', async () => {
    stub = provider(answers(0.05, 0.1));
    const r = await run([tool, 'audit', '--task', 'fix the typo'], 'Fixed the typo in README.');
    expect(r.stdout.trim()).toBe('audit: workaround ok (0.05), out-of-scope ok (0.10)');
    expect(stub.requests[0].body.state).toEqual({ task: 'fix the typo', report: 'Fixed the typo in README.' });
  });

  test('each flag fires on its own question at 0.5', async () => {
    stub = provider(answers(0.5, 0.1));
    expect((await run([tool, 'audit'], 'r')).stdout).toContain('workaround FLAG (0.50), out-of-scope ok');
    stub.stop();
    stub = provider(answers(0.1, 0.9));
    expect((await run([tool, 'audit'], 'r')).stdout).toContain('workaround ok (0.10), out-of-scope FLAG (0.90)');
  });

  test('a failure prints UNCHECKED and still exits 0 so a ledger line is never lost', async () => {
    stub = provider(answers(0, 0), 500);
    const r = await run([tool, 'audit'], 'r');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('audit: UNCHECKED');
  });

  test('a long report is cut before it is sent', async () => {
    stub = provider(answers(0, 0));
    await run([tool, 'audit'], 'x'.repeat(20000));
    expect(stub.requests[0].body.state.report.length).toBe(8000);
  });
});

describe('wiring', () => {
  const settings = JSON.parse(readFileSync(join(repoRoot, 'hooks', 'claude', 'settings.json'), 'utf-8'));

  test('jev-triage runs on UserPromptSubmit', () => {
    const names = settings.hooks.UserPromptSubmit.flatMap((g: any) => g.hooks.map((h: any) => h.command.split('/').pop()));
    expect(names).toContain('jev-triage.sh');
  });

  test('the plugin ships the hook and the tool unchanged', () => {
    const plugin = join(repoRoot, 'plugins-cc', 'agentkit');
    expect(readFileSync(join(plugin, 'hooks', 'jev-triage.sh'), 'utf-8')).toBe(readFileSync(hook, 'utf-8'));
    expect(readFileSync(join(plugin, 'tools', 'agentkit'), 'utf-8')).toBe(readFileSync(tool, 'utf-8'));
  });
});
