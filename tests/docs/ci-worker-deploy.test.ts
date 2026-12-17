import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YAML } from 'bun';

interface Job {
  if?: string;
  outputs?: Record<string, string>;
  permissions?: Record<string, string>;
  needs?: string[];
  concurrency?: { group: string; 'cancel-in-progress': boolean | string };
  steps?: { id?: string; name?: string; if?: string; run?: string; uses?: string }[];
}

const workflow = YAML.parse(
  readFileSync(join(import.meta.dir, '..', '..', '.github/workflows/ci.yml'), 'utf-8'),
) as { concurrency: { group: string; 'cancel-in-progress': string }; jobs: Record<string, Job> };
const publish = workflow.jobs['worker-publish'] as Job;

// A merged worker change must ship: "merged, green, not deployed" is the failure.
describe('every merge to main deploys the Pages worker', () => {
  test('a newer main run never cancels the one that is deploying', () => {
    expect(workflow.concurrency['cancel-in-progress']).toBe("${{ github.ref != 'refs/heads/main' }}");
    expect(publish.concurrency?.['cancel-in-progress']).toBe(false);
  });

  test('a scheduled or manual run on main never displaces a pending push run', () => {
    expect(workflow.concurrency.group).toContain('${{ github.event_name }}');
  });

  test('the job runs on every push to main', () => {
    expect(publish.if).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  });

  test('the only thing that can skip the deploy is the commit not being main\'s head', () => {
    const steps = publish.steps ?? [];
    const conditions = [...new Set(steps.filter((step) => step.if !== undefined).map((step) => step.if))];
    expect(conditions).toEqual(["steps.current.outputs.deploy == 'true'"]);
    const gate = steps.find((step) => step.id === 'current');
    expect(gate?.if).toBeUndefined();
    expect(gate?.run).toContain('git rev-parse origin/main');
    expect(gate?.run).toMatch(/"\$head" = "\$GITHUB_SHA"/);
    expect(gate?.run).toContain('::notice');
  });

  test('every deploying step waits for that check', () => {
    const steps = publish.steps ?? [];
    const check = steps.findIndex((step) => step.id === 'current');
    const deploying = steps.filter((step) => /wrangler|bun install|install-toolchain/.test(`${step.run ?? ''}${step.uses ?? ''}`));
    expect(deploying.length).toBeGreaterThan(0);
    for (const step of deploying) {
      expect(steps.indexOf(step)).toBeGreaterThan(check);
      expect(step.if).toBe("steps.current.outputs.deploy == 'true'");
    }
  });

  test('migrations run after a recorded bookmark and before the deploy', () => {
    const runs = (publish.steps ?? []).map((step) => step.run ?? '').join('\n');
    const bookmark = runs.indexOf('d1 time-travel info');
    const migrate = runs.indexOf('d1 migrations apply');
    const deploy = runs.indexOf('wrangler.js deploy');
    expect(bookmark).toBeGreaterThan(-1);
    expect(migrate).toBeGreaterThan(bookmark);
    expect(deploy).toBeGreaterThan(migrate);
  });

  test('the CI gate fails a main push whose worker publish did not succeed', () => {
    const gate = (workflow.jobs['ci-gate']?.steps ?? []).map((step) => step.run ?? '').join('\n');
    expect(workflow.jobs['ci-gate']?.needs).toContain('worker-publish');
    expect(gate).toMatch(/refs\/heads\/main[\s\S]*WORKER_PUBLISH_RESULT" != 'success'/);
  });
});

describe('a superseded main push confirms its change shipped or goes red', () => {
  const confirm = workflow.jobs['worker-deploy-confirm'] as Job;

  test('it runs after a publish that skipped for not being main\'s head, outside the deploy lock', () => {
    expect(publish.outputs?.deploy).toBe('${{ steps.current.outputs.deploy }}');
    expect(confirm.needs).toEqual(['worker-publish']);
    expect(confirm.if).toContain("needs.worker-publish.outputs.deploy == 'false'");
    expect(confirm.if).toContain("github.ref == 'refs/heads/main'");
    expect(confirm.concurrency).toBeUndefined();
    expect(confirm.permissions?.actions).toBe('read');
    expect((confirm.steps ?? []).map((step) => step.run ?? '').join('\n')).toContain('scripts/await-worker-deploy.sh');
  });

  // The head's publish job, polled in order: each array entry is one poll.
  function runAwait(states: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'await-deploy-'));
    try {
      writeFileSync(join(dir, 'states'), states.join('\n') + '\n');
      writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash
case "$2" in
  */commits/main) echo headsha ;;
  */runs\\?*) echo 42 ;;
  */jobs*) n=$(($(cat "${dir}/polls" 2>/dev/null || echo 0) + 1)); echo "$n" > "${dir}/polls"; sed -n "\${n}p" "${dir}/states" ;;
esac
`);
      chmodSync(join(dir, 'gh'), 0o755);
      const result = Bun.spawnSync(['bash', join(import.meta.dir, '..', '..', 'scripts/await-worker-deploy.sh')], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', AWAIT_INTERVAL: '0', AWAIT_SECONDS: '5' },
      });
      return { code: result.exitCode, out: result.stdout.toString() };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test('green once the head run publishes, after waiting while it is pending', () => {
    expect(runAwait(['pending', 'pending', 'success']).code).toBe(0);
  });

  test('red when the head run\'s publish is skipped or fails', () => {
    for (const state of ['skipped', 'failure', 'cancelled']) {
      const { code, out } = runAwait([state]);
      expect(code).toBe(1);
      expect(out).toContain('::error title=Pages worker not deployed::');
    }
  });

  test('red when the head never publishes within the wait', () => {
    const { code, out } = runAwait(Array(100000).fill('pending'));
    expect(code).toBe(1);
    expect(out).toContain('deploy unconfirmed');
  });
});
