import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hook = join(repoRoot, 'hooks', 'claude', 'dispatch-police.sh');
const pluginHook = join(repoRoot, 'plugins-cc', 'agentkit-neutron', 'hooks', 'dispatch-police.sh');
const NEUTRON = 'neutron-work:\n  project: NC\n';

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentkit-dispatch-home-'));
  config('');
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function rawConfig(body: string) {
  mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
  writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), body);
}

// Every config names a Neutron project: the hook does nothing without one.
function config(body: string) {
  rawConfig(NEUTRON + body);
}

function spawn(payload: unknown, env: Record<string, string> = {}, hookPath = hook) {
  return spawnSync('bash', [hookPath], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      AGENTKIT_SKIP_HOOKS: '',
      AGENTKIT_DISPATCH_MODE: '',
      AGENTKIT_DISPATCH_REFUSE_FROM: '',
      AGENTKIT_DISPATCH_REF_PATTERN: '',
      AGENTKIT_DISPATCH_TODAY: '2026-12-10',
      ...env,
    },
    encoding: 'utf-8',
  });
}

type Verdict = 'allow' | 'warn' | 'deny';

function verdict(prompt: string, env: Record<string, string> = {}, extra: Record<string, unknown> = {}): Verdict {
  const result = spawn({ tool_name: 'Agent', cwd: home, tool_input: { prompt, ...extra } }, env);
  expect(result.status).toBe(0);
  if (result.stdout.trim() === '') return 'allow';
  const out = JSON.parse(result.stdout);
  if (out.hookSpecificOutput.permissionDecision === 'deny') {
    expect(out.decision).toBe('block');
    return 'deny';
  }
  expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  expect(out.systemMessage).toBe(out.hookSpecificOutput.additionalContext);
  return 'warn';
}

