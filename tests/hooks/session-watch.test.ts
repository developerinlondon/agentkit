import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hooksDir = join(repoRoot, 'hooks', 'claude');
const watch = join(hooksDir, 'session-watch.sh');
const compact = join(hooksDir, 'session-watch-compact.sh');
const handoffHook = join(hooksDir, 'session-handoff.sh');
const fixture = join(repoRoot, 'tests', 'fixtures', 'session-watch', 'transcript.jsonl');

let home: string;
let project: string;
let transcript: string;
// Fixed thresholds so the band tests do not move when a role default does; the
// config and role tests clear it.
let pin: Record<string, string>;

beforeEach(() => {
  pin = {
    AGENTKIT_SESSION_WATCH_SOFT_TOKENS: '250000',
    AGENTKIT_SESSION_WATCH_HARD_TOKENS: '450000',
    AGENTKIT_SESSION_WATCH_SOFT_USD: '300',
    AGENTKIT_SESSION_WATCH_HARD_USD: '1000',
  };
  home = mkdtempSync(join(tmpdir(), 'agentkit-sw-home-'));
  project = mkdtempSync(join(tmpdir(), 'agentkit-sw-proj-'));
  spawnSync('git', ['init', '-q', project]);
  transcript = join(project, 'transcript.jsonl');
  writeFileSync(transcript, '');
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

function usageLine(id: string, inputTokens: number, model = 'claude-opus-5-5'): string {
  return `${JSON.stringify({
    type: 'assistant',
    message: {
      id,
      model,
      usage: { input_tokens: inputTokens, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  })}\n`;
}

function setContext(tokens: number, id = `msg_${tokens}_${Math.random()}`) {
  appendFileSync(transcript, usageLine(id, tokens));
}

interface Run {
  stdout: string;
  status: number | null;
  json: any;
}

function exec(script: string, payload: Record<string, unknown>, env: Record<string, string> = {}): Run {
  const result = spawnSync('bash', [script], {
    input: JSON.stringify(payload),
    encoding: 'utf-8',
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      AGENTKIT_STATE_DIR: join(home, 'state'),
      AGENTKIT_SESSION_WATCH_EVERY_CALLS: '1',
      AGENTKIT_SESSION_ROLE: '',
      ...pin,
      ...env,
    },
  });
  const stdout = result.stdout ?? '';
  return { stdout, status: result.status, json: stdout.trim().startsWith('{') ? JSON.parse(stdout) : null };
}

function prompt(env: Record<string, string> = {}, session = 's1'): Run {
  return exec(
    watch,
    { session_id: session, hook_event_name: 'UserPromptSubmit', transcript_path: transcript, cwd: project },
    env,
  );
}

function tool(env: Record<string, string> = {}, session = 's1'): Run {
  return exec(
    watch,
    { session_id: session, hook_event_name: 'PostToolUse', transcript_path: transcript, cwd: project, tool_name: 'Bash' },
    env,
  );
}

const text = (r: Run): string => r.json?.hookSpecificOutput?.additionalContext ?? '';
const stateOf = (session = 's1') => readFileSync(join(home, 'state', 'session-watch', `${session}.state`), 'utf-8');

describe('transcript parsing and price math', () => {
  test('the synthetic fixture yields the last context and the deduplicated cost', () => {
    copyFileSync(fixture, transcript);
    expect(prompt().status).toBe(0);
    const state = stateOf();
    // msg_B is the last real assistant message: 2000 + 10000 + 0 context tokens.
    expect(state).toContain('CTX=12000');
    // msg_A final usage on opus-5-5: 1000 in, 500 out, 100000 read, 1000 5m + 1000 1h writes
    //   = (4000 + 10000 + 20000 + 5000 + 8000) / 1e6 = 0.047; msg_B on haiku-5-5 = 0.0008.
    // The sidechain and <synthetic> lines contribute nothing.
    expect(state).toContain('COST=0.0478');
  });

  test('a message split across two passes is not counted twice', () => {
    appendFileSync(transcript, usageLine('msg_X', 100_000));
    prompt();
    const first = stateOf();
    appendFileSync(transcript, usageLine('msg_X', 100_000));
    prompt();
    expect(stateOf()).toContain(first.split('\n').find((l) => l.startsWith('COST='))!);
  });

  test('a half-written tail line is left for the next pass', () => {
    appendFileSync(transcript, usageLine('msg_P', 1000));
    const partial = usageLine('msg_Q', 300_000).trimEnd();
    appendFileSync(transcript, partial.slice(0, 40));
    expect(text(prompt())).toBe('');
    expect(stateOf()).toContain('CTX=1000');
    appendFileSync(transcript, `${partial.slice(40)}\n`);
    expect(text(prompt())).toContain('session-watch: context 300k');
  });

  test('a DeepSeek worker model is priced at DeepSeek rates, not the default', () => {
    appendFileSync(
      transcript,
      `${JSON.stringify({
        type: 'assistant',
        message: {
          id: 'msg_D',
          model: 'deepseek/deepseek-v4',
          usage: { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 },
        },
      })}\n`,
    );
    prompt();
    // 1M in at $0.06 + 1M out at $0.24 + 1M cache read at $0.003.
    expect(stateOf()).toContain('COST=0.3030');
  });

  test('a user price table overrides the shipped one', () => {
    const prices = join(home, 'prices.json');
    writeFileSync(
      prices,
      JSON.stringify({ models: [{ match: 'default', input: 1000, output: 0, cache_read: 0, cache_write: 0, cache_write_1h: 0 }] }),
    );
    appendFileSync(transcript, usageLine('msg_P', 10_000));
    prompt({ AGENTKIT_SESSION_WATCH_PRICES: prices });
    // 10_000 tokens at $1000 per million.
    expect(stateOf()).toContain('COST=10.0000');
  });
});

describe('bands and nagging', () => {
  test('below the soft threshold nothing is injected', () => {
    setContext(100_000);
    expect(prompt().stdout).toBe('');
  });

  test('crossing soft injects once, and the same band stays silent', () => {
    setContext(260_000);
    const first = prompt();
    expect(text(first)).toContain('session-watch: context 260k tokens');
    expect(text(first)).toContain('.agentkit/handoff.md');
    setContext(270_000);
    expect(prompt().stdout).toBe('');
    expect(tool().stdout).toBe('');
  });

  test('crossing hard injects the urgent reminder with the user-facing instruction', () => {
    setContext(260_000);
    prompt();
    setContext(460_000);
    const hard = text(prompt());
    expect(hard).toContain('URGENT');
    expect(hard).toContain('fresh session');
    expect(hard).toContain('/compact');
    expect(hard).toContain('handoff.md');
  });

  test('inside the hard band it repeats only every K prompts, not on tool calls', () => {
    setContext(460_000);
    expect(text(prompt({ AGENTKIT_SESSION_WATCH_RENAG_PROMPTS: '3' }))).toContain('URGENT');
    const env = { AGENTKIT_SESSION_WATCH_RENAG_PROMPTS: '3' };
    expect(prompt(env).stdout).toBe('');
    expect(tool(env).stdout).toBe('');
    expect(prompt(env).stdout).toBe('');
    expect(text(prompt(env))).toContain('URGENT');
  });

  test('falling to a lower band is silent, and rising again re-injects', () => {
    setContext(460_000);
    prompt();
    setContext(260_000);
    expect(prompt().stdout).toBe('');
    setContext(100_000);
    expect(prompt().stdout).toBe('');
    setContext(300_000);
    expect(text(prompt())).toContain('session-watch: context 300k');
  });

  test('cost alone can trigger a band', () => {
    setContext(1000);
    expect(text(prompt({ AGENTKIT_SESSION_WATCH_SOFT_USD: '0.001' }))).toContain('session-watch: context 1k');
  });

  test('thresholds read from the global config and the repo config, repo winning', () => {
    pin = {};
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(
      join(home, '.config', 'agentkit', 'config.yaml'),
      'session-watch:\n  soft-context-tokens: 50k   # lower\n  hard-context-tokens: 900000\n',
    );
    setContext(60_000);
    expect(text(prompt())).toContain('session-watch: context 60k');

    rmSync(join(home, 'state'), { recursive: true });
    mkdirSync(join(project, '.agentkit'), { recursive: true });
    writeFileSync(join(project, '.agentkit', 'config.yaml'), 'session-watch:\n  soft-context-tokens: 80000\n');
    expect(prompt().stdout).toBe('');
  });

  test('an env override beats the config file', () => {
    pin = {};
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), 'session-watch:\n  soft-context-tokens: 50000\n');
    setContext(60_000);
    expect(prompt({ AGENTKIT_SESSION_WATCH_SOFT_TOKENS: '100k' }).stdout).toBe('');
  });

  test('sessions keep separate state', () => {
    setContext(260_000);
    expect(text(prompt({}, 'a'))).toContain('session-watch');
    expect(text(prompt({}, 'b'))).toContain('session-watch');
  });
});

