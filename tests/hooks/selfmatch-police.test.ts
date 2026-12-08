import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hook = join(repoRoot, 'hooks', 'claude', 'selfmatch-police.sh');
const pluginHook = join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'selfmatch-police.sh');

let home: string;
let workdir: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentkit-selfmatch-home-'));
  workdir = mkdtempSync(join(tmpdir(), 'agentkit-selfmatch-cwd-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
});

function run(command: string, env: Record<string, string> = {}, hookPath = hook) {
  const result = spawnSync('bash', [hookPath], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: workdir }),
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), AGENTKIT_SKIP_HOOKS: '', ...env },
    encoding: 'utf-8',
  });
  expect(result.status).toBe(0);
  return result.stdout;
}

function denied(command: string, env: Record<string, string> = {}): boolean {
  const out = run(command, env);
  if (out.trim() === '') return false;
  const parsed = JSON.parse(out);
  expect(parsed.decision).toBe('block');
  return parsed.hookSpecificOutput.permissionDecision === 'deny';
}

// The incident: three of these ran for two days after their target exited,
// because the Bash tool's own `bash -c` wrapper carries the pattern.
const INCIDENT = 'while pgrep -f "slot.sh 3000" >/dev/null; do sleep 15; done; cat /tmp/out';

describe('selfmatch-police denies patterns that match their own shell', () => {
  test.each([
    ['the incident loop', INCIDENT],
    ['a one-shot pgrep -f', 'pgrep -f slot.sh'],
    ['pkill -f, which kills the shell it runs in', 'pkill -f "node server.js"'],
    ['a combined short-flag cluster', 'pgrep -af slot.sh'],
    ['the long option', 'pgrep --full slot.sh'],
    ['-f after a valued option', 'pgrep -u root -f slot.sh'],
    ['a cluster ending in a valued option', 'pgrep -fu root slot.sh'],
    ['a pattern after --', 'pgrep -f -- slot.sh'],
    ['a path and a wrapper in front', 'sudo /usr/bin/pkill -9 -f slot.sh'],
    ['a command substitution inside double quotes', 'while [ -n "$(pgrep -f slot.sh)" ]; do sleep 1; done'],
    ['until-loops', 'until ! pgrep -f slot.sh; do sleep 1; done'],
  ])('%s', (_label, command) => {
    expect(denied(command)).toBe(true);
  });

  test('the reason names the cause and every alternative, with a working bracket pattern', () => {
    const reason = JSON.parse(run(INCIDENT)).hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain('bash -c');
    expect(reason).toContain("pgrep -f '[s]lot.sh 3000'");
    expect(reason).toContain('tail --pid=');
    expect(reason).toContain('kill -0');
    expect(reason).toContain('wait-for');
    expect(reason).toContain('AGENTKIT_SKIP_HOOKS=selfmatch-police');
  });
});

describe('selfmatch-police allows what cannot self-match', () => {
  test.each([
    ['a bracket expression', "while pgrep -f '[s]lot.sh 3000' >/dev/null; do sleep 15; done"],
    ['an unquoted bracket expression', 'pkill -f [n]ode'],
    ['pgrep without -f, which matches the process name only', 'pgrep slot.sh'],
    ['a pattern from a variable', 'pgrep -f "$PATTERN"'],
    ['pgrep -f mentioned in a commit message', 'git commit -m "stop using pgrep -f slot.sh"'],
    ['pgrep -f inside a heredoc body', 'cat <<EOF\nwhile pgrep -f slot.sh; do sleep 1; done\nEOF'],
    ['an echo of the text', "echo 'pgrep -f slot.sh'"],
    ['a comment', 'ls # pgrep -f slot.sh'],
    ['pgrep -l, whose l is not f', 'pgrep -l slot'],
  ])('%s', (_label, command) => {
    expect(denied(command)).toBe(false);
  });
});

describe('selfmatch-police off switches', () => {
  test('AGENTKIT_SKIP_HOOKS turns it off for the session', () => {
    expect(denied(INCIDENT, { AGENTKIT_SKIP_HOOKS: 'git-police,selfmatch-police' })).toBe(false);
    expect(denied(INCIDENT, { AGENTKIT_SKIP_HOOKS: 'all' })).toBe(false);
  });

  test('enabled: false in config.yaml turns it off globally', () => {
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), 'selfmatch-police:\n  enabled: false\n');
    expect(denied(INCIDENT)).toBe(false);
  });

  test('git config turns it off for one repo', () => {
    spawnSync('git', ['init', '-q', workdir]);
    spawnSync('git', ['-C', workdir, 'config', 'agentkit.selfmatchpolice.enabled', 'false']);
    expect(denied(INCIDENT)).toBe(false);
    spawnSync('git', ['-C', workdir, 'config', 'agentkit.selfmatchpolice.enabled', 'true']);
    expect(denied(INCIDENT)).toBe(true);
  });

  test('fails open without jq rather than wedging every Bash call', () => {
    const result = spawnSync('/bin/bash', [hook], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: INCIDENT } }),
      env: { HOME: home, PATH: '/nonexistent' },
      encoding: 'utf-8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });
});

test('the plugin copy is the same hook', () => {
  expect(run(INCIDENT, {}, pluginHook)).toBe(run(INCIDENT));
});