describe('dispatch-police detection', () => {
  test('a Neutron key plus an Estimate line passes', () => {
    expect(verdict('Work on NC-135.\nEstimate: $3')).toBe('allow');
  });

  test('Budget: about $X counts as the estimate', () => {
    expect(verdict('NC-135 build it\nBudget: about $3, 45 minutes')).toBe('allow');
  });

  test.each([
    ['owner/repo#N', 'Fix developerinlondon/agentkit#543'],
    ['bare #N', 'Fix #543 please'],
    ['a key in the description', 'no ref here'],
  ])('%s is accepted as the work item ref', (_name, text) => {
    const extra = text === 'no ref here' ? { description: 'AK-12 hook' } : {};
    expect(verdict(`${text}\nEstimate: $1`, {}, extra)).toBe('allow');
  });

  test('a missing ref warns', () => {
    expect(verdict('do the thing\nEstimate: $3')).toBe('warn');
  });

  test('a missing estimate warns', () => {
    expect(verdict('NC-135 do the thing')).toBe('warn');
  });

  test('neither warns, and the advice names the work tools', () => {
    const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'do the thing' } });
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    expect(context).toContain('work_estimate');
    expect(context).toContain('work item reference');
    expect(context).toContain('estimate line');
  });

  test('"Estimate" without a dollar amount is not an estimate', () => {
    expect(verdict('NC-135 go\nEstimate: soon')).toBe('warn');
  });

  test('a dollar amount outside an Estimate or Budget line is not an estimate', () => {
    expect(verdict('NC-135 go, the API costs $3 a call')).toBe('warn');
  });

  test.each(['UTF-8', 'SHA-256', 'CVE-2026-1234', 'ISO-8601'])('%s is not a work item', (token) => {
    expect(verdict(`use ${token}\nEstimate: $1`)).toBe('warn');
  });

  test('a key glued inside a longer word or path is not a ref', () => {
    expect(verdict('see foo-NC-135 and a/NC-135\nEstimate: $1')).toBe('warn');
  });

  test.each([
    ['PD-015', 'PD-015 P4'],
    ['PR-123', 'see PR-123'],
    ['COVID-19', 'COVID-19 data'],
    ['a hex colour', 'colour #000000'],
    ['a hex colour without space', 'background:#000000;'],
    ['Step #1', 'Step #1 do it'],
    ['a # glued to a word', 'abc#'],
  ])('%s is not a work item', (_name, text) => {
    expect(verdict(`${text}\nEstimate: $1`)).toBe('warn');
  });

  test.each([
    ['name#N', 'agentkit#544'],
    ['a GitHub pull URL', 'https://github.com/o/r/pull/544'],
    ['a GitLab issue URL', 'https://gitlab.com/g/r/-/issues/12'],
    ['a merge request URL', 'https://gitlab.com/g/r/-/merge_requests/9'],
    ['a lowercase key of the configured project', 'nc-135'],
    ['a key after a colon', 'Tracking: Neutron NC-134'],
    ['a key on a late line', 'a\nb\nc\nd\nNC-9'],
    ['bare #N at the start of a line', '#12 fix'],
    ['bare #N in prose', 'Fix #543 please'],
  ])('%s is accepted as the work item ref', (_name, text) => {
    expect(verdict(`${text}\nEstimate: $1`)).toBe('allow');
  });

  test('lowercase keys of another project are not refs', () => {
    expect(verdict('top-10 and web-3\nEstimate: $1')).toBe('warn');
  });

  test.each([
    'Cost estimate: $3',
    'Estimate: 3 USD',
    'Estimate: USD 3',
    '**Estimate:** $3',
    'Budget: ~$3',
    'Estimate = $3',
  ])('%s is an estimate', (line) => {
    expect(verdict(`NC-1\n${line}`)).toBe('allow');
  });

  test.each([
    'Budgets are tight so spend under $5',
    'the estimate for the API is high, it costs $3 a call',
    'Estimate: soon',
  ])('%s is not an estimate', (line) => {
    expect(verdict(`NC-1\n${line}`)).toBe('warn');
  });

  test('the advice names the accepted estimate forms', () => {
    const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'NC-1' } });
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    expect(context).toContain('Estimate: $3');
    expect(context).toContain('Estimate: 3 USD');
  });

  test('an invalid ref_pattern fails open to the default, even in refuse mode', () => {
    config('dispatch-police:\n  mode: refuse\n  ref_pattern: "[A-Z"\n');
    expect(verdict('NC-135\nEstimate: $3')).toBe('allow');
    expect(verdict('nothing')).toBe('deny');
  });

  test('ref_pattern from config replaces the default', () => {
    config('dispatch-police:\n  ref_pattern: "WORK[0-9]{3}"\n');
    expect(verdict('NC-135\nEstimate: $1')).toBe('warn');
    expect(verdict('WORK123\nEstimate: $1')).toBe('allow');
  });

  test('AGENTKIT_DISPATCH_REF_PATTERN overrides config', () => {
    config('dispatch-police:\n  ref_pattern: "WORK[0-9]{3}"\n');
    expect(verdict('TICKET9\nEstimate: $1', { AGENTKIT_DISPATCH_REF_PATTERN: 'TICKET[0-9]' })).toBe('allow');
  });

  test('the Task tool name is covered', () => {
    const result = spawn({ tool_name: 'Task', tool_input: { prompt: 'x' } });
    expect(result.stdout).toContain('dispatch-police');
  });

  test('Grok camelCase payloads are read', () => {
    const result = spawn({ toolName: 'Agent', toolInput: { prompt: 'NC-1\nEstimate: $1' } });
    expect(result.stdout.trim()).toBe('');
  });

  test('other tools are ignored', () => {
    const result = spawn({ tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('');
  });
});

