import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from './harness.ts';
import { bashes, runScript } from './run.ts';

// git-police and others print their verdict from an EXIT trap when set -e
// kills them. That verdict belongs to the police, so the batch must capture it
// like any other output and never let it reach the caller beside a refusal.
const TRAPPED = '{"systemMessage":"TRAPPED"}\n';
const REFUSAL = '{"decision":"block","reason":"STOP"}\n';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'police-batch-trap-'));
  copyFileSync(join(repoRoot, 'hooks', 'claude', 'police-batch.sh'), join(dir, 'police-batch.sh'));
  writeFileSync(
    join(dir, 'trap-police.sh'),
    [
      'set -euo pipefail',
      'on_exit() { local c=$?; [[ $c -eq 0 ]] && return 0; trap - EXIT; printf \'%s\\n\' \'{"systemMessage":"TRAPPED"}\'; exit 0; }',
      'trap on_exit EXIT',
      'x=$(agentkit_no_such_command)',
      'printf unreachable',
      '',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'block-police.sh'), `printf '%s' '${REFUSAL.trimEnd()}'\nprintf '\\n'\n`);
  mkdirSync(join(dir, 'home'));
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function run(bash: string, police: string[], scratch: boolean) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: join(dir, 'home'),
    TMPDIR: scratch ? dir : join(dir, 'no-such-dir'),
  };
  return runScript(bash, [join(dir, 'police-batch.sh'), ...police], '{}', dir, env);
}

describe('police-batch.sh and a police that dies under set -e', () => {
  for (const bash of bashes()) {
    for (const scratch of [true, false]) {
      const where = `${bash}, ${scratch ? 'scratch file' : 'no scratch file'}`;

      test(`a lone police's trap verdict is its answer [${where}]`, async () => {
        const r = await run(bash, ['trap-police.sh'], scratch);
        expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 0, stdout: TRAPPED });
      });

      test(`a refusal after it is returned alone [${where}]`, async () => {
        const r = await run(bash, ['trap-police.sh', 'block-police.sh'], scratch);
        expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 0, stdout: REFUSAL });
      });
    }
  }
});
