import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const tool = join(repoRoot, 'tools', 'cheap-worker');

const SECRET = 'sk-test-secret-value';

let work: string;
let home: string;
let stubBin: string;
let calls: string;

// A million of each token class makes the expected dollars equal the price per million.
const fixture = {
  result: 'merged main into the branch, tests green',
  num_turns: 7,
  duration_api_ms: 4200,
  modelUsage: {
    'worker-model': {
      inputTokens: 1_000_000,
      cacheReadInputTokens: 2_000_000,
      outputTokens: 500_000,
    },
  },
};

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'agentkit-cheap-worker-'));
  home = join(work, 'home');
  stubBin = join(work, 'bin');
  calls = join(work, 'claude-calls.log');
  mkdirSync(home, { recursive: true });
  mkdirSync(stubBin, { recursive: true });
  writeFileSync(join(work, 'fixture.json'), JSON.stringify(fixture));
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
  printf 'SUBAGENT=%s APIKEY=%s\\n' "$CLAUDE_CODE_SUBAGENT_MODEL" "\${ANTHROPIC_API_KEY:-unset}"
} >>${calls}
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
  CHEAP_WORKER_PRICE_OUT: '0.24',
});

function run(args: string[], env: Record<string, string> = baseEnv()) {
  return spawnSync('bash', [tool, ...args], {
    encoding: 'utf-8',
    cwd: work,
    env: {
      PATH: `${stubBin}:${process.env.PATH ?? ''}`,
      HOME: home,
      CHEAP_WORKER_CONFIG: join(work, 'absent.env'),
      ...env,
    },
  });
}

const ledgerPath = () => join(home, '.local', 'state', 'cheap-worker', 'ledger.jsonl');
const ledgerLines = () =>
  readFileSync(ledgerPath(), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));

describe('cheap-worker run', () => {
  test('writes one ledger line with tokens and both prices applied', () => {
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
      out: 500_000,
      result: fixture.result,
    });
    // 1M*0.06 + 2M*0.003 + 0.5M*0.24 = 0.186; reference 1M*2 + 2M*0.10 + 0.5M*10 = 7.2
    expect(line.worker_usd).toBeCloseTo(0.186, 9);
    expect(line.reference_usd).toBeCloseTo(7.2, 9);
    expect(result.stdout.trim()).toBe(JSON.stringify(line));
  });

  test('takes prices from the environment rather than baking any in', () => {
    const env = {
      ...baseEnv(),
      CHEAP_WORKER_PRICE_IN: '1',
      CHEAP_WORKER_PRICE_CACHE: '0',
      CHEAP_WORKER_PRICE_OUT: '2',
      CHEAP_WORKER_REF_PRICE_IN: '3',
      CHEAP_WORKER_REF_PRICE_CACHE: '0',
      CHEAP_WORKER_REF_PRICE_OUT: '4',
    };
    expect(run(['run', 'x', 'Bash(git:*)', 'p'], env).status).toBe(0);
    const [line] = ledgerLines();
    expect(line.worker_usd).toBeCloseTo(2, 9);
    expect(line.reference_usd).toBeCloseTo(5, 9);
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

  test('refuses to run without worker prices', () => {
    const env = baseEnv();
    delete (env as Record<string, string | undefined>).CHEAP_WORKER_PRICE_OUT;
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], env);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('CHEAP_WORKER_PRICE_OUT is not set');
    expect(existsSync(calls)).toBe(false);
  });

  test('rejects a price that is not a number', () => {
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICE_IN: 'cheap',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('CHEAP_WORKER_PRICE_IN must be a non-negative number');
  });

  test('never writes the key to the ledger or the claude arguments', () => {
    run(['run', 'x', 'Bash(git:*)', 'p']);
    expect(readFileSync(ledgerPath(), 'utf-8')).not.toContain(SECRET);
    expect(readFileSync(calls, 'utf-8').split('\n')[0]).not.toContain(SECRET);
  });
});