describe('dispatch-police Neutron gate', () => {
  const refusing = { AGENTKIT_DISPATCH_MODE: 'refuse' };

  test('with no Neutron project named it does nothing, even in refuse mode', () => {
    rawConfig('dispatch-police:\n  mode: refuse\n');
    expect(verdict('nothing', refusing)).toBe('allow');
  });

  test('neutron-work: project: in config.yaml arms it', () => {
    rawConfig('neutron-work:\n  project: NC\n');
    expect(verdict('nothing', refusing)).toBe('deny');
  });

  test('git config agentkit.neutron.project in the working repo arms it', () => {
    rawConfig('');
    spawnSync('git', ['init', '-q', home]);
    spawnSync('git', ['-C', home, 'config', 'agentkit.neutron.project', 'NC']);
    expect(verdict('nothing', refusing)).toBe('deny');
  });
});

describe('dispatch-police mode', () => {
  test('defaults to warn', () => {
    expect(verdict('nothing')).toBe('warn');
  });

  test('mode: refuse in config denies', () => {
    config('dispatch-police:\n  mode: refuse\n');
    expect(verdict('nothing')).toBe('deny');
  });

  test('AGENTKIT_DISPATCH_MODE=refuse denies, and a compliant spawn still passes', () => {
    expect(verdict('nothing', { AGENTKIT_DISPATCH_MODE: 'refuse' })).toBe('deny');
    expect(verdict('NC-135\nEstimate: $3', { AGENTKIT_DISPATCH_MODE: 'refuse' })).toBe('allow');
  });

  test('mode: warn stays a warning', () => {
    config('dispatch-police:\n  mode: warn\n');
    expect(verdict('nothing')).toBe('warn');
  });

  test('refuse_from in the future still warns and names the date', () => {
    config('dispatch-police:\n  mode: warn\n  refuse_from: 2026-12-22\n');
    const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'x' } });
    expect(JSON.parse(result.stdout).hookSpecificOutput.additionalContext).toContain('2026-12-22');
    expect(verdict('x')).toBe('warn');
  });

  test('refuse_from flips to a refusal on the date and after it', () => {
    config('dispatch-police:\n  refuse_from: 2026-12-22\n');
    expect(verdict('x', { AGENTKIT_DISPATCH_TODAY: '2026-12-21' })).toBe('warn');
    expect(verdict('x', { AGENTKIT_DISPATCH_TODAY: '2026-12-22' })).toBe('deny');
    expect(verdict('x', { AGENTKIT_DISPATCH_TODAY: '2027-01-30' })).toBe('deny');
  });

  test('refuse_from accepts an ISO timestamp', () => {
    config('dispatch-police:\n  refuse_from: "2026-12-22T00:00:00Z"\n');
    expect(verdict('x', { AGENTKIT_DISPATCH_TODAY: '2026-12-23' })).toBe('deny');
  });

  test.each(['next week', '2026-1-5', '2026-12-22junk', 'x2026-12-22'])(
    'an invalid refuse_from (%s) is ignored and the warning says so',
    (bad) => {
      config(`dispatch-police:\n  refuse_from: "${bad}"\n`);
      const env = { AGENTKIT_DISPATCH_TODAY: '2030-01-01' };
      expect(verdict('x', env)).toBe('warn');
      const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'x' } }, env);
      const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
      expect(context).toContain(`refuse_from '${bad}' is not a date; ignored`);
      expect(context).not.toContain('becomes a refusal');
    },
  );

  test('AGENTKIT_DISPATCH_REFUSE_FROM overrides config', () => {
    expect(verdict('x', { AGENTKIT_DISPATCH_REFUSE_FROM: '2026-12-10' })).toBe('deny');
  });

  test('a compliant spawn passes after refuse_from', () => {
    config('dispatch-police:\n  refuse_from: 2026-01-01\n');
    expect(verdict('NC-135\nEstimate: $3')).toBe('allow');
  });

  test('the deny names the way out', () => {
    const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'x' } }, { AGENTKIT_DISPATCH_MODE: 'refuse' });
    const reason = JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain('work_estimate');
    expect(reason).toContain('AGENTKIT_SKIP_HOOKS=dispatch-police');
  });
});

