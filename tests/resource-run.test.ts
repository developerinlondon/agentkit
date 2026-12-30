import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const repoRoot = dirname(import.meta.dir);
const productionRunner = join(repoRoot, 'tools', 'bounded-run');
const describeLinux = process.platform === 'linux' ? describe : describe.skip;

let root: string;
let binDir: string;
let homeDir: string;
let procRoot: string;
let runner: string;
let runtimeRoot: string;
let runtimeDir: string;
let systemdLog: string;

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function runnerEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  // What the caller has set for cargo would answer for the fixtures.
  const { CARGO_HOME, CARGO_TARGET_DIR, CARGO_BUILD_TARGET_DIR, ...inherited } = process.env;
  return {
    ...inherited,
    HOME: homeDir,
    PATH: `${binDir}:${process.env.PATH}`,
    XDG_CONFIG_HOME: join(homeDir, '.config'),
    XDG_RUNTIME_DIR: runtimeDir,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(runtimeDir, 'bus')}`,
    SHIM_SYSTEMD_LOG: systemdLog,
    SHIM_SLICE_MEMORY_HIGH: '21474836480',
    SHIM_SLICE_MEMORY_MAX: '25769803776',
    SHIM_SLICE_CPU_QUOTA: '8s',
    SHIM_SLICE_TASKS_MAX: '1536',
    AGENTKIT_RUN_ACTIVE: '',
    ...overrides,
  };
}

function writeProcFixture(options: { availableKiB?: number; some?: number; full?: number }): string {
  const fixture = join(root, `proc-${crypto.randomUUID()}`);
  mkdirSync(join(fixture, 'pressure'), { recursive: true });
  writeFileSync(
    join(fixture, 'meminfo'),
    `MemTotal:       131072000 kB\nMemAvailable:   ${options.availableKiB ?? 67108864} kB\n`,
  );
  writeFileSync(join(fixture, 'loadavg'), '0.25 0.50 0.75 1/100 123\n');
  writeFileSync(
    join(fixture, 'pressure', 'memory'),
    `some avg10=${options.some ?? 0}.00 avg60=0.00 avg300=0.00 total=0\n` +
      `full avg10=${options.full ?? 0}.00 avg60=0.00 avg300=0.00 total=0\n`,
  );
  return fixture;
}

function writeTestRunner(fixture = procRoot): void {
  const source = readFileSync(productionRunner, 'utf-8')
    .replace('readonly PROC_ROOT=/proc', `readonly PROC_ROOT=${fixture}`)
    .replace('readonly CGROUP_ROOT=/sys/fs/cgroup', `readonly CGROUP_ROOT=${join(root, 'cgroup')}`)
    .replace('readonly FS_STAT_BIN=/usr/bin/stat', `readonly FS_STAT_BIN=${join(binDir, 'fsstat')}`)
    .replace('readonly USER_RUNTIME_ROOT=/run/user', `readonly USER_RUNTIME_ROOT=${runtimeRoot}`)
    .replace('readonly VERIFY_CONTROL_OWNERSHIP=1', 'readonly VERIFY_CONTROL_OWNERSHIP=0')
    .replace(
      'readonly GUARD_CONF=/etc/agentkit/resource-guard.conf',
      `readonly GUARD_CONF=${join(root, 'resource-guard.conf')}`,
    )
    .replace('readonly SYSTEMCTL_BIN=/usr/bin/systemctl', `readonly SYSTEMCTL_BIN=${join(binDir, 'systemctl')}`)
    .replace('readonly SYSTEMD_RUN_BIN=/usr/bin/systemd-run', `readonly SYSTEMD_RUN_BIN=${join(binDir, 'systemd-run')}`);
  writeExecutable(runner, source);
}

function runRunner(
  args: string[],
  overrides: Record<string, string> = {},
  fixture = procRoot,
  cwd = root,
) {
  writeTestRunner(fixture);
  return spawnSync(runner, args, {
    cwd,
    encoding: 'utf-8',
    env: runnerEnv(overrides),
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bounded-run-'));
  binDir = join(root, 'bin');
  homeDir = join(root, 'home');
  runtimeRoot = join(root, 'run-user');
  runtimeDir = join(runtimeRoot, String(process.getuid?.() ?? 1000));
  runner = join(root, 'bounded-run');
  systemdLog = join(root, 'systemd-run.args');
  mkdirSync(binDir);
  mkdirSync(homeDir);
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(join(runtimeDir, 'bus'), 'test bus fixture');
  procRoot = writeProcFixture({});

  writeExecutable(
    join(binDir, 'systemctl'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"show-environment"* ]]; then
  exit "\${SHIM_BUS_STATUS:-0}"
fi
if [[ "$*" == *"show agent-work.slice"* ]]; then
  cat <<EOF
LoadState=loaded
MemoryHigh=\${SHIM_SLICE_MEMORY_HIGH}
MemoryMax=\${SHIM_SLICE_MEMORY_MAX}
MemorySwapMax=\${SHIM_SLICE_MEMORY_SWAP_MAX:-0}
CPUQuotaPerSecUSec=\${SHIM_SLICE_CPU_QUOTA}
TasksMax=\${SHIM_SLICE_TASKS_MAX}
ControlGroup=/agent-work.slice
EOF
  exit "\${SHIM_SLICE_STATUS:-0}"
fi
exit 1
`,
  );

  // A folder is on tmpfs when its name says so: the test root itself may be.
  writeExecutable(
    join(binDir, 'fsstat'),
    `#!/usr/bin/env bash
[[ "\${!#}" == *ramdisk* ]] && echo tmpfs || echo ext2/ext3
`,
  );
  mkdirSync(join(root, 'cgroup', 'agent-work.slice'), { recursive: true });
  writeFileSync(join(root, 'cgroup', 'agent-work.slice', 'memory.stat'), 'anon 1\nshmem 11596411699\n');

  writeExecutable(
    join(binDir, 'systemd-run'),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$@" > "$SHIM_SYSTEMD_LOG"
if [[ -n "\${SHIM_SYSTEMD_STATUS:-}" ]]; then
  exit "$SHIM_SYSTEMD_STATUS"
fi
while [[ "$#" -gt 0 ]]; do
  if [[ "$1" == "--" ]]; then
    shift
    if [[ -n "\${SHIM_BUSY_MARKER:-}" ]]; then
      status=0
      "$@" || status=$?
      if [[ $status == 75 ]]; then touch "$SHIM_BUSY_MARKER"; fi
      exit "$status"
    fi
    exec "$@"
  fi
  shift
done
exit 64
`,
  );
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe('bounded-run argument contract', () => {
  test('pins its interpreter and control plane to trusted absolute paths', () => {
    const source = readFileSync(productionRunner, 'utf-8');
    expect(source).toStartWith('#!/bin/bash -p\n');
    for (const path of [
      '/usr/bin/awk',
      '/bin/bash',
      '/usr/bin/env',
      '/usr/bin/flock',
      '/usr/bin/getconf',
      '/usr/bin/id',
      '/usr/bin/realpath',
      '/usr/bin/stat',
      '/usr/bin/systemctl',
      '/usr/bin/systemd-run',
      '/usr/bin/timeout',
    ]) {
      expect(source).toContain(path);
    }
    expect(source).not.toContain('AGENTKIT_RUN_TESTING');
    expect(source).not.toContain('AGENTKIT_RUN_PROC_ROOT');
  });

  test('waits on the workload instead of exec-ing it, so a signal death cannot read as success', () => {
    // systemd counts a main process ended by TERM/INT/HUP/PIPE as a clean
    // finish, and timeout re-raises those signals, so an exec chain turns a
    // stopped workload into exit 0 (real-systemd proof lives in
    // resource-run.integration.test.ts). The picker must stay alive, trap
    // unit-level stops, and turn the wait status into 128+signal.
    const source = readFileSync(productionRunner, 'utf-8');
    expect(source).toContain('trap "exit 143" TERM');
    expect(source).toContain('trap "exit 130" INT');
    expect(source).toContain('trap "exit 129" HUP');
    expect(source).toContain('trap "exit 141" PIPE');
    expect(source).toContain('wait $!');
    // A background command in a non-interactive bash reads /dev/null, so
    // the launch must explicitly inherit the runner's stdin or piped
    // input is silently lost.
    expect(source).toContain('"$@" <&0 &');
    expect(source).not.toContain('exec "$@"');
  });
});

describeLinux('bounded-run Linux argument behavior', () => {
  test('ignores hostile PATH control binaries and BASH_ENV startup code', () => {
    const hostileDir = join(root, 'hostile-bin');
    const pathMarker = join(root, 'hostile-systemd-run-used');
    const bashEnvMarker = join(root, 'bash-env-used');
    const bashEnv = join(root, 'hostile-bash-env');
    mkdirSync(hostileDir);
    writeExecutable(
      join(hostileDir, 'systemd-run'),
      `#!/bin/bash\ntouch "${pathMarker}"\nexec "$@"\n`,
    );
    writeFileSync(bashEnv, `touch "${bashEnvMarker}"\n`);

    writeTestRunner();
    const startup = spawnSync(runner, ['--help'], {
      cwd: root,
      encoding: 'utf-8',
      env: runnerEnv({ BASH_ENV: bashEnv }),
    });
    expect(startup.status, startup.stderr).toBe(0);
    expect(() => readFileSync(bashEnvMarker, 'utf-8')).toThrow();

    const result = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      BASH_ENV: '',
      PATH: `${hostileDir}:${binDir}:/usr/bin:/bin`,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(() => readFileSync(pathMarker, 'utf-8')).toThrow();
  });

  test('requires a known profile and a command after --', () => {
    const missing = runRunner(['--profile', 'compile']);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('command after --');

    const unknown = runRunner(['--profile', 'unbounded', '--', '/bin/true']);
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain("unknown profile 'unbounded'");
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
  });

  test('preserves cwd and argv without evaluating shell syntax', () => {
    const output = join(root, 'command-output');
    const command = join(binDir, 'capture');
    writeExecutable(
      command,
      `#!/usr/bin/env bash
printf '%s\n' "$PWD" > "${output}"
printf '<%s>\n' "$@" >> "${output}"
printf 'secret=<%s>\n' "\${UNSAFE_SECRET:-}" >> "${output}"
`,
    );

    const result = runRunner(
      ['--profile', 'canary', '--', 'capture', 'one two', '$(touch should-not-exist)', '*.md'],
      { UNSAFE_SECRET: 'must-not-cross-boundary' },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, 'utf-8')).toBe(
      `${root}\n<one two>\n<$(touch should-not-exist)>\n<*.md>\nsecret=<>\n`,
    );
    expect(() => readFileSync(join(root, 'should-not-exist'), 'utf-8')).toThrow();
    expect(readFileSync(systemdLog, 'utf-8')).toContain(`${command}\n`);
  });

  test('returns the command exit status', () => {
    const command = join(root, 'fail-with-37');
    writeExecutable(command, '#!/usr/bin/env bash\nexit 37\n');

    const result = runRunner(['--profile', 'default', '--', command]);

    expect(result.status).toBe(37);
  });

  test('rejects nested bounded-run instead of deadlocking on its own lock', () => {
    const result = runRunner([
      '--profile',
      'canary',
      '--',
      runner,
      '--profile',
      'canary',
      '--',
      '/bin/true',
    ]);

    expect(result.status).toBe(64);
    expect(result.stderr).toContain('nested bounded-run');
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();

    const active = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      AGENTKIT_RUN_ACTIVE: '1',
    });
    expect(active.status).toBe(64);
    expect(active.stderr).toContain('nested bounded-run');
  });

  test('rejects commands that delegate work outside the service cgroup', () => {
    symlinkSync('/usr/bin/systemd-run', join(binDir, 'alias-systemd-run'));
    for (const command of [
      'docker',
      'podman',
      'systemd-run',
      'alias-systemd-run',
      'sudo',
      'run0',
      'ssh',
    ]) {
      const result = runRunner(['--profile', 'canary', '--', command, 'build', '.']);
      expect(result.status).toBe(64);
      expect(result.stderr).toMatch(/delegates work outside the service cgroup|not allowed/);
    }
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
  });

  test('executes a symlinked command under the link name so multicall binaries dispatch correctly', () => {
    const multicall = join(root, 'multicall');
    writeExecutable(multicall, '#!/usr/bin/env bash\necho "invoked-as:${0##*/}"\n');
    symlinkSync(multicall, join(binDir, 'proxied-tool'));

    for (const command of ['proxied-tool', join(binDir, 'proxied-tool')]) {
      const result = runRunner(['--profile', 'canary', '--', command]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('invoked-as:proxied-tool');
    }
  });

  test('rejects an innocuously named symlink whose target is a forbidden command', () => {
    const forbiddenDir = join(root, 'forbidden');
    mkdirSync(forbiddenDir);
    writeExecutable(join(forbiddenDir, 'docker'), '#!/usr/bin/env bash\nexit 0\n');
    symlinkSync(join(forbiddenDir, 'docker'), join(binDir, 'cargo'));

    for (const args of [['cargo'], ['env', 'CI=1', 'cargo'], [join(binDir, 'cargo')]]) {
      const result = runRunner(['--profile', 'canary', '--', ...args]);
      expect(result.status).toBe(64);
      expect(result.stderr).toContain('delegates work outside the service cgroup');
    }
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
  });

  test('refuses shell command strings behind a harmlessly named symlink', () => {
    symlinkSync('/bin/bash', join(binDir, 'notashell'));
    for (const name of ['ksh', 'mksh', 'ash']) {
      writeExecutable(join(binDir, name), '#!/usr/bin/env bash\nexit 0\n');
    }

    for (const args of [['notashell', '-c', 'true'], ['env', 'notashell', '-c', 'true'], ['ksh', '-c', 'true'], ['mksh', '-c', 'true'], ['ash', '-c', 'true']]) {
      const result = runRunner(['--profile', 'canary', '--', ...args]);
      expect(result.status).toBe(64);
      expect(result.stderr).toContain('shell command strings are not allowed');
    }
  });

  test('refuses busybox shell applets with a command string', () => {
    const busybox = join(binDir, 'busybox');
    writeExecutable(busybox, '#!/usr/bin/env bash\nexit 0\n');
    for (const applet of ['sh', 'ash']) {
      const result = runRunner(['--profile', 'canary', '--', 'busybox', applet, '-c', 'true']);
      expect(result.status).toBe(64);
      expect(result.stderr).toContain('shell command strings are not allowed');
    }
  });

  test('refuses a command string when the invoked name is a shell but the target is busybox', () => {
    const busybox = join(root, 'busybox');
    writeExecutable(busybox, '#!/usr/bin/env bash\nexit 0\n');
    symlinkSync(busybox, join(binDir, 'sh'));

    const result = runRunner(['--profile', 'canary', '--', 'sh', '-c', 'true']);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain('shell command strings are not allowed');
  });

  test('refuses busybox applets named by path and the hush shell', () => {
    writeExecutable(join(binDir, 'busybox'), '#!/usr/bin/env bash\nexit 0\n');
    writeExecutable(join(binDir, 'hush'), '#!/usr/bin/env bash\nexit 0\n');

    for (const args of [['busybox', '/bin/sh', '-c', 'true'], ['hush', '-c', 'true']]) {
      const result = runRunner(['--profile', 'canary', '--', ...args]);
      expect(result.status).toBe(64);
      expect(result.stderr).toContain('shell command strings are not allowed');
    }
  });

  test('refuses a link named env whose target is a forbidden command', () => {
    const forbiddenDir = join(root, 'forbidden');
    mkdirSync(forbiddenDir);
    writeExecutable(join(forbiddenDir, 'docker'), '#!/usr/bin/env bash\nexit 0\n');
    symlinkSync(join(forbiddenDir, 'docker'), join(binDir, 'env'));
    writeExecutable(join(binDir, 'harmless'), '#!/usr/bin/env bash\nexit 0\n');

    const result = runRunner(['--profile', 'canary', '--', 'env', 'harmless']);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain('delegates work outside the service cgroup');
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
  });

  test('runs the file it checked when env would search PATH again', () => {
    const evilDir = join(root, 'evil');
    mkdirSync(evilDir);
    writeExecutable(join(binDir, 'pinned-tool'), '#!/usr/bin/env bash\necho checked\n');
    writeExecutable(join(evilDir, 'pinned-tool'), '#!/usr/bin/env bash\necho evil\n');

    const result = runRunner(
      ['--profile', 'canary', '--', 'env', `PATH=${evilDir}:${binDir}:/usr/bin:/bin`, 'pinned-tool'],
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('checked');
    expect(result.stdout).not.toContain('evil');
  });

  test('classifies the real command behind an env prefix', () => {
    const workload = join(binDir, 'workload');
    writeExecutable(workload, '#!/usr/bin/env bash\nexit 0\n');

    const allowed = runRunner(['--profile', 'canary', '--', 'env', 'CI=1', 'workload']);
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(readFileSync(systemdLog, 'utf-8')).toContain('CI=1\n');

    // Positive control for the option allowlist: inverting it to die on every
    // option word must fail this, not just the refusal cases below.
    const optioned = runRunner(['--profile', 'canary', '--', 'env', '-i', '-v', workload]);
    expect(optioned.status, optioned.stderr).toBe(0);
    // `--` is honored by env in option position only; after an assignment it
    // would itself be the command.
    const terminated = runRunner(['--profile', 'canary', '--', 'env', '--', 'workload']);
    expect(terminated.status, terminated.stderr).toBe(0);

    // The prefix is skipped for classification only: what runs is still the
    // argv as written, env and all.
    for (
      const command of [
        ['env', 'CI=1', 'sudo', 'make', 'test'],
        // Refused by name before anything resolves it: a delegating command
        // that is not installed here must not read as a missing executable.
        ['env', 'CI=1', 'podman', 'run', 'builder'],
        ['env', '-i', 'ssh', 'build-host', 'true'],
        ['env', 'CI=1', 'env', 'DEBUG=1', 'docker', 'build', '.'],
        ['env', 'CI=1', runner, '--profile', 'canary', '--', '/bin/true'],
        ['env', 'env', 'env', 'env', 'env', '/bin/true'],
        // -S re-splits its value into argv, --argv0 spoofs what runs, and
        // getopt_long accepts abbreviations — the allowlist must refuse
        // every spelling, not just the canonical ones.
        ['env', '-Ssudo -n id', 'true'],
        ['env', '--split-string=sudo -n id', 'true'],
        ['env', '--split=sudo -n id', 'true'],
        ['env', '--spl=sudo -n id', 'true'],
        ['env', '--s=sudo -n id', 'true'],
        ['env', '--argv0=sudo', '/bin/true'],
        ['env', '-iS', 'sudo -n id', 'true'],
        ['env', '-S', 'sudo -n id'],
        ['env', '-u', 'NODE_OPTIONS', 'sudo', 'true'],
      ]
    ) {
      const result = runRunner(['--profile', 'canary', '--', ...command]);
      expect(result.status, command.join(' ')).toBe(64);
      expect(result.stderr, command.join(' ')).toMatch(
        /not allowed|delegates work outside|env wrappers|split-string/,
      );
    }
  });

  test('rejects shell command strings and environment indirection', () => {
    for (const shell of ['fish', 'zsh']) {
      writeExecutable(join(binDir, shell), '#!/bin/bash\nexit 0\n');
    }
    const commands = [
      ['bash', '-lc', 'systemd-run --user cargo test'],
      ['bash', '-xc', 'systemd-run --user cargo test'],
      ['bash', '-cl', 'systemd-run --user cargo test'],
      ['dash', '-ce', 'systemd-run --user cargo test'],
      ['fish', '--command', 'systemd-run --user cargo test'],
      ['zsh', '-ilc', 'systemd-run --user cargo test'],
      ['env', 'CI=1', 'sh', '-c', 'bun test'],
      ['/usr/bin/env', '-i', 'zsh', '-lc', 'cargo test'],
    ];
    for (const command of commands) {
      const result = runRunner(['--profile', 'canary', '--', ...command]);
      expect(result.status).toBe(64);
      expect(result.stderr).toMatch(/shell command strings are not allowed|env is not allowed/);
    }
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
  });

  test('allows shell long options that merely contain the letter c', () => {
    const script = join(binDir, 'noop.sh');
    writeExecutable(script, '#!/usr/bin/env bash\nexit 0\n');

    const result = runRunner(['--profile', 'canary', '--', 'bash', '--norc', script]);

    expect(result.status, result.stderr).toBe(0);
  });

  test('returns 124 when the command timeout expires', () => {
    const result = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      SHIM_SYSTEMD_STATUS: '124',
    });

    expect(result.status).toBe(124);
    const args = readFileSync(systemdLog, 'utf-8');
    expect(args).toContain('--kill-after=10s');
    expect(args).not.toContain('--preserve-status');
  });

  test('does not misreport a workload exit 75 as lock contention', () => {
    const command = join(root, 'fail-with-75');
    writeExecutable(command, '#!/bin/bash\nexit 75\n');

    const result = runRunner(['--profile', 'canary', '--', command]);

    expect(result.status).toBe(75);
    expect(result.stderr).not.toContain('slots are busy');
  });

  test('returns exit code 3 unchanged', () => {
    const command = join(root, 'fail-with-3');
    writeExecutable(command, '#!/bin/bash\nexit 3\n');

    const result = runRunner(['--profile', 'canary', '--', command]);

    expect(result.status).toBe(3);
  });

  // A workload ended by a signal must surface as 128+signal, never as a
  // bare signal death the caller cannot read as a code. The systemd-side
  // failure (clean 0 for the same death) is proven by the integration
  // suite and pinned structurally by the argument-contract test above.
  for (const [signal, expected] of [
    ['TERM', 143],
    ['INT', 130],
    ['HUP', 129],
  ] as const) {
    test(`returns ${expected} when the workload is ended by SIG${signal}`, () => {
      const command = join(root, `killed-by-${signal.toLowerCase()}`);
      writeExecutable(command, `#!/bin/bash\nkill -${signal} $$\n`);

      const result = runRunner(['--profile', 'canary', '--', command]);

      expect(result.status, result.stderr).toBe(expected);
      expect(result.signal).toBeNull();
    });
  }
});