describe('cheap-worker key handling', () => {
  test('a missing key fails loudly before claude starts', () => {
    const env = baseEnv();
    delete (env as Record<string, string | undefined>).CHEAP_WORKER_API_KEY;
    for (const args of [['claude', '--version'], ['run', 'x', 'Bash(git:*)', 'p']]) {
      const result = run(args, env);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('no API key');
      expect(result.stderr).toContain('CHEAP_WORKER_API_KEY');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test('reads the key from a command when no key is set', () => {
    const env = baseEnv();
    delete (env as Record<string, string | undefined>).CHEAP_WORKER_API_KEY;
    env.CHEAP_WORKER_KEY_CMD = 'printf from-vault';
    expect(run(['claude', '--version'], env).status).toBe(0);
    expect(readFileSync(calls, 'utf-8')).toContain('TOKEN=from-vault');
  });

  test('an explicit key wins over the key command', () => {
    const env = { ...baseEnv(), CHEAP_WORKER_KEY_CMD: 'printf from-vault' };
    run(['claude', '--version'], env);
    expect(readFileSync(calls, 'utf-8')).toContain(`TOKEN=${SECRET}`);
  });

  test('a key command that fails or prints nothing is an error, not an empty key', () => {
    const env = baseEnv();
    delete (env as Record<string, string | undefined>).CHEAP_WORKER_API_KEY;
    for (const cmd of ['exit 7', 'true', 'printf null']) {
      const result = run(['claude', '--version'], { ...env, CHEAP_WORKER_KEY_CMD: cmd });
      expect(result.status, cmd).toBe(1);
      expect(result.stderr, cmd).toContain('CHEAP_WORKER_KEY_CMD');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test('a missing endpoint or model fails loudly', () => {
    for (const name of ['CHEAP_WORKER_BASE_URL', 'CHEAP_WORKER_MODEL']) {
      const env = baseEnv();
      delete (env as Record<string, string | undefined>)[name];
      const result = run(['claude', '--version'], env);
      expect(result.status, name).toBe(2);
      expect(result.stderr, name).toContain(`${name} is not set`);
    }
  });
});

describe('cheap-worker claude', () => {
  test('points claude at the endpoint, model and a slim config dir', () => {
    expect(run(['claude', '-p', 'hi']).status).toBe(0);
    const log = readFileSync(calls, 'utf-8');
    const slim = join(home, '.config', 'agentkit', 'cheap-worker', 'claude');
    expect(log).toContain('BASE=https://llm.example.test/anthropic MODEL=worker-model');
    expect(log).toContain(`CFG=${slim}`);
    expect(log).toContain('SUBAGENT=worker-model APIKEY=unset');
    expect(log).toContain('[--strict-mcp-config] [--mcp-config] [{"mcpServers":{}}] [-p] [hi]');
    expect(existsSync(slim)).toBe(true);
  });

  test('drops the ambient ANTHROPIC_API_KEY so the worker cannot bill the wrong account', () => {
    run(['claude'], { ...baseEnv(), ANTHROPIC_API_KEY: 'sk-ant-real' });
    expect(readFileSync(calls, 'utf-8')).toContain('APIKEY=unset');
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
    expect(existsSync(join(work, 'slim'))).toBe(true);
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
    const log = readFileSync(calls, 'utf-8');
    expect(log).toContain('BASE=https://from-file.example.test MODEL=env-model TOKEN=file-key');
  });

  test('is parsed, never executed', () => {
    const canary = join(work, 'executed');
    writeFileSync(
      configFile(),
      `BASE_URL=https://x.test\nMODEL=m\nAPI_KEY=$(touch ${canary})\n`,
    );
    run(['claude'], bare());
    expect(existsSync(canary)).toBe(false);
    expect(readFileSync(calls, 'utf-8')).toContain(`TOKEN=$(touch ${canary})`);
  });

  test('rejects a key it does not know', () => {
    writeFileSync(configFile(), 'BASE_URL=https://x.test\nMODLE=typo\n');
    const result = run(['claude'], bare());
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown key 'MODLE'");
  });
});

describe('cheap-worker savings', () => {
  test('sums worker spend, reference spend and the difference', () => {
    run(['run', 'a', 'Bash(git:*)', 'p']);
    run(['run', 'b', 'Bash(git:*)', 'p']);
    stubClaude(`cat ${join(work, 'fixture.json')}`, 1);
    run(['run', 'c', 'Bash(git:*)', 'p']);

    const result = run(['savings']);
    expect(result.status, result.stderr).toBe(0);
    const sum = JSON.parse(result.stdout);
    expect(sum.jobs).toBe(3);
    expect(sum.ok).toBe(2);
    expect(sum.worker_usd).toBeCloseTo(0.186 * 3, 9);
    expect(sum.reference_usd).toBeCloseTo(7.2 * 3, 9);
    expect(sum.saved_usd).toBeCloseTo((7.2 - 0.186) * 3, 9);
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

describe('cheap-worker usage', () => {
  test('rejects an unknown subcommand and a short run', () => {
    expect(run(['bogus']).status).toBe(2);
    expect(run(['run', 'label-only']).status).toBe(2);
    expect(run([]).status).toBe(2);
  });
});
