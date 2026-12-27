import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hooksDir = join(import.meta.dir, '..', '..', 'hooks', 'claude');

// Under `set -o pipefail`, a consumer that leaves early (head -1, grep -q)
// SIGPIPEs the writer and the hook exits 141. The harness reads a non-zero
// exit as "allow", so a large command must not be able to switch a gate off.
function run(hook: string, command: string, cwd: string, extraPath = '') {
  const res = spawnSync('bash', [join(hooksDir, hook)], {
    cwd,
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf-8',
    env: { PATH: `${extraPath}${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: cwd, XDG_CONFIG_HOME: join(cwd, '.config') },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: res.status, out: res.stdout ?? '' };
}

const cdLines = (n: number) => Array.from({ length: n }, (_, i) => `cd /tmp/x${i}`).join('\n');

describe('hooks stay a gate on a command larger than the pipe buffer', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agentkit-pipefail-'));
  const big = cdLines(20_000);
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'bin'));
  writeFileSync(join(cwd, 'bin', 'glab'), '#!/usr/bin/env bash\n[[ "$1 $2" == "api /user" ]] && echo \'{"username":"tester"}\'\nexit 0\n');
  chmodSync(join(cwd, 'bin', 'glab'), 0o755);

  test('mr-police: a REST pulls POST with a >32 KB heredoc body and no assignee is denied', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join('\n');
    const r = run('mr-police.sh', `gh api -X POST repos/o/r/pulls <<EOF\n${lines}\nEOF`, cwd);
    expect(r.status).toBe(0);
    expect(r.out).toContain('REST API with no assignee');
  });

  test('mr-police: the cd and --repo lookups do not exit 141', () => {
    const r = run('mr-police.sh', `glab mr create --assignee me --title x --description y --repo g/r\n${big}`, cwd, `${join(cwd, 'bin')}:`);
    expect(r.status).toBe(0);
  }, 20_000);

  test('issue-police: the cd lookup does not exit 141 and the creation is still refused', () => {
    const r = run('issue-police.sh', `gh issue create --title x --body y\n${big}`, cwd);
    expect(r.status).toBe(0);
    expect(r.out).toContain('"deny"');
  });

  test('kubectl-police: a Kargo apply padded past the pipe buffer is still denied', () => {
    const r = run('kubectl-police.sh', `kubectl apply -f x.yaml\n${'stage\n'.repeat(40_000)}`, cwd);
    expect(r.status).toBe(0);
    expect(r.out).toContain('"deny"');
  });

  test('git-police: the cd lookup does not exit 141', () => {
    const r = run('git-police.sh', `${big}\ngit commit -m x`, cwd);
    expect(r.status).toBe(0);
  }, 20_000);
});
