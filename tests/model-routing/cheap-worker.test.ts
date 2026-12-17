import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const tool = join(repoRoot, 'tools', 'cheap-worker');
const bash = Bun.which('bash') ?? '/bin/bash';

const SECRET = 'sk-test-secret-value';

let work: string;
let home: string;
let stubBin: string;
let calls: string;
let envDump: string;

// A million of each token class makes the expected dollars equal the price per million.
const fixture = {
  result: 'merged main into the branch, tests green',
  num_turns: 7,
  duration_api_ms: 4200,
  modelUsage: {
    'worker-model': {
      inputTokens: 1_000_000,
      cacheReadInputTokens: 2_000_000,
      cacheCreationInputTokens: 1_000_000,
      outputTokens: 500_000,
    },
  },
};
// 1M*0.06 + 2M*0.003 + 1M*0.075 + 0.5M*0.24
const WORKER_USD = 0.261;
// 1M*2 + 2M*0.10 + 1M*2.50 + 0.5M*10
const REFERENCE_USD = 9.7;

const slimDefault = () => join(home, '.config', 'agentkit', 'cheap-worker', 'claude');

function writeSettings(dir: string, settings: object): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
}

const guardHooks = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'true' }] }] } };

beforeEach(() => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'agentkit-cheap-worker-')));
  home = join(work, 'home');
  stubBin = join(work, 'bin');
  calls = join(work, 'claude-calls.log');
  envDump = join(work, 'claude-env.txt');
  mkdirSync(home, { recursive: true });
  mkdirSync(stubBin, { recursive: true });
  writeFileSync(join(work, 'fixture.json'), JSON.stringify(fixture));
  writeSettings(slimDefault(), guardHooks);
  stubClaude(`cat ${join(work, 'fixture.json')}`);
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

// Records argv and the worker environment, then prints what the test wants claude to print.
function stubClaude(emit: string, exitCode = 0): void {
  const path = join(stubBin, 'claude');
  writeFileSync(
    path,
    `#!/usr/bin/env bash
{
  printf 'ARGV:'; printf ' [%s]' "$@"; printf '\\n'
  printf 'BASE=%s MODEL=%s TOKEN=%s CFG=%s CTX=%s\\n' "$ANTHROPIC_BASE_URL" "$ANTHROPIC_MODEL" \\
    "$ANTHROPIC_AUTH_TOKEN" "\${CLAUDE_CONFIG_DIR:-}" "\${CLAUDE_CODE_MAX_CONTEXT_TOKENS:-}"
  printf 'JOBENV=%s|%s\\n' "\${JOB_FLAG:-}" "\${OTHER:-}"
  printf 'SUBAGENT=%s APIKEY=%s\\n' "$CLAUDE_CODE_SUBAGENT_MODEL" "\${ANTHROPIC_API_KEY:-unset}"
} >>${calls}
env >${envDump}
cp "\${CLAUDE_CONFIG_DIR:-/nonexistent}/CLAUDE.md" ${join(work, 'seen-claude.md')} 2>/dev/null
${emit}
exit ${exitCode}
`,
  );
  chmodSync(path, 0o755);
}

const baseEnv = (): Record<string, string> => ({
  CHEAP_WORKER_BASE_URL: 'https://llm.example.test/anthropic',
  CHEAP_WORKER_MODEL: 'worker-model',
  CHEAP_WORKER_API_KEY: SECRET,
  CHEAP_WORKER_PRICE_IN: '0.06',
  CHEAP_WORKER_PRICE_CACHE: '0.003',
  CHEAP_WORKER_PRICE_CACHE_WRITE: '0.075',
  CHEAP_WORKER_PRICE_OUT: '0.24',
});

function without(env: Record<string, string>, ...names: string[]): Record<string, string> {
  const copy = { ...env };
  for (const name of names) delete copy[name];
  return copy;
}

function run(args: string[], env: Record<string, string> = baseEnv(), path = `${stubBin}:${process.env.PATH ?? ''}`) {
  // An open umask, so a private file is the tool's doing and not the caller's.
  return spawnSync(bash, ['-c', 'umask 022; exec "$0" "$@"', bash, tool, ...args], {
    encoding: 'utf-8',
    cwd: work,
    env: { PATH: path, HOME: home, CHEAP_WORKER_CONFIG: join(work, 'absent.env'), ...env },
  });
}