describe('roles', () => {
  beforeEach(() => {
    pin = {};
  });
  const as = (role: string) => ({ AGENTKIT_SESSION_ROLE: role });
  const fires = (tokens: number, role: string) => {
    rmSync(join(home, 'state'), { recursive: true, force: true });
    writeFileSync(transcript, '');
    setContext(tokens);
    return text(prompt(as(role)));
  };

  test('implementer is the default and keeps a high soft band', () => {
    setContext(450_000);
    expect(prompt().stdout).toBe('');
    expect(fires(450_000, '')).toBe('');
    expect(fires(510_000, 'implementer')).toContain('session-watch: context 510k');
    expect(fires(810_000, '')).toContain('URGENT');
    expect(fires(510_000, 'nonsense')).toContain('session-watch: context 510k');
  });

  test('lead bands start at 200k and 300k', () => {
    expect(fires(190_000, 'lead')).toBe('');
    expect(fires(210_000, 'lead')).toContain('session-watch: context 210k');
    expect(fires(310_000, 'lead')).toContain('URGENT');
  });

  test('worker bands start at 150k and 250k', () => {
    expect(fires(140_000, 'worker')).toBe('');
    expect(fires(160_000, 'worker')).toContain('session-watch: context 160k');
    expect(fires(260_000, 'worker')).toContain('URGENT');
  });

  test('cost thresholds follow the role', () => {
    // Fable 5.2 output is $40 per million tokens.
    const costOf = (dollars: number, role: string) => {
      rmSync(join(home, 'state'), { recursive: true, force: true });
      const line = JSON.parse(usageLine('msg_C', 1000, 'claude-fable-5-2'));
      line.message.usage.output_tokens = (dollars / 40) * 1_000_000;
      writeFileSync(transcript, `${JSON.stringify(line)}\n`);
      return text(prompt(as(role)));
    };
    expect(costOf(250, 'implementer')).toBe('');
    expect(costOf(250, 'lead')).toContain('session-watch: context');
    expect(costOf(250, 'lead')).not.toContain('URGENT');
    expect(costOf(480, 'lead')).not.toContain('URGENT');
    expect(costOf(480, 'worker')).toContain('URGENT');
    expect(costOf(650, 'lead')).toContain('URGENT');
    expect(costOf(650, 'implementer')).toContain('session-watch: context');
    expect(costOf(1600, 'implementer')).toContain('URGENT');
  });

  test('a role-prefixed config key beats the plain one for that role only', () => {
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(
      join(home, '.config', 'agentkit', 'config.yaml'),
      'session-watch:\n  soft-context-tokens: 400k\n  lead-soft-context-tokens: 100k\n',
    );
    expect(fires(120_000, 'lead')).toContain('session-watch: context 120k');
    expect(fires(120_000, 'worker')).toBe('');
    expect(fires(450_000, 'implementer')).toContain('session-watch: context 450k');
  });
});

