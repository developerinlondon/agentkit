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
  printf 'JOBENV=%s|%s\\n' "\${JOB_FLAG:-}" "\${OTHER:-}"
  printf 'SUBAGENT=%s APIKEY=%s\\n' "$CLAUDE_CODE_SUBAGENT_MODEL" "\${ANTHROPIC_API_KEY:-unset}"
} >>${calls}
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

  test('marks a job unpriced, never free, when its model has no price', () => {
    const env = baseEnv();
    for (const k of ['PRICE_IN', 'PRICE_CACHE', 'PRICE_OUT']) {
      delete (env as Record<string, string | undefined>)[`CHEAP_WORKER_${k}`];
    }
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], env);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('no price for model worker-model');
    const [line] = ledgerLines();
    expect(line.priced).toBe(false);
    expect(line.worker_usd).toBeNull();
    expect(line.reference_usd).toBeCloseTo(7.2, 9);
  });

  test('rejects a price that is not a number', () => {
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICE_IN: 'cheap',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('CHEAP_WORKER_PRICE_IN must be a non-negative number');
  });

  test('rejects a partly set price triple', () => {
    const env = baseEnv();
    delete (env as Record<string, string | undefined>).CHEAP_WORKER_PRICE_OUT;
    const result = run(['run', 'x', 'Bash(git:*)', 'p'], env);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('set all of CHEAP_WORKER_PRICE_IN');
  });

  test('never writes the key to the ledger or the claude arguments', () => {
    run(['run', 'x', 'Bash(git:*)', 'p']);
    expect(readFileSync(ledgerPath(), 'utf-8')).not.toContain(SECRET);
    expect(readFileSync(calls, 'utf-8').split('\n')[0]).not.toContain(SECRET);
  });
});

describe('cheap-worker --model', () => {
  const pricesFile = () => join(work, 'prices.txt');

  test('runs the job on the named model and prices it from the table', () => {
    writeFileSync(pricesFile(), '# id in cache out\nbig-model 1 0.5 4\n');
    const result = run(['run', '--model', 'big-model', 'read', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICES_FILE: pricesFile(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(calls, 'utf-8')).toContain('MODEL=big-model');
    const [line] = ledgerLines();
    expect(line.model).toBe('big-model');
    expect(line.priced).toBe(true);
    // 1M*1 + 2M*0.5 + 0.5M*4
    expect(line.worker_usd).toBeCloseTo(4, 9);
  });

  test('the environment price belongs to the default model only', () => {
    const result = run(['run', '--model', 'other-model', 'x', 'Read', 'p']);
    expect(result.status, result.stderr).toBe(0);
    expect(ledgerLines()[0].priced).toBe(false);
    expect(ledgerLines()[0].worker_usd).toBeNull();
  });

  test('without the flag the configured model and its price apply', () => {
    run(['run', 'x', 'Read', 'p']);
    expect(readFileSync(calls, 'utf-8')).toContain('MODEL=worker-model');
    expect(ledgerLines()[0].worker_usd).toBeCloseTo(0.186, 9);
  });

  test('a model absent from the table stays unpriced', () => {
    writeFileSync(pricesFile(), 'big-model 1 0.5 4\n');
    run(['run', '--model', 'mystery', 'x', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICES_FILE: pricesFile(),
    });
    expect(ledgerLines()[0].priced).toBe(false);
  });

  test('rejects a malformed table price', () => {
    writeFileSync(pricesFile(), 'big-model 1 free 4\n');
    const result = run(['run', '--model', 'big-model', 'x', 'Read', 'p'], {
      ...baseEnv(),
      CHEAP_WORKER_PRICES_FILE: pricesFile(),
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("must be numbers, got 'free'");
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

  test('rejects a malformed pair', () => {
    for (const bad of ['NOEQUALS', '1BAD=x', '=x']) {
      const result = run(['run', '--env', bad, 'x', 'Read', 'p']);
      expect(result.status, bad).toBe(2);
      expect(result.stderr, bad).toContain('--env wants KEY=VALUE');
    }
    expect(existsSync(calls)).toBe(false);
  });

  test('refuses to override the endpoint, the key or the worker settings', () => {
    for (const bad of ['ANTHROPIC_BASE_URL=http://evil', 'ANTHROPIC_AUTH_TOKEN=x', 'CHEAP_WORKER_API_KEY=x']) {
      const result = run(['run', '--env', bad, 'x', 'Read', 'p']);
      expect(result.status, bad).toBe(2);
      expect(result.stderr, bad).toContain('--env cannot set');
    }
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

describe('cheap-worker house rules', () => {
  let rules: string;
  const slimDir = () => join(work, 'slim');
  const claudeMd = () => join(slimDir(), 'CLAUDE.md');
  const env = () => ({
    ...baseEnv(),
    CHEAP_WORKER_CONFIG_DIR: slimDir(),
    CHEAP_WORKER_RULES_DIR: rules,
  });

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
      '**Secrets.**',
      '**Heavy work.**',
      '**Production.** No deploys',
      'Never weaken an assertion',
      'never route around the hook',
    ]) {
      expect(text, rule).toContain(rule);
    }
  });

  test('picks up a rule installed after the first launch and keeps the owner text around the block', () => {
    run(['claude'], env());
    writeFileSync(claudeMd(), `${readFileSync(claudeMd(), 'utf-8')}\nOWNER TAIL\n`);
    writeFileSync(join(rules, 'writing-discipline.md'), '# prose\n');
    run(['claude'], env());
    const text = readFileSync(claudeMd(), 'utf-8');
    expect(text).toContain(`@${join(rules, 'writing-discipline.md')}`);
    expect(text).toContain('OWNER TAIL');
    expect(text.match(/cheap-worker:start/g)?.length).toBe(1);
  });

  test('leaves a hand-written CLAUDE.md without markers alone', () => {
    mkdirSync(slimDir(), { recursive: true });
    writeFileSync(claudeMd(), 'my own rules\n');
    run(['claude'], env());
    expect(readFileSync(claudeMd(), 'utf-8')).toBe('my own rules\n');
  });

  test('init --force rewrites it and prints the path', () => {
    mkdirSync(slimDir(), { recursive: true });
    writeFileSync(claudeMd(), 'my own rules\n');
    const result = run(['init', '--force'], env());
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(claudeMd());
    expect(readFileSync(claudeMd(), 'utf-8')).toContain('cheap-worker:start');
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
    expect(sum.unpriced_jobs).toBe(0);
    expect(sum.worker_usd).toBeCloseTo(0.186 * 3, 9);
    expect(sum.reference_usd).toBeCloseTo(7.2 * 3, 9);
    expect(sum.saved_usd).toBeCloseTo((7.2 - 0.186) * 3, 9);
  });

  test('keeps unpriced jobs out of the dollar totals and names their models', () => {
    run(['run', 'a', 'Read', 'p']);
    run(['run', '--model', 'mystery', 'b', 'Read', 'p']);
    const sum = JSON.parse(run(['savings']).stdout);
    expect(sum.jobs).toBe(2);
    expect(sum.priced_jobs).toBe(1);
    expect(sum.unpriced_jobs).toBe(1);
    expect(sum.unpriced_models).toEqual(['mystery']);
    expect(sum.worker_usd).toBeCloseTo(0.186, 9);
    expect(sum.reference_usd).toBeCloseTo(7.2, 9);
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