describe('shipped config and skill', () => {
  const example = readFileSync(join(repoRoot, 'config.example.yaml'), 'utf-8');
  const skill = readFileSync(join(repoRoot, 'skills', 'neutron-work-lifecycle', 'SKILL.md'), 'utf-8');

  test('the example config never schedules a refusal', () => {
    expect(example).toMatch(/^dispatch-police:/m);
    expect(example).toMatch(/^ {2}mode: warn$/m);
    expect(example).not.toMatch(/^ *refuse_(from|after):/m);
    expect(example).toMatch(/^ *# refuse_from: YYYY-MM-DD/m);
    expect(example).toMatch(/^neutron-work:/m);
  });

  test('the skill uses the real Neutron status enum and revision rule', () => {
    for (const status of ['backlog', 'ready', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled']) {
      expect(skill).toContain(`\`${status}\``);
    }
    expect(skill).toContain('expected_revision');
    expect(skill).toContain('work_projects');
    expect(skill).not.toMatch(/\btodo\b|in-progress|in-review|per-project/);
    expect(skill.indexOf('work_estimate')).toBeLessThan(skill.indexOf('work_move ready'));
  });

  test('the skill carries no host-specific details', () => {
    expect(skill).not.toMatch(/eda host|agent-ledger-collect|\bAK\b/);
    expect(skill).toContain('cost_project');
  });

  test('the hook stays bash 3.2 safe: no case-modifying expansions, which macOS bash rejects and fails open on', () => {
    expect(readFileSync(hook, 'utf-8')).not.toMatch(/\$\{[^}]*(,,|\^\^)/);
  });

  test('the plugin copies of the skill and hook match the sources', () => {
    const pluginSkill = join(repoRoot, 'plugins-cc', 'agentkit-neutron', 'skills', 'neutron-work-lifecycle', 'SKILL.md');
    expect(readFileSync(pluginSkill, 'utf-8')).toBe(skill);
    expect(readFileSync(pluginHook, 'utf-8')).toBe(readFileSync(hook, 'utf-8'));
    expect(existsSync(join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'dispatch-police.sh'))).toBe(false);
  });
});

describe('dispatch-police off switches and fail-open', () => {
  const refusing = { AGENTKIT_DISPATCH_MODE: 'refuse' };

  test('AGENTKIT_SKIP_HOOKS names the hook or all', () => {
    expect(verdict('x', { ...refusing, AGENTKIT_SKIP_HOOKS: 'dispatch-police' })).toBe('allow');
    expect(verdict('x', { ...refusing, AGENTKIT_SKIP_HOOKS: 'all' })).toBe('allow');
    expect(verdict('x', { ...refusing, AGENTKIT_SKIP_HOOKS: 'git-police' })).toBe('deny');
  });

  test('enabled: false in config.yaml turns it off', () => {
    config('dispatch-police:\n  enabled: false\n  mode: refuse\n');
    expect(verdict('x')).toBe('allow');
  });

  test('git config agentkit.dispatchpolice.enabled false turns it off', () => {
    spawnSync('git', ['init', '-q', home]);
    spawnSync('git', ['-C', home, 'config', 'agentkit.dispatchpolice.enabled', 'false']);
    expect(verdict('x', refusing)).toBe('allow');
  });

  test('malformed JSON input fails open', () => {
    const result = spawn('not json {', refusing);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('');
  });

  test('empty input fails open', () => {
    const result = spawn('', refusing);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('');
  });

  test('a missing lib fails open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentkit-dispatch-bare-'));
    try {
      const copy = join(dir, 'dispatch-police.sh');
      writeFileSync(copy, spawnSync('cat', [hook], { encoding: 'utf-8' }).stdout);
      const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'x' } }, refusing, copy);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a payload with no tool_input exits cleanly', () => {
    const result = spawn({ tool_name: 'Agent' }, refusing);
    expect(result.status).toBe(0);
  });

  test('the plugin copy behaves the same', () => {
    const result = spawn({ tool_name: 'Agent', tool_input: { prompt: 'x' } }, refusing, pluginHook);
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });
});
