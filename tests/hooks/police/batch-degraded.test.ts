import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropFixture, type Fixture, makeFixture, repoRoot } from './harness.ts';
import { bashes, runScript, utf8Locale } from './run.ts';

// A refusal must survive the machine around it: a full disk, an old jq, a
// police that does not parse, a command padded to outlast the hook's timeout.
const HOOKS = join(repoRoot, 'hooks', 'claude');
const BASH_POLICE = new Set(
  'git issue kubectl pkg pages resource selfmatch mr taste prose editor'.split(' ').map((name) => `${name}-police.sh`),
);
const REFUSAL = '{"decision":"block","reason":"STOP"}\n';

let fixture: Fixture;
let toys: string;

beforeAll(() => {
  fixture = makeFixture();
  toys = mkdtempSync(join(tmpdir(), 'police-batch-degraded-'));
  mkdirSync(join(toys, 'lib'));
  mkdirSync(join(toys, 'jq16'));
  copyFileSync(join(HOOKS, 'police-batch.sh'), join(toys, 'police-batch.sh'));
  copyFileSync(join(HOOKS, 'lib', 'hook-input.sh'), join(toys, 'lib', 'hook-input.sh'));
  const police: Record<string, string> = {
    json: `printf '%s\\n' '${REFUSAL.trimEnd()}'`,
    status: "printf 'STOP\\n' >&2\nexit 2",
    quiet: ':',
    broken: 'if then ((',
    failing: 'exit 1',
    advice: 'printf advice',
    context: `printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"context"}}'`,
  };
  for (const [name, body] of Object.entries(police)) writeFileSync(join(toys, `${name}-police.sh`), `${body}\n`);
  // jq 1.6 ends raw input at the first NUL.
  writeFileSync(
    join(toys, 'jq16', 'jq'),
    `#!/bin/bash\nIFS= read -r -d '' text\nprintf '%s' "$text" | "${Bun.which('jq')}" "$@"\n`,
    { mode: 0o755 },
  );
});

afterAll(() => {
  if (fixture) dropFixture(fixture);
  if (toys) rmSync(toys, { recursive: true, force: true });
});

const payload = (command: string, cwd: string) =>
  JSON.stringify({ session_id: 's', cwd, tool_name: 'Bash', tool_input: { command } });

type RunOptions = { input?: string; path?: string; fullDisk?: boolean; config?: string };

function run(bash: string, args: string[], opts: RunOptions = {}) {
  const env = {
    PATH: `${opts.path ? `${opts.path}:` : ''}${process.env.PATH}`,
    HOME: toys,
    TMPDIR: toys,
    // bash's string operations are several times slower in a UTF-8 locale.
    LC_ALL: utf8Locale(),
    ...(opts.config ? { XDG_CONFIG_HOME: opts.config } : {}),
  };
  // A file size limit of zero lets files be created and fails every write.
  const full = ['-c', 'trap "" XFSZ; ulimit -f 0; exec "$0" "$@"', bash, ...args];
  return runScript(bash, opts.fullDisk ? full : args, opts.input ?? '{}', fixture.featureRepo, env);
}

// CPU time of the script and everything it waited for: what it costs to judge
// a command, however busy the machine that runs the test.
async function timed(bash: string, args: string[], opts: RunOptions) {
  const clocked = ['-c', 'TIMEFORMAT="cpu %U %S"; time "$0" "$@"', bash, ...args];
  const result = await run(bash, clocked, opts);
  const [, user, system] = result.stderr.match(/^cpu ([\d.]+) ([\d.]+)$/m) ?? [];
  return { ...result, seconds: Number(user) + Number(system) };
}
const batch = (...police: string[]) => [join(toys, 'police-batch.sh'), ...police.map((p) => `${p}-police.sh`)];

for (const bash of bashes()) {
  describe(`police on a degraded machine [${bash}]`, () => {
    test('a full disk loses neither kind of refusal, nor its reason', async () => {
      const json = await run(bash, batch('quiet', 'json', 'quiet'), { fullDisk: true });
      expect({ code: json.code, stdout: json.stdout }).toEqual({ code: 0, stdout: REFUSAL });
      const status = await run(bash, batch('quiet', 'status', 'quiet'), { fullDisk: true });
      expect({ code: status.code, stderr: status.stderr }).toEqual({ code: 2, stderr: 'STOP\n' });
      expect(readdirSync(toys).filter((name) => name.startsWith('agentkit-police-batch'))).toEqual([]);
    });

    test('git-police judges the repository a command names with no temp file to write', async () => {
      for (const command of [
        `git -C ${fixture.plainRepo} commit -m hello`,
        `cd ${fixture.plainRepo} && git commit -m hello`,
      ]) {
        const r = await run(bash, [join(HOOKS, 'git-police.sh')], {
          input: payload(command, fixture.featureRepo),
          fullDisk: true,
        });
        expect({ command, refused: r.stdout.includes('"block"') }).toEqual({ command, refused: true });
      }
    });

    test('a police that does not parse blocks in the batch as it does alone', async () => {
      expect((await run(bash, [join(toys, 'broken-police.sh')])).code).toBe(2);
      expect((await run(bash, batch('quiet', 'broken'))).code).toBe(2);
      expect((await run(bash, batch('quiet', 'failing'))).code).toBe(1);
    });

    test('every advisory survives a jq that stops reading at NUL', async () => {
      const r = await run(bash, batch('advice', 'context'), { path: join(toys, 'jq16') });
      expect(JSON.parse(r.stdout)).toEqual({
        systemMessage: 'advice',
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'context' },
      });
    });

    test('newlines after a command do not outlast the timeout', async () => {
      const input = payload(`git push --force origin feat${'\n'.repeat(64_000)}`, fixture.featureRepo);
      const r = await timed(bash, [join(HOOKS, 'git-police.sh')], { input });
      expect(r.stdout).toContain('"block"');
      expect(r.seconds).toBeLessThan(10);
    }, 120_000);

    test('no long command outlasts the timeout, alone or in the batch', async () => {
      const config = join(toys, 'config', 'agentkit');
      mkdirSync(config, { recursive: true });
      writeFileSync(join(config, 'config.yaml'), 'resource-police:\n  enabled: true\ndelegation-police:\n  enabled: true\n');
      const police = readdirSync(HOOKS).filter((name) => name.endsWith('-police.sh') && BASH_POLICE.has(name));
      expect(police).toHaveLength(BASH_POLICE.size);
      const refused = 'git push --force origin feat';
      const fillers = ['g'.repeat(200_000), 'g '.repeat(50_000), '"'.repeat(7_000), 'a;'.repeat(12_000)];
      for (const long of fillers.map((filler) => `${refused}\n${filler}`)) {
        const input = payload(long, fixture.featureRepo);
        for (const args of [...police.map((name) => [name]), ['police-batch.sh', ...police]]) {
          const r = await timed(bash, [join(HOOKS, args[0]!), ...args.slice(1)], { input, config: join(toys, 'config') });
          expect({ hook: args[0], inTime: r.seconds < 10 }).toEqual({ hook: args[0], inTime: true });
          if (args[0] === 'git-police.sh' || args[0] === 'police-batch.sh') expect(r.stdout).toContain('"block"');
        }
      }
    }, 300_000);
  });
}
