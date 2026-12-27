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

test('the credential rule reaches a gitops directory at any depth and nothing else', () => {
  const globs = (frontmatter('credential-bootstrap.md').paths ?? []).map((path) => new Bun.Glob(path));
  const matches = (path: string) => globs.some((glob) => glob.match(path));
  expect(matches('gitops/apps/redis/values.yaml')).toBe(true);
  expect(matches('infra/gitops/apps/redis/templates/job.yml')).toBe(true);
  expect(matches('src/config.yaml')).toBe(false);
});