describe('throttling', () => {
  const slow = { AGENTKIT_SESSION_WATCH_EVERY_CALLS: '4', AGENTKIT_SESSION_WATCH_EVERY_SECONDS: '3600' };

  test('between checks calls only count; the Nth call does the work', () => {
    setContext(100_000);
    expect(tool(slow).stdout).toBe('');
    setContext(300_000);
    expect(tool(slow).stdout).toBe('');
    expect(tool(slow).stdout).toBe('');
    expect(tool(slow).stdout).toBe('');
    expect(stateOf()).toContain('CTX=100000');
    expect(text(tool(slow))).toContain('session-watch: context 300k');
  });

  test('elapsed time also triggers a check', () => {
    setContext(100_000);
    tool(slow);
    setContext(300_000);
    expect(tool({ ...slow, AGENTKIT_SESSION_WATCH_EVERY_SECONDS: '0' }).json).not.toBeNull();
  });

  test('a throttled call is fast', () => {
    setContext(100_000);
    tool(slow);
    const start = performance.now();
    tool(slow);
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe('switches and output shape', () => {
  test('a disabled session writes no state file', () => {
    const state = join(home, 'state', 'session-watch', 's1.state');
    setContext(500_000);
    expect(prompt({ AGENTKIT_SESSION_WATCH_ENABLED: 'false' }).stdout).toBe('');
    expect(existsSync(state)).toBe(false);
    spawnSync('git', ['-C', project, 'config', 'agentkit.sessionwatch.enabled', 'false']);
    expect(prompt().stdout).toBe('');
    expect(existsSync(state)).toBe(false);
  });

  test('AGENTKIT_SKIP_HOOKS, config and env each disable it', () => {
    setContext(500_000);
    expect(prompt({ AGENTKIT_SKIP_HOOKS: 'session-watch' }).stdout).toBe('');
    expect(prompt({ AGENTKIT_SKIP_HOOKS: 'all' }).stdout).toBe('');
    expect(prompt({ AGENTKIT_SESSION_WATCH_ENABLED: 'false' }).stdout).toBe('');
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), 'session-watch:\n  enabled: false\n');
    expect(prompt().stdout).toBe('');
  });

  test('output is a hookSpecificOutput whose event name matches, with no decision key', () => {
    setContext(500_000);
    const out = tool();
    expect(out.json.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(Object.keys(out.json)).toEqual(['hookSpecificOutput']);
    expect(text(out).length).toBeLessThan(10_000);
    setContext(500_000);
    rmSync(join(home, 'state'), { recursive: true });
    expect(prompt().json.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
  });

  test('missing or unreadable transcript is a silent no-op', () => {
    const r = exec(watch, { session_id: 's1', hook_event_name: 'UserPromptSubmit', transcript_path: '/nonexistent', cwd: project });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});

describe('handoff path', () => {
  const compactPath = (cwd: string, env: Record<string, string> = {}) =>
    exec(compact, { session_id: 's1', hook_event_name: 'PreCompact', cwd }, env).stdout;

  test('inside a git repo it lives under the repo root, even from a subdirectory', () => {
    mkdirSync(join(project, 'sub'));
    expect(compactPath(join(project, 'sub'))).toContain(join(project, '.agentkit', 'handoff.md'));
  });

  test('outside a git repo it falls back to a per-directory file under the home', () => {
    const plain = mkdtempSync(join(tmpdir(), 'agentkit-sw-plain-'));
    try {
      const out = compactPath(plain);
      expect(out).toContain(join(home, '.agentkit', 'handoff', `${plain.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-/, '')}.md`));
      expect(out).not.toContain(join(plain, '.agentkit'));
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test('an absolute or parent config path falls back to the default', () => {
    mkdirSync(join(project, '.agentkit'), { recursive: true });
    const config = join(project, '.agentkit', 'config.yaml');
    for (const bad of ['/tmp/outside.md', '../outside.md']) {
      writeFileSync(config, `session-watch:\n  handoff-path: ${bad}\n`);
      const out = compactPath(project);
      expect(out).toContain(join(project, '.agentkit', 'handoff.md'));
      expect(out).not.toContain('outside');
    }
  });

  test('AGENTKIT_HANDOFF_PATH overrides both and is what SessionStart reads', () => {
    const custom = join(home, 'memory', 'lead-handoff.md');
    mkdirSync(dirname(custom), { recursive: true });
    writeFileSync(custom, 'lead handoff body');
    expect(compactPath(project, { AGENTKIT_HANDOFF_PATH: custom })).toContain(custom);
    const r = exec(handoffHook, { session_id: 's1', hook_event_name: 'SessionStart', source: 'startup', cwd: '/' }, { AGENTKIT_HANDOFF_PATH: custom });
    expect(r.json.hookSpecificOutput.additionalContext).toContain('lead handoff body');
  });
});

describe('PreCompact', () => {
  test('stdout instructs the summary to keep the handoff path, work in flight and decisions', () => {
    const r = exec(compact, { session_id: 's1', hook_event_name: 'PreCompact', trigger: 'auto', cwd: project });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(join(project, '.agentkit', 'handoff.md'));
    expect(r.stdout).toContain('work in flight');
    expect(r.stdout).toContain('decision');
    expect(r.json).toBeNull();
  });

  test('it is silent when disabled', () => {
    const r = exec(compact, { session_id: 's1', hook_event_name: 'PreCompact', cwd: project }, { AGENTKIT_SKIP_HOOKS: 'session-watch' });
    expect(r.stdout).toBe('');
  });
});

describe('SessionStart handoff injection', () => {
  const handoff = () => join(project, '.agentkit', 'handoff.md');
  const start = (source: string, env: Record<string, string> = {}) =>
    exec(handoffHook, { session_id: 's1', hook_event_name: 'SessionStart', source, cwd: project }, env);

  beforeEach(() => {
    mkdirSync(dirname(handoff()), { recursive: true });
    writeFileSync(handoff(), '# Handoff\nLive state: deploy pending\n');
  });

  test.each(['startup', 'resume', 'compact'])('source %s injects the file under a one-line header', (source) => {
    const r = start(source);
    expect(r.json.hookSpecificOutput.hookEventName).toBe('SessionStart');
    const body = r.json.hookSpecificOutput.additionalContext as string;
    expect(body.split('\n')[0]).toContain(handoff());
    expect(body).toContain('Live state: deploy pending');
    expect(Object.keys(r.json)).toEqual(['hookSpecificOutput']);
  });

  test.each(['clear', 'fork'])('source %s injects nothing', (source) => {
    expect(start(source).stdout).toBe('');
  });

  test('a handoff older than the age limit is not injected', () => {
    const old = Date.now() / 1000 - 9 * 86400;
    utimesSync(handoff(), old, old);
    expect(start('startup').stdout).toBe('');
    expect(start('startup', { AGENTKIT_SESSION_WATCH_HANDOFF_DAYS: '30' }).json).not.toBeNull();
  });

  test('a long handoff is truncated to fit and says so', () => {
    writeFileSync(handoff(), `${'x'.repeat(20_000)}\nTAILMARK\n`);
    const body = start('startup', { AGENTKIT_SESSION_WATCH_HANDOFF_CHARS: '500' }).json.hookSpecificOutput
      .additionalContext as string;
    expect(body.length).toBeLessThan(1000);
    expect(body).toContain('truncated');
    expect(body).not.toContain('TAILMARK');
    const capped = start('startup', { AGENTKIT_SESSION_WATCH_HANDOFF_CHARS: '99999' }).json.hookSpecificOutput
      .additionalContext as string;
    expect(capped.length).toBeLessThan(10_000);
  });

  test('a git-tracked handoff file is not injected, an untracked one still is', () => {
    spawnSync('git', ['-C', project, 'add', '-f', '.agentkit/handoff.md']);
    expect(start('startup').stdout).toBe('');
    spawnSync('git', ['-C', project, 'rm', '-q', '--cached', '.agentkit/handoff.md']);
    expect(start('startup').json.hookSpecificOutput.additionalContext).toContain('deploy pending');
  });

  test('a git-tracked file at a custom handoff path is not injected either', () => {
    writeFileSync(join(project, 'NOTES.md'), 'committed body');
    spawnSync('git', ['-C', project, 'add', '-f', 'NOTES.md']);
    expect(start('startup', { AGENTKIT_HANDOFF_PATH: 'NOTES.md' }).stdout).toBe('');
  });

  test('no handoff file is a silent no-op, and a custom path is honoured', () => {
    rmSync(handoff());
    expect(start('startup').stdout).toBe('');
    writeFileSync(join(project, 'HANDOFF.md'), 'custom path body');
    const r = start('startup', { AGENTKIT_HANDOFF_PATH: 'HANDOFF.md' });
    expect(r.json.hookSpecificOutput.additionalContext).toContain('custom path body');
  });

  test('the skip switch disables it', () => {
    expect(start('startup', { AGENTKIT_SKIP_HOOKS: 'session-watch' }).stdout).toBe('');
  });
});

describe('portability', () => {
  // macOS ships bash 3.2: case-modifying expansions are a syntax error there.
  test('the scripts use no bash 4 case-modification expansions', () => {
    for (const file of ['session-watch.sh', 'session-watch-compact.sh', 'session-handoff.sh', join('lib', 'session-watch.sh')]) {
      expect(readFileSync(join(hooksDir, file), 'utf-8'), file).not.toMatch(/\$\{[A-Za-z_0-9]+(,,|\^\^|,|\^)\}/);
    }
  });

  test('a mixed-case suffix is read as a token count', () => {
    setContext(60_000);
    expect(text(prompt({ AGENTKIT_SESSION_WATCH_SOFT_TOKENS: '50K' }))).toContain('session-watch: context 60k');
  });
});

describe('wiring', () => {
  const settings = JSON.parse(readFileSync(join(hooksDir, 'settings.json'), 'utf-8'));
  const commands = (event: string) =>
    settings.hooks[event].flatMap((g: any) => g.hooks.map((h: any) => `${g.matcher ?? ''}|${h.command.split('/').pop()}`));

  test('settings.json wires all three scripts on the documented events', () => {
    expect(commands('UserPromptSubmit')).toContain('|session-watch.sh');
    expect(commands('PostToolUse')).toContain('|session-watch.sh');
    expect(commands('PreCompact')).toContain('|session-watch-compact.sh');
    expect(commands('SessionStart')).toContain('startup|resume|compact|session-handoff.sh');
  });

  test('the Claude plugin ships byte-identical copies', () => {
    for (const file of ['session-watch.sh', 'session-watch-compact.sh', 'session-handoff.sh']) {
      expect(readFileSync(join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', file), 'utf-8')).toBe(
        readFileSync(join(hooksDir, file), 'utf-8'),
      );
    }
    for (const file of ['session-watch.sh', 'session-watch.jq', 'session-watch-prices.json']) {
      expect(readFileSync(join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'lib', file), 'utf-8')).toBe(
        readFileSync(join(hooksDir, 'lib', file), 'utf-8'),
      );
    }
  });
});

describe('statusline segment', () => {
  test('prints context percent, cost and the 5h limit when present, and nothing otherwise', () => {
    const script = join(repoRoot, 'tools', 'session-watch-statusline');
    const run = (input: unknown) => spawnSync('bash', [script], { input: JSON.stringify(input), encoding: 'utf-8' }).stdout;
    expect(
      run({ context_window: { used_percentage: 61.4 }, cost: { total_cost_usd: 12.3456 }, rate_limits: { five_hour: { used_percentage: 8 } } }),
    ).toBe('ctx 61% · $12.35 · 5h 8%\n');
    expect(run({ context_window: { used_percentage: 5 } })).toBe('ctx 5%\n');
    expect(run({})).toBe('\n');
  });
});
