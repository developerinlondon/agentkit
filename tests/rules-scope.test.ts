import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const RULES = join(import.meta.dir, '..', 'rules');

// Prose is written in chat, issues and commit messages too, so no file pattern covers it.
const LOADS_EVERYWHERE = new Set(['writing-discipline.md']);

const frontmatter = (file: string) =>
  Bun.YAML.parse(readFileSync(join(RULES, file), 'utf8').match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '{}') as {
    globs?: string | string[];
    paths?: string[];
  };

const isScoped = (globs?: string | string[]) => [globs ?? []].flat().some((glob) => glob !== '**/*');

for (const file of readdirSync(RULES).filter((name) => name.endsWith('.md'))) {
  test(`${file} is scoped the same way for Claude Code as for OpenCode`, () => {
    const { globs, paths } = frontmatter(file);
    const scoped = isScoped(globs) && !LOADS_EVERYWHERE.has(file);
    expect((paths ?? []).length > 0).toBe(scoped);
  });
}

const SAMPLES: Record<string, { loads: string[]; ignores: string[] }> = {
  'coding-standards.md': { loads: ['src/a.ts', 'b.py'], ignores: ['README.md', 'values.yaml'] },
  'comment-discipline.md': {
    loads: ['src/a.ts', 'ci.yml', 'Dockerfile', 'Dockerfile.dev', 'app.Dockerfile'],
    ignores: ['README.md'],
  },
  'credential-bootstrap.md': {
    loads: ['gitops/apps/redis/values.yaml', 'infra/gitops/apps/redis/templates/job.yml'],
    ignores: ['src/config.yaml'],
  },
  'ui-baseline.md': { loads: ['src/App.tsx', 'my-dashboard/assets/x/main.js'], ignores: ['src/main.js'] },
};

for (const [file, { loads, ignores }] of Object.entries(SAMPLES)) {
  test(`${file} loads for the files it is about and no others`, () => {
    const globs = (frontmatter(file).paths ?? []).map((path) => new Bun.Glob(path));
    const matches = (path: string) => globs.some((glob) => glob.match(path));
    expect(loads.filter((path) => !matches(path))).toEqual([]);
    expect(ignores.filter(matches)).toEqual([]);
  });
}

test('every scoped rule has sample files', () => {
  const scoped = readdirSync(RULES).filter((file) => file.endsWith('.md') && frontmatter(file).paths);
  expect(Object.keys(SAMPLES).sort()).toEqual(scoped.sort());
});
