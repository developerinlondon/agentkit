import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { YAML } from 'bun';

interface Job {
  if?: string;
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

describe('every deploy proves the public examples are still public', () => {
  test('the live check runs right after the worker deploy, under the same gate', () => {
    const steps = publish.steps ?? [];
    const deploy = steps.findIndex((step) => step.name === 'Deploy the worker');
    const check = steps[deploy + 1];
    expect(check?.name).toBe('Check the live Pages examples');
    expect(check?.if).toBe("steps.current.outputs.deploy == 'true'");
    expect(check?.run).toBe('bun pages/worker/tools/check-live.ts https://pages.agentkit.sbs');
  });
});
