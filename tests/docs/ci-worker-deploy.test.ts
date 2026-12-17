import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { YAML } from 'bun';

interface Job {
  if?: string;
  needs?: string[];
  concurrency?: { group: string; 'cancel-in-progress': boolean | string };
  steps?: { name?: string; if?: string; run?: string }[];
}

const workflow = YAML.parse(
  readFileSync(join(import.meta.dir, '..', '..', '.github/workflows/ci.yml'), 'utf-8'),
) as { concurrency: { 'cancel-in-progress': string }; jobs: Record<string, Job> };
const publish = workflow.jobs['worker-publish'] as Job;

// A merged worker change must ship: "merged, green, not deployed" is the failure.
describe('every merge to main deploys the Pages worker', () => {
  test('a newer main run never cancels the one that is deploying', () => {
    expect(workflow.concurrency['cancel-in-progress']).toBe("${{ github.ref != 'refs/heads/main' }}");
    expect(publish.concurrency?.['cancel-in-progress']).toBe(false);
  });

  test('the job runs on every push to main', () => {
    expect(publish.if).toContain("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  });

  test('no step can skip the deploy on a main push', () => {
    const conditional = (publish.steps ?? []).filter((step) => step.if !== undefined).map((step) => step.name);
    expect(conditional).toEqual([]);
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
