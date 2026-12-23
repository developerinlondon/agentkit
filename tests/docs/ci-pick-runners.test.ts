import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { YAML } from 'bun';

const repoRoot = join(import.meta.dir, '..', '..');

interface Workflow {
  jobs: Record<string, { steps: { id?: string; run?: string }[] }>;
}

const workflow = YAML.parse(
  readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf-8'),
) as Workflow;
const script = workflow.jobs['pick-runners']?.steps.find((step) => step.id === 'pick')?.run;

interface Runner {
  busy?: boolean;
  status?: string;
  deepmini?: boolean;
}

function mac(runners: Runner[] | null): unknown {
  const dir = mkdtempSync(join(tmpdir(), 'agentkit-pick-'));
  try {
    const listing = {
      runners: (runners ?? []).map((runner) => ({
        status: runner.status ?? 'online',
        busy: runner.busy ?? false,
        labels: ['self-hosted', 'macOS', 'ARM64', ...(runner.deepmini ? ['deepmini'] : [])].map(
          (name) => ({ name }),
        ),
      })),
    };
    writeFileSync(join(dir, 'runners.json'), JSON.stringify(listing));
    // Stands in for `gh api <path> --jq <filter>`; a null listing is a refused call.
    writeFileSync(
      join(dir, 'gh'),
      runners === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\nexec jq -r "$4" '${dir}/runners.json'\n`,
    );
    chmodSync(join(dir, 'gh'), 0o755);
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', script ?? 'exit 99'], {
      encoding: 'utf-8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: 'owner/repo',
        IS_FORK: 'false',
        SELF_HOSTED_MAC: 'on',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const matrix = JSON.parse(readFileSync(output, 'utf-8').replace(/^matrix=/, '')) as unknown[];
    return matrix[1];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const anyMac = ['self-hosted', 'macOS', 'ARM64'];

describe('pick-runners chooses the macOS runner', () => {
  test('an idle deepmini runner wins over an idle laptop', () => {
    expect(mac([{}, { deepmini: true }])).toEqual([...anyMac, 'deepmini']);
  });

  test('the laptop is used only when no deepmini runner is idle', () => {
    expect(mac([{}, { deepmini: true, busy: true }])).toEqual(anyMac);
    expect(mac([{}, { deepmini: true, status: 'offline' }])).toEqual(anyMac);
  });

  test('no idle runner, or a listing that fails, means the hosted runner', () => {
    expect(mac([{ busy: true }, { deepmini: true, busy: true }])).toEqual(['macos-15']);
    expect(mac(null)).toEqual(['macos-15']);
  });
});