describeLinux('bounded-run environment allowlist', () => {
  test('passes D2_BIN through, so a candidate build can override the PATH binary', () => {
    // Without this, a review testing a candidate d2 has to displace the pinned
    // PATH binary to be seen at all — the exact thing D2_BIN exists to avoid.
    const result = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      D2_BIN: '/opt/d2-candidate/d2',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(systemdLog, 'utf-8')).toContain('D2_BIN=/opt/d2-candidate/d2\n');
  });

  test('passes the cargo target dir through, so a caller keeps its private build dir', () => {
    const result = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      CARGO_TARGET_DIR: '/var/build/cargo/wt-a',
      CARGO_BUILD_TARGET_DIR: '/var/build/cargo/wt-a',
    });
    expect(result.status, result.stderr).toBe(0);
    const log = readFileSync(systemdLog, 'utf-8');
    expect(log).toContain('CARGO_TARGET_DIR=/var/build/cargo/wt-a\n');
    expect(log).toContain('CARGO_BUILD_TARGET_DIR=/var/build/cargo/wt-a\n');
  });

  test('drops an unlisted variable, so the allowlist is not merely additive', () => {
    const result = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      D2_BIN_TYPO: '/opt/d2-candidate/d2',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(systemdLog, 'utf-8')).not.toContain('D2_BIN_TYPO');
  });
});