const stateDir = () => join(home, '.local', 'state', 'cheap-worker');
const ledgerPath = () => join(stateDir(), 'ledger.jsonl');
const ledgerLines = () =>
  readFileSync(ledgerPath(), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
const workerEnv = () => readFileSync(envDump, 'utf-8').split('\n');
const workerEnvNames = () => workerEnv().map((l) => l.split('=')[0]);
const mode = (path: string) => statSync(path).mode & 0o777;

describe('cheap-worker run', () => {
  test('writes one ledger line with tokens, cache writes and both prices applied', () => {
    const result = run(['run', 'merge-main', 'Bash(git:*)', 'merge main into the branch']);
    expect(result.status, result.stderr).toBe(0);

    const [line] = ledgerLines();
    expect(line).toMatchObject({
      label: 'merge-main',
      model: 'worker-model',
      cwd: work,
      rc: 0,
      turns: 7,
      api_ms: 4200,
      in: 1_000_000,
      cache: 2_000_000,
      cache_write: 1_000_000,
      out: 500_000,
      priced: true,
      usage_missing: false,
      reference_tier: 'claude-sonnet-5.5',
      result: fixture.result,
    });
    expect(line.worker_usd).toBeCloseTo(WORKER_USD, 9);
    expect(line.reference_usd).toBeCloseTo(REFERENCE_USD, 9);
    expect(result.stdout.trim()).toBe(JSON.stringify(line));
  });

  test('a cache write price changes the cost', () => {
    run(['run', 'x', 'Read', 'p'], { ...baseEnv(), CHEAP_WORKER_PRICE_CACHE_WRITE: '0' });
    expect(ledgerLines()[0].worker_usd).toBeCloseTo(WORKER_USD - 0.075, 9);
  });

  test('takes prices and the reference tier from the environment rather than baking any in', () => {
    const env = {
      ...baseEnv(),
      CHEAP_WORKER_PRICE_IN: '1',
      CHEAP_WORKER_PRICE_CACHE: '0',
      CHEAP_WORKER_PRICE_CACHE_WRITE: '0',
      CHEAP_WORKER_PRICE_OUT: '2',
      CHEAP_WORKER_REF_PRICE_IN: '3',
      CHEAP_WORKER_REF_PRICE_CACHE: '0',
      CHEAP_WORKER_REF_PRICE_CACHE_WRITE: '0',
      CHEAP_WORKER_REF_PRICE_OUT: '4',
      CHEAP_WORKER_REF_LABEL: 'opus-class',
    };
    expect(run(['run', 'x', 'Bash(git:*)', 'p'], env).status).toBe(0);
    const [line] = ledgerLines();
    expect(line.worker_usd).toBeCloseTo(2, 9);
    expect(line.reference_usd).toBeCloseTo(5, 9);
    expect(line.reference_tier).toBe('opus-class');
  });

  test('hands claude the allowed tools, dontAsk mode and the one-command-per-call rule', () => {
    run(['run', 'x', 'Bash(git:*),Read', 'do the thing']);
    const argv = readFileSync(calls, 'utf-8');
    expect(argv).toContain('[--permission-mode] [dontAsk]');
    expect(argv).toContain('[--allowedTools] [Bash(git:*),Read]');
    expect(argv).toContain('do the thing');
    expect(argv).toContain('Run one command per Bash call');
    expect(argv).toContain('[--output-format] [json]');
  });

  test('records a failed job and passes its exit code through', () => {
    stubClaude(`cat ${join(work, 'fixture.json')}`, 3);
    const result = run(['run', 'broken', 'Bash(git:*)', 'p']);
    expect(result.status).toBe(3);
    expect(ledgerLines()[0].rc).toBe(3);
  });

  test('exits non-zero without a ledger line when the worker printed no JSON', () => {
    stubClaude('echo "not json"');
    const result = run(['run', 'x', 'Bash(git:*)', 'p']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no JSON result');
    expect(existsSync(ledgerPath())).toBe(false);
  });

  test('marks a job unpriced, never free, when its model has no price', () => {
    const env = without(
      baseEnv(),
      'CHEAP_WORKER_PRICE_IN',
      'CHEAP_WORKER_PRICE_CACHE',
      'CHEAP_WORKER_PRICE_CACHE_WRITE',
      'CHEAP_WORKER_PRICE_OUT',
    );
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], env);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('no price for model worker-model');
    const [line] = ledgerLines();
    expect(line.priced).toBe(false);
    expect(line.worker_usd).toBeNull();
    expect(line.reference_usd).toBeCloseTo(REFERENCE_USD, 9);
  });

  test.each([
    ['CHEAP_WORKER_PRICE_IN', 'cheap'],
    ['CHEAP_WORKER_PRICE_CACHE_WRITE', '-1'],
    ['CHEAP_WORKER_REF_PRICE_OUT', 'ten'],
    ['CHEAP_WORKER_REF_PRICE_IN', '2;touch x'],
  ])('rejects %s=%s as not a number', (name, value) => {
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], { ...baseEnv(), [name]: value });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(`${name} must be a non-negative number`);
    expect(existsSync(calls)).toBe(false);
  });

  test('rejects a partly set price set', () => {
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], without(baseEnv(), 'CHEAP_WORKER_PRICE_OUT'));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('set all of CHEAP_WORKER_PRICE_IN');
  });

  test('exits 1 when the ledger line cannot be written, and says so', () => {
    mkdirSync(ledgerPath(), { recursive: true });
    const result = run(['run', 'x', 'Bash(git:*)', 'p']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('could not append to');
  });

  test('keeps the ledger and run output private to the user', () => {
    run(['run', 'x', 'Bash(git:*)', 'p']);
    expect(mode(ledgerPath())).toBe(0o600);
    const runFiles = readdirSync(stateDir()).filter((f) => f.startsWith('run.'));
    expect(runFiles.length).toBe(2);
    for (const f of runFiles) expect(mode(join(stateDir(), f)), f).toBe(0o600);
  });
});

