import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ciProjects, uncovered } from '../scripts/check-ts-coverage.ts';

describe('every Pages TypeScript file is typechecked in CI', () => {
  test('reads the tsc projects the CI workflow runs', () => {
    const projects = ciProjects(readFileSync('.github/workflows/ci.yml', 'utf8'));
    expect(projects).toContain('tests/publish-page/tsconfig.json');
    expect(projects).toContain('pages/worker/tools/tsconfig.json');
    expect(projects).toContain('scripts/tsconfig.json');
    expect(projects).toContain('skills/publish-page/tsconfig.json');
  });

  test('a tracked .ts file outside every project is reported', () => {
    const covered = new Set(['pages/worker/tools/orphans.ts']);
    expect(uncovered(['pages/worker/tools/orphans.ts', 'tests/publish-page/new.test.ts', 'pages/worker/src/worker.js', 'pages/types.d.ts', ''], covered))
      .toEqual(['tests/publish-page/new.test.ts']);
  });
});
