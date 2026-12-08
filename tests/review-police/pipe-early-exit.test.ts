import { describe, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GITHUB_MERGE_WITH_REPO } from './commands';
import { HOOK_DIR } from './constants';
import { installFixture } from './fixture';
import { runHook, test } from './probe';

installFixture();

describe('review-police: a token match must survive grep -q exiting early', () => {
  // `printf ... | grep -q` under pipefail: grep exits on the first matching
  // line, the writer's next write gets SIGPIPE, and pipefail reports the
  // pipeline failed although the token was present. `has pr && has merge`
  // then read false and the gate skipped a real merge as not-a-merge. A
  // command with a megabyte of trailing tokens keeps the writer writing long
  // after grep has left, so the race cannot be missed.
  test('a merge command with a very long tail is still recognised and gated', () => {
    const tail = ' x'.repeat(400_000);
    const out = runHook(`${GITHUB_MERGE_WITH_REPO}${tail}`);
    expect(out).toContain('"deny"');
  });
});

describe('hooks do not pipe printf or echo into grep -q', () => {
  const hooksDir = HOOK_DIR;
  const offenders = readdirSync(hooksDir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.sh'))
    .flatMap((file) =>
      readFileSync(join(hooksDir, file), 'utf-8')
        .split('\n')
        .map((line, index) => ({ line, where: `${file}:${index + 1}` }))
        .filter(({ line }) => /\b(printf|echo)\b[^|]*\|\s*grep\s+-[a-zA-Z]*q/.test(line))
        .map(({ where }) => where)
    );

  test('every hook matches with a here-string', () => {
    expect(offenders).toEqual([]);
  });
});