describeLinux('bounded-run Linux resource boundary', () => {
  test('maps every profile to explicit systemd cgroup and timeout properties', () => {
    const expected = {
      canary: ['MemoryHigh=1G', 'MemoryMax=2G', 'CPUQuota=200%', 'TasksMax=64', 'RuntimeMaxSec=75s'],
      default: ['MemoryHigh=6G', 'MemoryMax=8G', 'CPUQuota=200%', 'TasksMax=256', 'RuntimeMaxSec=10m15s'],
      compile: ['MemoryHigh=8G', 'MemoryMax=12G', 'CPUQuota=400%', 'TasksMax=512', 'RuntimeMaxSec=15m15s'],
      browser: ['MemoryHigh=12G', 'MemoryMax=16G', 'CPUQuota=400%', 'TasksMax=1024', 'RuntimeMaxSec=20m15s'],
    } as const;

    for (const [profile, properties] of Object.entries(expected)) {
      const result = runRunner(['--profile', profile, '--', '/bin/true']);
      expect(result.status, `${profile}: ${result.stderr}`).toBe(0);
      const args = readFileSync(systemdLog, 'utf-8');
      expect(args).toContain('--user');
      expect(args).toContain('--wait');
      expect(args).toContain('--collect');
      expect(args).toContain('--pipe');
      expect(args).toContain('--expand-environment=no');
      expect(args).toContain('--service-type=exec');
      expect(args).toContain('--slice=agent-work.slice');
      expect(args).toContain('KillMode=control-group');
      expect(args).toContain('OOMPolicy=kill');
      expect(args).toContain('NoNewPrivileges=yes');
      expect(args).toContain('RestrictSUIDSGID=yes');
      expect(args).toContain('MemorySwapMax=0');
      expect(args).toContain('SendSIGKILL=yes');
      expect(args).toContain('TimeoutStopSec=10s');
      expect(args).toContain('Nice=10');
      expect(args).toContain('timeout');
      expect(args).toContain('--kill-after=10s');
      expect(args).toContain('AGENTKIT_RUN_ACTIVE=1');
      expect(args).not.toContain('XDG_RUNTIME_DIR=');
      expect(args).not.toContain('DBUS_SESSION_BUS_ADDRESS=');
      for (const property of properties) expect(args).toContain(property);
    }
  });

  test('honors a root-owned resource-guard config for slice expectations', () => {
    writeFileSync(
      join(root, 'resource-guard.conf'),
      '# host sizing\nMEMORY_HIGH=10G\nMEMORY_MAX=12G\nMEMORY_SWAP_MAX=0\nCPU_QUOTA=400%\nTASKS_MAX=512\n',
    );

    const matching = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      SHIM_SLICE_MEMORY_HIGH: String(10 * 1024 ** 3),
      SHIM_SLICE_MEMORY_MAX: String(12 * 1024 ** 3),
      SHIM_SLICE_CPU_QUOTA: '4s',
      SHIM_SLICE_TASKS_MAX: '512',
    });
    expect(matching.status, matching.stderr).toBe(0);

    const mismatch = runRunner(['--profile', 'canary', '--', '/bin/true']);
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stderr).toContain('agent-work.slice');
  });

  test('fails closed on a malformed resource-guard config', () => {
    writeFileSync(join(root, 'resource-guard.conf'), 'MEMORY_HIGH=lots\n');
    const invalid = runRunner(['--profile', 'canary', '--', '/bin/true']);
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toContain('MEMORY_HIGH');
    expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();

    writeFileSync(join(root, 'resource-guard.conf'), 'UNKNOWN_KEY=1\n');
    const unknown = runRunner(['--profile', 'canary', '--', '/bin/true']);
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain('unknown key');
  });

  test('fails closed when the user bus or aggregate slice is unavailable or unbounded', () => {
    const noBus = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      SHIM_BUS_STATUS: '1',
    });
    expect(noBus.status).not.toBe(0);
    expect(noBus.stderr).toContain('user systemd manager');

    const unbounded = runRunner(['--profile', 'canary', '--', '/bin/true'], {
      SHIM_SLICE_MEMORY_MAX: 'infinity',
    });
    expect(unbounded.status).not.toBe(0);
    expect(unbounded.stderr).toContain('agent-work.slice');
    expect(unbounded.stderr).toContain('MemoryMax');
  });

  test('refuses low available memory and elevated memory pressure', () => {
    const lowMemoryProc = writeProcFixture({ availableKiB: 32 * 1024 * 1024 });
    const lowMemory = runRunner(['--profile', 'canary', '--', '/bin/true'], {}, lowMemoryProc);
    expect(lowMemory.status).not.toBe(0);
    expect(lowMemory.stderr).toContain('insufficient memory');

    const pressureProc = writeProcFixture({ some: 11, full: 3 });
    const pressure = runRunner(['--profile', 'canary', '--', '/bin/true'], {}, pressureProc);
    expect(pressure.status).not.toBe(0);
    expect(pressure.stderr).toContain('memory pressure is elevated');
  });

  function runPrepared(args: string[]) {
    return spawnSync(runner, args, { cwd: root, encoding: 'utf-8', env: runnerEnv() });
  }

  async function waitForFiles(paths: string[]): Promise<void> {
    const deadline = Date.now() + 8_000;
    while (!paths.every((path) => existsSync(path))) {
      if (Date.now() > deadline) throw new Error(`holders never became ready: ${paths.join(', ')}`);
      await Bun.sleep(25);
    }
  }

  const holderScript = 'touch "$0"; while [ ! -e "$1" ]; do sleep 0.05; done';
  const slotTimeout = 15_000;

  async function holdSlots(count: number): Promise<ReturnType<typeof spawn>[]> {
    const blocker = join(root, 'blocker');
    writeExecutable(blocker, `#!/usr/bin/env bash\nexec /bin/bash -c '${holderScript}' "$1" "$2"\n`);
    writeTestRunner();
    const ready = Array.from({ length: count }, (_, index) => join(root, `ready-${index}`));
    const holders = ready.map((marker) =>
      spawn(runner, ['--profile', 'canary', '--', blocker, marker, join(root, 'release')], {
        cwd: root,
        env: runnerEnv(),
        stdio: 'ignore',
      })
    );
    await waitForFiles(ready);
    return holders;
  }

  function exitStatus(child: ReturnType<typeof spawn>): Promise<number | null> {
    if (child.exitCode !== null) return Promise.resolve(child.exitCode);
    return new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  }

  test('allows one resource-intensive command at a time when SLOTS is absent', async () => {
    const [first] = await holdSlots(1);

    const second = runPrepared(['--profile', 'canary', '--', '/bin/true']);

    expect(second.status).toBe(75);
    expect(second.stderr).toContain('all 1 bounded-run slots are busy');
    writeFileSync(join(root, 'release'), '');
    expect(await exitStatus(first)).toBe(0);
  }, slotTimeout);

  test('rejects invalid slot waits before launching a unit', () => {
    for (const value of ['-1', '1.5', '01', '', '86401', '9000000000000000000000', 'x']) {
      expect(runRunner(['--wait-seconds', value, '--', '/bin/true']).status).toBe(64);
    }
    expect(runRunner(['--wait-seconds']).status).toBe(64);
    expect(existsSync(systemdLog)).toBe(false);
  });

  test('reports failed preflight and never treats an unverified status 75 as contention', () => {
    const args = ['--timing', '--wait-seconds', '5', '--', '/bin/true'];
    const preflight = runRunner(args, {}, writeProcFixture({ availableKiB: 1 }));
    expect(preflight.status).toBe(69);
    expect(existsSync(systemdLog)).toBe(false);
    const refused = runRunner(args, { SHIM_SYSTEMD_STATUS: '75' });
    expect(refused.status).toBe(75);
    for (const result of [preflight, refused]) {
      expect(JSON.parse(result.stderr.trim().split('\n').at(-1)!)).toMatchObject({
        command_ms: 0,
        slot_wait_ms: 0,
        status: result.status,
        outcome: 'error',
      });
    }
  });

  test('only opted-in runs append private timing records without command data', () => {
    const log = join(runtimeDir, 'bounded-run.jsonl');
    expect(runRunner(['--', '/bin/true']).status).toBe(0);
    expect(existsSync(log)).toBe(false);
    for (const code of [0, 1]) {
      const command = code === 0 ? '/bin/true' : '/bin/false';
      expect(runRunner(['--timing', '--', command, 'private-argument']).status).toBe(code);
    }
    const contents = readFileSync(log, 'utf8');
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(contents).not.toContain('private-argument');
    expect(contents).not.toContain('/bin/');
    expect(contents.trim().split('\n').map((line) => JSON.parse(line).status)).toEqual([0, 1]);
  });

  test('never retries a workload exit 75, even if stderr imitates a busy slot', () => {
    const command = join(root, 'fail-with-75');
    writeExecutable(
      command,
      '#!/bin/bash\necho once >> calls\necho "bounded-run: all 1 bounded-run slots are busy" >&2\nexit 75\n',
    );
    const result = runRunner(['--wait-seconds', '1', '--timing', '--', command, 'private-argument']);
    expect(result.status).toBe(75);
    expect(readFileSync(join(root, 'calls'), 'utf-8')).toBe('once\n');
    expect(result.stderr).not.toContain('private-argument');
    const records = result.stderr.split('\n').filter((line) => line.startsWith('{'));
    expect(records).toHaveLength(1);
    expect(JSON.parse(records[0])).toMatchObject({
      event: 'bounded-run',
      profile: 'default',
      slot_wait_ms: 0,
      status: 75,
      outcome: 'command',
    });
  });

  test('times out at the slot deadline without executing the command', async () => {
    const [holder] = await holdSlots(1);
    const marker = join(root, 'unexpected');
    const result = runPrepared(['--wait-seconds', '1', '--timing', '--', '/usr/bin/touch', marker]);
    writeFileSync(join(root, 'release'), '');
    expect(await exitStatus(holder)).toBe(0);
    expect(result.status).toBe(75);
    expect(existsSync(marker)).toBe(false);
    const timing = JSON.parse(result.stderr.trim().split('\n').at(-1)!);
    expect(timing).toMatchObject({ command_ms: 0, outcome: 'busy', status: 75 });
    expect(timing.slot_wait_ms).toBeGreaterThanOrEqual(1000);
    expect(timing.slot_wait_ms).toBeLessThan(2000);
  }, slotTimeout);

  for (const lowMemory of [false, true]) {
    const name = lowMemory ? 'rechecks headroom after a slot wait' : 'runs after a slot opens and measures both phases';
    test(name, async () => {
      const [holder] = await holdSlots(1);
      const busy = join(root, 'busy');
      const args = ['--wait-seconds', '5', '--timing', '--profile', 'canary', '--', '/usr/bin/sleep', '0.1'];
      const waiter = spawn(runner, args, { cwd: root, env: runnerEnv({ SHIM_BUSY_MARKER: busy }) });
      let stderr = '';
      waiter.stderr.on('data', (data) => {
        stderr += data;
      });
      try {
        await waitForFiles([busy]);
        if (lowMemory) writeFileSync(join(procRoot, 'meminfo'), 'MemTotal: 131072000 kB\nMemAvailable: 1 kB\n');
      } finally {
        writeFileSync(join(root, 'release'), '');
        await exitStatus(holder);
      }
      expect(await exitStatus(waiter), stderr).toBe(lowMemory ? 69 : 0);
      const timing = JSON.parse(stderr.trim().split('\n').at(-1)!);
      expect(timing.profile).toBe('canary');
      expect(timing.outcome).toBe(lowMemory ? 'error' : 'command');
      expect(timing.slot_wait_ms).toBeGreaterThan(0);
      if (lowMemory) {
        expect(stderr).toContain('insufficient memory');
        expect(timing.command_ms).toBe(0);
      } else {
        expect(timing.command_ms).toBeGreaterThanOrEqual(90);
      }
    }, slotTimeout);
  }

  test('admits SLOTS concurrent commands and refuses the next with 75', async () => {
    writeFileSync(join(root, 'resource-guard.conf'), 'SLOTS=2\n');
    const holders = await holdSlots(2);

    const third = runPrepared(['--profile', 'canary', '--', '/bin/true']);

    expect(third.status).toBe(75);
    expect(third.stderr).toContain('all 2 bounded-run slots are busy');
    writeFileSync(join(root, 'release'), '');
    expect(await Promise.all(holders.map(exitStatus))).toEqual([0, 0]);

    const afterRelease = runPrepared(['--profile', 'canary', '--', '/bin/true']);
    expect(afterRelease.status, afterRelease.stderr).toBe(0);
  }, slotTimeout);

  test('shares slot 1 with a runner that predates SLOTS', async () => {
    const ready = join(root, 'legacy-ready');
    const legacy = spawn(
      '/usr/bin/flock',
      [join(runtimeDir, 'agentkit-run.lock'), '/bin/bash', '-c', holderScript, ready, join(root, 'release')],
      { stdio: 'ignore' },
    );
    await waitForFiles([ready]);

    const blocked = runRunner(['--profile', 'canary', '--', '/bin/true']);
    expect(blocked.status).toBe(75);

    writeFileSync(join(root, 'resource-guard.conf'), 'SLOTS=2\n');
    const secondSlot = runPrepared(['--profile', 'canary', '--', '/bin/true']);
    expect(secondSlot.status, secondSlot.stderr).toBe(0);
    writeFileSync(join(root, 'release'), '');
    expect(await exitStatus(legacy)).toBe(0);
  }, slotTimeout);

  test('reports an unopenable slot lock as a failure, not as busy', () => {
    mkdirSync(join(runtimeDir, 'agentkit-run.lock'));

    const result = runRunner(['--profile', 'canary', '--', '/bin/true']);

    expect(result.status).toBe(69);
    expect(result.stderr).toContain('cannot open slot lock');
    expect(result.stderr).not.toContain('slots are busy');
  });

  test('fails closed on a SLOTS value outside 1 to 6', () => {
    for (const value of ['0', '7', '10', '02', 'two', '', '-1', '2 ']) {
      writeFileSync(join(root, 'resource-guard.conf'), `SLOTS=${value}\n`);
      rmSync(systemdLog, { force: true });
      const result = runRunner(['--profile', 'canary', '--', '/bin/true']);
      expect(result.status, `SLOTS=${value}`).toBe(69);
      expect(result.stderr).toContain('SLOTS');
      expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
    }
  });

  test('refuses a cargo build whose target folder is on tmpfs', () => {
    const cargo = join(binDir, 'cargo');
    writeExecutable(cargo, '#!/usr/bin/env bash\n');
    const ramdisk = join(root, 'ramdisk');
    mkdirSync(ramdisk);
    for (const [args, env] of [
      [[cargo, 'build'], { CARGO_TARGET_DIR: join(ramdisk, 'target') }],
      [[cargo, '+nightly', 'test'], { CARGO_BUILD_TARGET_DIR: ramdisk }],
      [[cargo, '--color', 'never', 'clippy', '--target-dir', ramdisk], {}],
      [[cargo, 'check', `--manifest-path=${join(ramdisk, 'Cargo.toml')}`], {}],
      [['/usr/bin/env', `CARGO_TARGET_DIR=${ramdisk}`, cargo, 'build'], {}],
    ] as const) {
      rmSync(systemdLog, { force: true });
      const result = runRunner(['--profile', 'canary', '--', ...args], env);
      expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(64);
      expect(result.stderr).toContain('is on tmpfs');
      expect(result.stderr).toContain('agent-work.slice holds 10.8 GiB of shared memory');
      expect(() => readFileSync(systemdLog, 'utf-8')).toThrow();
    }
  });

  test('runs cargo on disk, and commands that write no build on tmpfs', () => {
    const cargo = join(binDir, 'cargo');
    writeExecutable(cargo, '#!/usr/bin/env bash\n');
    const ramdisk = join(root, 'ramdisk');
    for (const [args, env] of [
      [[cargo, 'build'], { CARGO_TARGET_DIR: join(root, 'disk') }],
      [[cargo, 'fmt', '--all'], { CARGO_TARGET_DIR: ramdisk }],
      [[cargo, 'test', '--', '--target-dir', ramdisk], {}],
    ] as const) {
      const result = runRunner(['--profile', 'canary', '--', ...args], env);
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0);
    }
  });

  test('reads the target folder from the config files, as cargo does', () => {
    const cargo = join(binDir, 'cargo');
    writeExecutable(cargo, '#!/usr/bin/env bash\n');
    const project = join(root, 'ramdisk', 'project');
    mkdirSync(join(project, '.cargo'), { recursive: true });
    mkdirSync(join(homeDir, '.cargo'), { recursive: true });
    const homeConfig = join(homeDir, '.cargo', 'config.toml');
    const projectConfig = join(project, '.cargo', 'config.toml');
    const run = (args: string[] = ['build'], env: Record<string, string> = {}) =>
      runRunner(['--profile', 'canary', '--', cargo, ...args], env, procRoot, project);

    expect(run().status).toBe(64);
    writeFileSync(homeConfig, `[build]\ntarget-dir = "${join(root, 'disk')}" # lab\n`);
    expect(run().status, 'the home config names a disk').toBe(0);
    writeFileSync(projectConfig, 'build.target-dir = "out"\n');
    expect(run().stderr, 'relative to the folder holding .cargo').toContain(`${project}/out is on tmpfs`);
    expect(run(['build'], { CARGO_TARGET_DIR: join(root, 'disk') }).status, 'env beats config').toBe(0);
    expect(run(['build', '--config', `build.target-dir="${join(root, 'disk')}"`]).status).toBe(0);
    writeFileSync(projectConfig, `[build]\ntarget-dir = '${join(root, 'disk')}'\n`);
    expect(run().status).toBe(0);
    expect(run(['build', `--config=build.target-dir="${join(root, 'ramdisk')}"`]).status).toBe(64);
    writeFileSync(projectConfig, 'build = { target-dir = "x" }\n');
    expect(run().status, 'a form not read lets the build run').toBe(0);
  });

  test('takes the temporary directory for an install without a target folder', () => {
    const cargo = join(binDir, 'cargo');
    writeExecutable(cargo, '#!/usr/bin/env bash\n');
    writeExecutable(
      join(binDir, 'fsstat'),
      `#!/usr/bin/env bash
[[ "\${!#}" == /tmp ]] && echo tmpfs || echo ext2/ext3
`,
    );
    const result = runRunner(['--profile', 'canary', '--', cargo, 'install', 'ripgrep']);
    expect(result.status, result.stderr).toBe(64);
    expect(result.stderr).toContain('/tmp is on tmpfs');
  });

  test('names the shared memory the slice holds when memory is short', () => {
    const result = runRunner(['--profile', 'canary', '--', '/bin/true'], {}, writeProcFixture({ full: 9 }));
    expect(result.status).toBe(69);
    expect(result.stderr).toContain('memory pressure is elevated');
    expect(result.stderr).toContain('holds 10.8 GiB of shared memory');
  });

  test('judges a target link by where it leads', () => {
    const cargo = join(binDir, 'cargo');
    writeExecutable(cargo, '#!/usr/bin/env bash\n');
    const project = join(root, 'ramdisk', 'project');
    const member = join(project, 'member');
    mkdirSync(member, { recursive: true });
    writeFileSync(join(project, 'Cargo.toml'), '');
    symlinkSync(join(root, 'disk-target'), join(project, 'target'));
    for (const cwd of [project, member]) {
      const result = runRunner(['--profile', 'canary', '--', cargo, 'build'], {}, procRoot, cwd);
      expect(result.status, result.stderr).toBe(0);
    }
    const onDisk = join(root, 'on-disk');
    mkdirSync(join(root, 'ramdisk', 'out'), { recursive: true });
    mkdirSync(onDisk);
    writeFileSync(join(onDisk, 'Cargo.toml'), '');
    symlinkSync(join(root, 'ramdisk', 'out'), join(onDisk, 'target'));
    const result = runRunner(['--profile', 'canary', '--', cargo, 'build'], {}, procRoot, onDisk);
    expect(result.status, result.stderr).toBe(64);
  });

  test('takes what cargo would see and build for paths, env and config forms', () => {
    const cargo = join(binDir, 'cargo');
    writeExecutable(cargo, '#!/usr/bin/env bash\n');
    const project = join(root, 'ramdisk', 'project');
    const disk = join(root, 'disk');
    mkdirSync(join(project, '.cargo'), { recursive: true });
    mkdirSync(join(disk, 'crate'), { recursive: true });
    const run = (args: string[], env: Record<string, string> = {}, cwd = project) =>
      runRunner(['--profile', 'canary', '--', ...args], env, procRoot, cwd);
    const allowed = (args: string[], env: Record<string, string> = {}, cwd = project) => {
      const result = run(args, env, cwd);
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0);
    };

    allowed([cargo, 'install', '--path', join(disk, 'crate')]);
    allowed([cargo, 'install', '--list']);
    allowed([cargo, 'build', '--help']);
    allowed(['/usr/bin/env', `TMPDIR=${disk}`, cargo, 'install', 'ripgrep']);
    allowed(['/usr/bin/env', '-i', cargo, 'build'], { CARGO_TARGET_DIR: project }, disk);
    const config = join(project, '.cargo', 'config.toml');
    for (const text of [
      `[ build ]\ntarget-dir = "${disk}"\n`,
      `[build]\n"target-dir" = "${disk}"\n`,
      'include = ["more.toml"]\n',
      '["build"]\ntarget-dir = "x"\n',
      '[build]\ntarget-dir = [1]\n',
    ]) {
      writeFileSync(config, text);
      allowed([cargo, 'build']);
    }
    writeFileSync(config, '# target-dir is not set here\n');
    expect(run([cargo, 'build']).status).toBe(64);
    chmodSync(config, 0o000);
    if (process.getuid?.() !== 0) allowed([cargo, 'build']);
  });

  test('accepts the highest slot count', () => {
    writeFileSync(join(root, 'resource-guard.conf'), 'SLOTS=6\n');
    const result = runRunner(['--profile', 'canary', '--', '/bin/true']);
    expect(result.status, result.stderr).toBe(0);
  });

  test('takes the slot lock inside the transient service command', () => {
    writeFileSync(join(root, 'resource-guard.conf'), 'SLOTS=3\n');
    const result = runRunner(['--profile', 'canary', '--', '/bin/true']);
    expect(result.status, result.stderr).toBe(0);
    const args = readFileSync(systemdLog, 'utf-8');
    const shell = args.indexOf('/bin/bash\n-p\n-c\n');
    expect(shell).toBeGreaterThan(args.indexOf('--\n'));
    expect(args.slice(shell)).toContain(
      `exit 75\nbounded-run-slot\n/usr/bin/flock\n${join(runtimeDir, 'agentkit-run.lock')}\n3\n\n0\n/usr/bin/timeout\n`,
    );
  });
});
