import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      AGENTKIT_SKIP_HOOKS: '',
      AGENTKIT_UNAME: 'Linux',
      ...env,
    },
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
    ['a bracket that is a quantifier, not an escape: x.*[0-9]', "pgrep -f 'zzqq.*[0-9]'"],
    ['a bracket after a star: x[0-9]*', "pgrep -f 'zzqq[0-9]*'"],
    ['a bracket on one alternative only', "pgrep -f 'foo|[b]ar'"],
    ['the older-than option consuming a value', 'pgrep -O 30 -f slot.sh'],
    ['the long older option consuming a value', 'pgrep --older 30 -f slot.sh'],
    ['sudo with a user before the tool', 'sudo -u root pkill -f foo'],
    ['timeout with a signal before the tool', 'timeout -s KILL 5 pgrep -f foo'],
    ['nice with an adjustment before the tool', 'nice -n 5 pgrep -f foo'],
    ['timeout with a long signal option', 'timeout --signal KILL 5 pgrep -f foo'],
    ['timeout with a long kill-after option', 'timeout --kill-after 3 5 pgrep -f foo'],
    ['sudo with a long user option', 'sudo --user root pkill -f foo'],
    ['sudo with a long group option', 'sudo --group wheel pkill -f foo'],
    ['env unsetting a variable', 'env -u X pgrep -f foo'],
    ['env with a long unset option', 'env --unset X pgrep -f foo'],
    ['env changing directory', 'env -C /tmp pgrep -f foo'],
    ['exec naming argv0', 'exec -a n pgrep -f foo'],
    ['stdbuf with a fused mode', 'stdbuf -oL pgrep -f foo'],
    ['setsid', 'setsid pkill -f foo'],
    ['ionice with a class', 'ionice -c 3 pgrep -f foo'],
    ['chrt with a priority', 'chrt -f 10 pgrep -f foo'],
    ['doas with a user', 'doas -u root pkill -f foo'],
    ['xargs with a count', 'xargs -n 1 pkill -f foo'],
  ])('%s', (_label, command) => {
    expect(denied(command)).toBe(true);
  });

  test('the reason names the cause and every alternative, with a working bracket pattern', () => {
    const reason = JSON.parse(run(INCIDENT)).hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain('bash -c');
    expect(reason).toContain("pgrep -f '[s]lot.sh 3000'");
    expect(reason).toContain('tail --pid=');
    expect(reason).toContain('kill -0');
    expect(reason).toContain("pgrep -A -f 'slot.sh 3000'");
    expect(reason).toContain('GNU only: tail --pid=');
    expect(reason.indexOf('kill -0')).toBeLessThan(reason.indexOf('tail --pid='));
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
    ['a bracket expression that matches the process only: [s]lot.sh', "pgrep -f '[s]lot.sh'"],
    ['a bracket expression in the middle', "pgrep -f 'node [s]erver.js'"],
    ['procps-ng -A, which skips the wrapper shell', "pgrep -A -f 'slot.sh 3000'"],
    ['procps-ng -A inside a cluster', 'pgrep -Aaf slot.sh'],
    ['procps-ng --ignore-ancestors', 'pgrep --ignore-ancestors -f slot.sh'],
    ['an unmatched regex, which pgrep would reject too', "pgrep -f 'foo[('"],
    // grep anchors ^ at every line of the command, pgrep only at the start of the whole command line.
    ['a ^ anchor, which the multi-line grep would match on a later line', "echo ok\nslot.sh 3000\npgrep -f '^slot.sh'"],
    ['a ^ anchor on one alternative', "echo ok\nslot.sh 3000\npgrep -f 'x|^slot.sh'"],
  ])('%s', (_label, command) => {
    expect(denied(command)).toBe(false);
  });
});

describe('selfmatch-police on macOS and FreeBSD', () => {
  // BSD pgrep leaves out itself and its ancestors unless -a is given, so the
  // wrapper shell is only found with -a.
  test.each(['Darwin', 'FreeBSD'])('%s: pgrep -f alone does not self-match', (uname) => {
    expect(denied('pgrep -f slot.sh', { AGENTKIT_UNAME: uname })).toBe(false);
    expect(denied(INCIDENT, { AGENTKIT_UNAME: uname })).toBe(false);
  });

  test.each(['Darwin', 'FreeBSD'])('%s: pgrep -af and pkill -a -f do', (uname) => {
    expect(denied('pgrep -af slot.sh', { AGENTKIT_UNAME: uname })).toBe(true);
    expect(denied('pkill -a -f slot.sh', { AGENTKIT_UNAME: uname })).toBe(true);
  });

  test('Linux keeps denying plain pgrep -f', () => {
    expect(denied('pgrep -f slot.sh', { AGENTKIT_UNAME: 'Linux' })).toBe(true);
  });

  test.each(['Linux', 'Darwin', 'FreeBSD'])('%s: -A and a bracket pattern clear it, a plain -af pattern does not', (uname) => {
    expect(denied("pgrep -A -f 'slot.sh'", { AGENTKIT_UNAME: uname })).toBe(false);
    expect(denied("pgrep -af '[s]lot.sh'", { AGENTKIT_UNAME: uname })).toBe(false);
    expect(denied('pgrep -af slot.sh', { AGENTKIT_UNAME: uname })).toBe(true);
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

describe('selfmatch-police fails open loudly', () => {
  test('a missing lib prints a DISABLED notice instead of exiting silently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentkit-selfmatch-nolib-'));
    try {
      writeFileSync(join(dir, 'selfmatch-police.sh'), readFileSync(hook));
      const result = spawnSync('bash', [join(dir, 'selfmatch-police.sh')], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: INCIDENT } }),
        env: { ...process.env, HOME: home },
        encoding: 'utf-8',
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('selfmatch-police: DISABLED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a command past the separator budget is allowed with a notice', () => {
    const result = spawnSync('bash', [hook], {
      input: JSON.stringify({
        tool_name: 'Bash',
        tool_input: { command: `pgrep -f slot.sh${'; true'.repeat(12_100)}` },
        cwd: workdir,
      }),
      env: { ...process.env, HOME: home, AGENTKIT_SKIP_HOOKS: '' },
      encoding: 'utf-8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('NOT checked');
  });
});

test('the plugin copy is the same hook', () => {
  expect(run(INCIDENT, {}, pluginHook)).toBe(run(INCIDENT));
});