describe('cheap-worker usage data', () => {
  test('falls back to the top-level usage when modelUsage is absent', () => {
    writeFileSync(
      join(work, 'fixture.json'),
      JSON.stringify({
        result: 'ok',
        usage: {
          input_tokens: 1_000_000,
          cache_read_input_tokens: 2_000_000,
          cache_creation_input_tokens: 1_000_000,
          output_tokens: 500_000,
        },
      }),
    );
    run(['run', 'x', 'Read', 'p']);
    const [line] = ledgerLines();
    expect(line.cache_write).toBe(1_000_000);
    expect(line.worker_usd).toBeCloseTo(WORKER_USD, 9);
  });

  test.each([
    ['no usage fields at all', { result: 'ok' }],
    ['an empty modelUsage and no usage', { result: 'ok', modelUsage: {} }],
  ])('marks a job unpriced instead of free for %s', (_name, body) => {
    writeFileSync(join(work, 'fixture.json'), JSON.stringify(body));
    expect(run(['run', 'x', 'Read', 'p']).status).toBe(0);
    const [line] = ledgerLines();
    expect(line.usage_missing).toBe(true);
    expect(line.priced).toBe(false);
    expect(line.worker_usd).toBeNull();
    expect(line.reference_usd).toBeNull();
  });
});

describe('cheap-worker preconditions', () => {
  test('stops before any paid work when jq is missing', () => {
    const bin = join(work, 'nojq');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho started >>' + calls + '\n');
    chmodSync(join(bin, 'claude'), 0o755);
    const result = run(['run', 'x', 'Read', 'p'], baseEnv(), bin);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('jq is required');
    expect(existsSync(calls)).toBe(false);
  });

  test('stops before any paid work when claude is missing', () => {
    const result = run(['run', 'x', 'Read', 'p'], { ...baseEnv(), CHEAP_WORKER_CLAUDE_BIN: 'no-such-claude' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no-such-claude was not found');
    expect(existsSync(stateDir())).toBe(false);
  });

  test('refuses to run a worker whose config dir has no guard hooks', () => {
    for (const settings of [null, {}, { hooks: {} }, { hooks: { PreToolUse: [] } }]) {
      const dir = join(work, 'bare');
      rmSync(dir, { recursive: true, force: true });
      if (settings) writeSettings(dir, settings);
      else mkdirSync(dir, { recursive: true });
      const result = run(['run', 'x', 'Read', 'p'], { ...baseEnv(), CHEAP_WORKER_CONFIG_DIR: dir });
      expect(result.status, JSON.stringify(settings)).toBe(2);
      expect(result.stderr).toContain('has no PreToolUse hooks');
      expect(result.stderr).toContain('Guards that come only from plugins are not counted');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test('CHEAP_WORKER_ALLOW_NO_HOOKS=1 is the explicit way past it', () => {
    const dir = join(work, 'bare');
    mkdirSync(dir, { recursive: true });
    const result = run(['run', 'x', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_CONFIG_DIR: dir,
      CHEAP_WORKER_ALLOW_NO_HOOKS: '1',
    });
    expect(result.status, result.stderr).toBe(0);
  });

  test('the hooks check reads the normal config dir in FULL mode', () => {
    const result = run(['run', 'x', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_FULL: '1',
      CLAUDE_CONFIG_DIR: join(work, 'main-claude'),
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(join(work, 'main-claude', 'settings.json'));
  });
});

describe('cheap-worker --model', () => {
  const pricesFile = () => join(work, 'prices.txt');

  test('runs the job on the named model and prices it from the table', () => {
    writeFileSync(pricesFile(), '# id in cache cache_write out\nbig-model 1 0.5 2 4\n');
    const result = run(['run', '--model', 'big-model', 'read', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICES_FILE: pricesFile(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(calls, 'utf-8')).toContain('MODEL=big-model');
    const [line] = ledgerLines();
    expect(line.model).toBe('big-model');
    expect(line.priced).toBe(true);
    // 1M*1 + 2M*0.5 + 1M*2 + 0.5M*4
    expect(line.worker_usd).toBeCloseTo(6, 9);
  });

  test('the environment price belongs to the default model only', () => {
    expect(run(['run', '--model', 'other-model', 'x', 'Read', 'p']).status).toBe(0);
    expect(ledgerLines()[0].priced).toBe(false);
    expect(ledgerLines()[0].worker_usd).toBeNull();
  });

  test('without the flag the configured model and its price apply', () => {
    run(['run', 'x', 'Read', 'p']);
    expect(readFileSync(calls, 'utf-8')).toContain('MODEL=worker-model');
    expect(ledgerLines()[0].worker_usd).toBeCloseTo(WORKER_USD, 9);
  });

  test('a model absent from the table stays unpriced', () => {
    writeFileSync(pricesFile(), 'big-model 1 0.5 2 4\n');
    run(['run', '--model', 'mystery', 'x', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICES_FILE: pricesFile(),
    });
    expect(ledgerLines()[0].priced).toBe(false);
  });

  test('rejects a malformed table price', () => {
    writeFileSync(pricesFile(), 'big-model 1 free 2 4\n');
    const result = run(['run', '--model', 'big-model', 'x', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICES_FILE: pricesFile(),
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("must be four numbers (IN CACHE CACHE_WRITE OUT), got 'free'");
  });

  test('--model with no value is a usage error', () => {
    expect(run(['run', '--model']).status).toBe(2);
  });
});

describe('cheap-worker --env', () => {
  test('puts the variables in the worker environment, in either order with --model', () => {
    const result = run([
      'run', '--env', 'JOB_FLAG=2', '--model', 'worker-model', '--env', 'OTHER=a b', 'x', 'Read', 'p',
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(calls, 'utf-8')).toContain('JOBENV=2|a b');
  });

  test('never reaches the claude argv or the ledger as a command prefix', () => {
    run(['run', '--env', 'JOB_FLAG=2', 'x', 'Read', 'p']);
    expect(readFileSync(calls, 'utf-8').split('\n')[0]).not.toContain('JOB_FLAG');
    expect(readFileSync(ledgerPath(), 'utf-8')).not.toContain('JOB_FLAG');
  });

  test('is unset when not asked for', () => {
    run(['run', 'x', 'Read', 'p']);
    expect(readFileSync(calls, 'utf-8')).toContain('JOBENV=|');
  });

  test('rejects a malformed pair without echoing its value', () => {
    for (const bad of ['NOEQUALS', '1BAD=x', '=x']) {
      const result = run(['run', '--env', bad, 'x', 'Read', 'p']);
      expect(result.status, bad).toBe(2);
      expect(result.stderr, bad).toContain('--env wants KEY=VALUE');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test.each([
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_AUTH_TOKEN',
    'CHEAP_WORKER_API_KEY',
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_USE_BEDROCK',
    'BASH_ENV',
    'ENV',
    'PATH',
    'HOME',
    'IFS',
    'PS4',
    'XDG_CONFIG_HOME',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'SHELLOPTS',
    'BASHOPTS',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'all_proxy',
    'no_proxy',
    'NODE_OPTIONS',
    'NODE_TLS_REJECT_UNAUTHORIZED',
    'NODE_EXTRA_CA_CERTS',
    'BUN_CONFIG_REGISTRY',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'REQUESTS_CA_BUNDLE',
    'CURL_CA_BUNDLE',
    'AWS_CA_BUNDLE',
  ])('refuses --env %s', (name) => {
    const result = run(['run', '--env', `${name}=x`, 'x', 'Read', 'p']);
    expect(result.status, name).toBe(2);
    expect(result.stderr, name).toContain(`--env cannot set ${name}`);
    expect(existsSync(calls)).toBe(false);
  });

  test.each(['JOB_FLAG', 'OTHER', 'MY_LIMIT', 'CASE_ID', 'SCRATCH_DIR'])('still allows an ordinary variable: %s', (name) => {
    const result = run(['run', '--env', `${name}=1`, 'x', 'Read', 'p']);
    expect(result.status, result.stderr).toBe(0);
  });

  test('a BASH_ENV script is never run by the tool or the worker', () => {
    const canary = join(work, 'bash-env-ran');
    const script = join(work, 'bash-env.sh');
    writeFileSync(script, `touch ${canary}\n`);
    const result = run(['run', '--env', `BASH_ENV=${script}`, 'x', 'Read', 'p']);
    expect(result.status).toBe(2);
    expect(existsSync(canary)).toBe(false);
    expect(existsSync(calls)).toBe(false);
  });
});

describe('cheap-worker worker environment', () => {
  const ambient = {
    CHEAP_WORKER_KEY_CMD: 'printf from-vault',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Gateway: gateway-secret',
    ANTHROPIC_FOUNDRY_API_KEY: 'foundry-secret',
    ANTHROPIC_API_KEY: 'sk-ant-real',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
  };

  test.each(['claude', 'run'])('%s drops every ambient credential and provider switch', (sub) => {
    const args = sub === 'run' ? ['run', 'x', 'Read', 'p'] : ['claude', '-p', 'hi'];
    expect(run(args, { ...baseEnv(), ...ambient }).status).toBe(0);
    const names = workerEnvNames();
    for (const gone of [
      'CHEAP_WORKER_API_KEY',
      'CHEAP_WORKER_KEY_CMD',
      'ANTHROPIC_CUSTOM_HEADERS',
      'ANTHROPIC_FOUNDRY_API_KEY',
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
    ]) {
      expect(names, gone).not.toContain(gone);
    }
    const dump = workerEnv().join('\n');
    expect(dump).not.toContain('gateway-secret');
    expect(dump).not.toContain('foundry-secret');
    expect(dump).not.toContain('sk-ant-real');
    expect(workerEnv()).toContain('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1');
    expect(workerEnv()).toContain('ANTHROPIC_BASE_URL=https://llm.example.test/anthropic');
    expect(workerEnv()).toContain(`ANTHROPIC_AUTH_TOKEN=${SECRET}`);
  });

  test('the tool never prints the key and never writes it to disk', () => {
    const result = run(['run', 'x', 'Read', 'p']);
    expect(result.stdout).not.toContain(SECRET);
    expect(result.stderr).not.toContain(SECRET);
    for (const f of readdirSync(stateDir())) {
      expect(readFileSync(join(stateDir(), f), 'utf-8'), f).not.toContain(SECRET);
    }
    expect(readFileSync(calls, 'utf-8').split('\n')[0]).not.toContain(SECRET);
  });

  test('a failing launch does not print the key either', () => {
    const result = run(['run', 'x', 'Read', 'p'], { ...baseEnv(), CHEAP_WORKER_PRICE_IN: 'bad' });
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  });
});

describe('cheap-worker key handling', () => {
  test('a missing key fails loudly before claude starts', () => {
    const env = without(baseEnv(), 'CHEAP_WORKER_API_KEY');
    for (const args of [['claude', '--version'], ['run', 'x', 'Bash(git:*)', 'p']]) {
      const result = run(args, env);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('no API key');
      expect(result.stderr).toContain('CHEAP_WORKER_API_KEY');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test('reads the key from a command when no key is set', () => {
    const env = { ...without(baseEnv(), 'CHEAP_WORKER_API_KEY'), CHEAP_WORKER_KEY_CMD: 'printf from-vault' };
    expect(run(['claude', '--version'], env).status).toBe(0);
    expect(readFileSync(calls, 'utf-8')).toContain('TOKEN=from-vault');
  });

  test('runs the key command once per job', () => {
    const counter = join(work, 'key-calls');
    const env = {
      ...without(baseEnv(), 'CHEAP_WORKER_API_KEY'),
      CHEAP_WORKER_KEY_CMD: `echo x >>${counter}; printf from-vault`,
    };
    run(['run', 'x', 'Read', 'p'], env);
    expect(readFileSync(counter, 'utf-8').trim().split('\n').length).toBe(1);
  });

  test('an explicit key wins over the key command', () => {
    run(['claude', '--version'], { ...baseEnv(), CHEAP_WORKER_KEY_CMD: 'printf from-vault' });
    expect(readFileSync(calls, 'utf-8')).toContain(`TOKEN=${SECRET}`);
  });

  test('a key command that fails or prints nothing is an error, not an empty key', () => {
    const env = without(baseEnv(), 'CHEAP_WORKER_API_KEY');
    for (const cmd of ['exit 7', 'true', 'printf null']) {
      const result = run(['claude', '--version'], { ...env, CHEAP_WORKER_KEY_CMD: cmd });
      expect(result.status, cmd).toBe(1);
      expect(result.stderr, cmd).toContain('CHEAP_WORKER_KEY_CMD');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test('a missing endpoint or model fails loudly', () => {
    for (const name of ['CHEAP_WORKER_BASE_URL', 'CHEAP_WORKER_MODEL']) {
      const result = run(['claude', '--version'], without(baseEnv(), name));
      expect(result.status, name).toBe(2);
      expect(result.stderr, name).toContain(`${name} is not set`);
    }
  });
});

describe('cheap-worker claude', () => {
  test('points claude at the endpoint, model and a slim config dir', () => {
    expect(run(['claude', '-p', 'hi']).status).toBe(0);
    const log = readFileSync(calls, 'utf-8');
    expect(log).toContain('BASE=https://llm.example.test/anthropic MODEL=worker-model');
    expect(log).toContain(`CFG=${slimDefault()}`);
    expect(log).toContain('SUBAGENT=worker-model APIKEY=unset');
    expect(log).toContain('[--strict-mcp-config] [--mcp-config] [{"mcpServers":{}}] [-p] [hi]');
  });

  test('FULL keeps the normal Claude config and skips the slim flags', () => {
    run(['claude', '-p', 'hi'], { ...baseEnv(), CHEAP_WORKER_FULL: '1' });
    const log = readFileSync(calls, 'utf-8');
    expect(log).toContain('CFG= ');
    expect(log).not.toContain('--strict-mcp-config');
  });

  test('CONFIG_DIR, MCP_CONFIG and MAX_CONTEXT are honoured', () => {
    run(['claude'], {
      ...baseEnv(),
      CHEAP_WORKER_CONFIG_DIR: join(work, 'slim'),
      CHEAP_WORKER_MCP_CONFIG: '{"mcpServers":{"a":{}}}',
      CHEAP_WORKER_MAX_CONTEXT: '1000',
    });
    const log = readFileSync(calls, 'utf-8');
    expect(log).toContain(`CFG=${join(work, 'slim')} CTX=1000`);
    expect(log).toContain('[{"mcpServers":{"a":{}}}]');
  });
});

describe('cheap-worker house rules', () => {
  let rules: string;
  const slimDir = () => join(work, 'slim');
  const claudeMd = () => join(slimDir(), 'CLAUDE.md');
  const env = () => ({ ...baseEnv(), CHEAP_WORKER_CONFIG_DIR: slimDir(), CHEAP_WORKER_RULES_DIR: rules });
  const START = '<!-- cheap-worker:start (managed: regenerated on every launch) -->';
  const END = '<!-- cheap-worker:end -->';

  beforeEach(() => {
    rules = join(work, 'rules');
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, 'coding-standards.md'), '# coding\n');
    writeFileSync(join(rules, 'issue-tracking.md'), '# issues\n');
    writeFileSync(join(rules, 'notes.txt'), 'not a rule\n');
  });

  test('the worker starts with every installed rule imported into its instructions', () => {
    expect(run(['claude'], env()).status).toBe(0);
    const seen = readFileSync(join(work, 'seen-claude.md'), 'utf-8');
    expect(seen).toContain(`@${join(rules, 'coding-standards.md')}`);
    expect(seen).toContain(`@${join(rules, 'issue-tracking.md')}`);
    expect(seen).not.toContain('notes.txt');
    for (const line of seen.split('\n').filter((l) => l.startsWith('@'))) {
      expect(existsSync(line.slice(1)), line).toBe(true);
    }
  });

  test('carries the machine rules a worker must not drop', () => {
    run(['claude'], env());
    const text = readFileSync(claudeMd(), 'utf-8').replace(/\s+/g, ' ');
    for (const rule of [
      'same rules as the main agent, no fewer',
      '**Identity.**',
      '**Git workflow.** Never commit to the default branch',
      'Never amend, rebase or force-push',
      '**Secrets.**',
      '**Heavy work.**',
      '**Production.** No deploys',
      'Never weaken an assertion',
      'never route around the hook',
    ]) {
      expect(text, rule).toContain(rule);
    }
  });

  test('picks up a rule installed later and keeps the owner text around the block', () => {
    run(['claude'], env());
    writeFileSync(claudeMd(), `HEAD\n${readFileSync(claudeMd(), 'utf-8')}\nOWNER TAIL\n`);
    writeFileSync(join(rules, 'writing-discipline.md'), '# prose\n');
    run(['claude'], env());
    const text = readFileSync(claudeMd(), 'utf-8');
    expect(text).toContain(`@${join(rules, 'writing-discipline.md')}`);
    expect(text).toContain('OWNER TAIL');
    expect(text.startsWith('HEAD\n')).toBe(true);
    expect(text.match(/cheap-worker:start/g)?.length).toBe(1);
  });

  // init writes the block on line 1, and BSD head rejects the zero-line prefix
  // that a naive splice asks for, so every macOS launch printed an error.
  test('refreshing a block that starts on the first line is silent', () => {
    run(['claude'], env());
    expect(readFileSync(claudeMd(), 'utf-8').startsWith(START)).toBe(true);
    const refresh = run(['claude'], env());
    expect(refresh.status, refresh.stderr).toBe(0);
    expect(refresh.stderr).not.toContain('head:');
    expect(readFileSync(claudeMd(), 'utf-8').startsWith(START)).toBe(true);
  });

  test('a refresh keeps the file mode and leaves no temp files behind', () => {
    run(['claude'], env());
    chmodSync(claudeMd(), 0o640);
    run(['claude'], env());
    expect(mode(claudeMd())).toBe(0o640);
    expect(readdirSync(slimDir()).filter((f) => f.startsWith('CLAUDE.md.'))).toEqual([]);
  });

  test('backslashes in the machine rules survive every refresh', () => {
    const mine = join(work, 'mine.md');
    const body = '- Path C:\\work\\new and a tab \\t, a newline \\n and a trailing slash \\\n';
    writeFileSync(mine, body);
    const withRules = { ...env(), CHEAP_WORKER_MACHINE_RULES: mine };
    run(['claude'], withRules);
    run(['claude'], withRules);
    run(['claude'], withRules);
    expect(readFileSync(claudeMd(), 'utf-8')).toContain(body);
  });

  test.each([
    ['a start marker with no end marker', `${START}\nhalf a block\n`],
    ['an end marker with no start marker', `half a block\n${END}\n`],
    ['markers in the wrong order', `${END}\nmiddle\n${START}\n`],
  ])('refuses to guess with %s, and leaves the file alone', (_name, content) => {
    mkdirSync(slimDir(), { recursive: true });
    writeFileSync(claudeMd(), content);
    const result = run(['claude'], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('only one of the cheap-worker start and end markers');
    expect(readFileSync(claudeMd(), 'utf-8')).toBe(content);
    expect(existsSync(calls)).toBe(false);
  });

  test('leaves a hand-written CLAUDE.md alone and says it has no managed block', () => {
    mkdirSync(slimDir(), { recursive: true });
    writeFileSync(claudeMd(), 'my own rules\n');
    const result = run(['claude'], env());
    expect(readFileSync(claudeMd(), 'utf-8')).toBe('my own rules\n');
    expect(result.stderr).toContain('has no managed block');
  });

  test('init --force rewrites it and prints the path', () => {
    mkdirSync(slimDir(), { recursive: true });
    writeFileSync(claudeMd(), 'my own rules\n');
    const result = run(['init', '--force'], env());
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(claudeMd());
    expect(readFileSync(claudeMd(), 'utf-8')).toContain('cheap-worker:start');
  });

  test('init rejects an argument it does not know', () => {
    for (const args of [['init', '--forse'], ['init', '--force', 'extra'], ['init', 'x']]) {
      expect(run(args, env()).status, args.join(' ')).toBe(2);
    }
    expect(existsSync(claudeMd())).toBe(false);
  });

  test('a machine-rules file replaces the built-in section', () => {
    writeFileSync(join(work, 'mine.md'), '## Machine rules\n\n- Sign commits as Example Owner.\n');
    run(['claude'], { ...env(), CHEAP_WORKER_MACHINE_RULES: join(work, 'mine.md') });
    const text = readFileSync(claudeMd(), 'utf-8');
    expect(text).toContain('Sign commits as Example Owner.');
    expect(text).not.toContain('**Heavy work.**');
    expect(text).toContain(`@${join(rules, 'coding-standards.md')}`);
  });

  test('an unreadable machine-rules file stops the worker before it starts', () => {
    const result = run(['claude'], { ...env(), CHEAP_WORKER_MACHINE_RULES: join(work, 'gone.md') });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('CHEAP_WORKER_MACHINE_RULES is not a readable file');
    expect(existsSync(calls)).toBe(false);
  });

  test('FULL leaves the owner config alone and writes nothing', () => {
    run(['claude'], { ...env(), CHEAP_WORKER_FULL: '1' });
    expect(existsSync(claudeMd())).toBe(false);
  });

  test('FULL strips the auth env from the owner settings.json so it cannot override the worker endpoint', () => {
    const dir = join(home, '.claude');
    writeSettings(dir, {
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317',
        ANTHROPIC_AUTH_TOKEN: 'pool-token',
        CLAUDE_CODE_OAUTH_TOKEN: 'owner-token',
        ANTHROPIC_MODEL: 'owner-model',
        KEEP_ME: 'keep',
      },
      permissions: { allow: ['Bash(ls)'] },
    });
    run(['claude'], { ...baseEnv(), CHEAP_WORKER_FULL: '1' }, `${stubBin}:/usr/bin:${process.env.PATH ?? ''}`);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf-8'));
    // Restored intact after the job: the strip only lasts for the worker's own launch.
    expect(settings.env).toEqual({
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317',
      ANTHROPIC_AUTH_TOKEN: 'pool-token',
      CLAUDE_CODE_OAUTH_TOKEN: 'owner-token',
      ANTHROPIC_MODEL: 'owner-model',
      KEEP_ME: 'keep',
    });
    expect(settings.permissions).toEqual({ allow: ['Bash(ls)'] });
    expect(readFileSync(calls, 'utf-8')).toContain('BASE=https://llm.example.test/anthropic MODEL=worker-model');
  });

  test('the slim config dir auth env is stripped the same way', () => {
    writeSettings(slimDefault(), {
      ...guardHooks,
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317', ANTHROPIC_AUTH_TOKEN: 'pool-token', KEEP_ME: 'keep' },
    });
    run(['claude', '-p', 'hi'], baseEnv(), `${stubBin}:/usr/bin:${process.env.PATH ?? ''}`);
    const settings = JSON.parse(readFileSync(join(slimDefault(), 'settings.json'), 'utf-8'));
    expect(settings.env).toEqual({ KEEP_ME: 'keep' });
  });

  // Project settings outrank the worker's config dir; from $HOME the project dir is the owner's ~/.claude.
  const runFrom = (cwd: string) =>
    spawnSync(bash, ['-c', 'exec "$0" "$@"', bash, tool, 'claude', '-p', 'hi'], {
      encoding: 'utf-8',
      cwd,
      env: { PATH: `${stubBin}:/usr/bin:${process.env.PATH ?? ''}`, HOME: home, ...baseEnv() },
    });

  test('a project settings.json carrying auth env cannot reach the worker', () => {
    writeSettings(join(home, '.claude'), {
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317', ANTHROPIC_AUTH_TOKEN: 'pool-token' },
    });
    runFrom(home);
    expect(readFileSync(calls, 'utf-8')).toContain('[--setting-sources] [user]');
  });

  test('a project settings.json without auth env still loads, so repo guard hooks apply', () => {
    writeSettings(join(home, '.claude'), { env: { KEEP_ME: 'keep' }, ...guardHooks });
    runFrom(home);
    expect(readFileSync(calls, 'utf-8')).not.toContain('--setting-sources');
  });
});

describe('cheap-worker config file', () => {
  const configFile = () => join(work, 'cheap-worker.env');
  const bare = () => ({ CHEAP_WORKER_CONFIG: configFile() });

  test('supplies settings, and the environment wins over it', () => {
    writeFileSync(
      configFile(),
      [
        '# endpoint for the cheap tier',
        'BASE_URL=https://from-file.example.test',
        'CHEAP_WORKER_MODEL="file-model"',
        'API_KEY=file-key',
      ].join('\n'),
    );
    run(['claude'], { ...bare(), CHEAP_WORKER_MODEL: 'env-model' });
    expect(readFileSync(calls, 'utf-8')).toContain(
      'BASE=https://from-file.example.test MODEL=env-model TOKEN=file-key',
    );
  });

  test.each([
    ['double quotes', 'API_KEY="the-key"'],
    ['single quotes', "API_KEY='the-key'"],
    ['no quotes', 'API_KEY=the-key'],
    ['CRLF line ends', 'API_KEY=the-key\r'],
    ['spaces around the key name', '  API_KEY =the-key'],
  ])('reads a value with %s the same way', (_name, line) => {
    writeFileSync(configFile(), `BASE_URL=https://x.test\r\nMODEL=m\n${line}\n`);
    run(['claude'], bare());
    expect(readFileSync(calls, 'utf-8')).toContain('TOKEN=the-key');
    expect(readFileSync(calls, 'utf-8')).toContain('MODEL=m ');
  });

  test('is parsed, never executed', () => {
    const canary = join(work, 'executed');
    writeFileSync(configFile(), `BASE_URL=https://x.test\nMODEL=m\nAPI_KEY=$(touch ${canary})\n`);
    run(['claude'], bare());
    expect(existsSync(canary)).toBe(false);
    expect(readFileSync(calls, 'utf-8')).toContain(`TOKEN=$(touch ${canary})`);
  });

  test('rejects a key it does not know', () => {
    writeFileSync(configFile(), 'BASE_URL=https://x.test\nMODLE=typo\n');
    const result = run(['claude'], bare());
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("line 2: unknown key 'MODLE'");
  });

  test('reports a line with no equals sign by number and never echoes it', () => {
    writeFileSync(configFile(), 'BASE_URL=https://x.test\nsk-pasted-secret-value\n');
    const result = run(['claude'], bare());
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('line 2: expected KEY=VALUE');
    expect(result.stderr).not.toContain('sk-pasted');
  });
});

describe('cheap-worker savings', () => {
  test('counts saved dollars from successful jobs only and reports failed spend apart', () => {
    run(['run', 'a', 'Bash(git:*)', 'p']);
    run(['run', 'b', 'Bash(git:*)', 'p']);
    stubClaude(`cat ${join(work, 'fixture.json')}`, 1);
    run(['run', 'c', 'Bash(git:*)', 'p']);

    const result = run(['savings']);
    expect(result.status, result.stderr).toBe(0);
    const sum = JSON.parse(result.stdout);
    expect(sum.jobs).toBe(3);
    expect(sum.ok).toBe(2);
    expect(sum.unpriced_jobs).toBe(0);
    expect(sum.reference_tiers).toEqual(['claude-sonnet-5.5']);
    expect(sum.worker_usd).toBeCloseTo(WORKER_USD * 3, 9);
    expect(sum.ok_worker_usd).toBeCloseTo(WORKER_USD * 2, 9);
    expect(sum.ok_reference_usd).toBeCloseTo(REFERENCE_USD * 2, 9);
    expect(sum.failed_worker_usd).toBeCloseTo(WORKER_USD, 9);
    expect(sum.saved_usd).toBeCloseTo((REFERENCE_USD - WORKER_USD) * 2, 9);
    expect(sum.net_saved_usd).toBeCloseTo((REFERENCE_USD - WORKER_USD) * 2 - WORKER_USD, 9);
  });

  test('keeps unpriced jobs out of the dollar totals and names their models', () => {
    run(['run', 'a', 'Read', 'p']);
    run(['run', '--model', 'mystery', 'b', 'Read', 'p']);
    const sum = JSON.parse(run(['savings']).stdout);
    expect(sum.jobs).toBe(2);
    expect(sum.priced_jobs).toBe(1);
    expect(sum.unpriced_jobs).toBe(1);
    expect(sum.unpriced_models).toEqual(['mystery']);
    expect(sum.worker_usd).toBeCloseTo(WORKER_USD, 9);
    expect(sum.ok_reference_usd).toBeCloseTo(REFERENCE_USD, 9);
  });

  test('fails loudly when there is no ledger yet', () => {
    const result = run(['savings']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no worker job has run yet');
  });

  test('reads a ledger from an explicit path', () => {
    const path = join(work, 'other.jsonl');
    writeFileSync(path, JSON.stringify({ rc: 0, worker_usd: 1, reference_usd: 5 }) + '\n');
    expect(JSON.parse(run(['savings', path]).stdout).saved_usd).toBe(4);
  });
});

describe('cheap-worker prune', () => {
  test('deletes old run output and keeps the ledger and recent runs', () => {
    run(['run', 'x', 'Read', 'p']);
    const old = join(stateDir(), 'run.OLD123.json');
    writeFileSync(old, '{}');
    const longAgo = new Date(Date.now() - 30 * 86_400_000);
    utimesSync(old, longAgo, longAgo);
    const result = run(['prune', '14']);
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(ledgerPath())).toBe(true);
    expect(readdirSync(stateDir()).filter((f) => f.startsWith('run.')).length).toBe(2);
  });

  test('rejects a non-numeric age', () => {
    run(['run', 'x', 'Read', 'p']);
    expect(run(['prune', 'soon']).status).toBe(2);
  });
});

describe('cheap-worker usage', () => {
  test('rejects an unknown subcommand and a short run', () => {
    expect(run(['bogus']).status).toBe(2);
    expect(run(['run', 'label-only']).status).toBe(2);
    expect(run([]).status).toBe(2);
  });
});
