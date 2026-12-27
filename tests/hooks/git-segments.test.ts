import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const LIB = join(import.meta.dir, '..', '..', 'hooks', 'claude', 'lib');

function bash(script: string, ...args: string[]): string {
  const source = `source "${LIB}/shell-tokens.sh"; source "${LIB}/git-segments.sh"\n`;
  return spawnSync('bash', ['-c', source + script, 'bash', ...args], { encoding: 'utf-8' }).stdout.trim();
}

/** The command names in the case patterns of function $1. */
function names(fn: string): string[] {
  const body = readFileSync(join(LIB, 'git-segments.sh'), 'utf-8').split(`\n${fn}() {\n`)[1]!.split('\n}\n')[0]!;
  const patterns = [...body.matchAll(/^\t+([a-zA-Z*/[\]| -]+)\)/gm)].map((m) => m[1]!);
  return patterns
    .flatMap((p) => p.split('|'))
    .map((p) => p.trim().replace(/^\*\//, '').replace('[gG][iI][tT]', 'git'))
    .filter((p) => /^[a-z-]+$/.test(p));
}

// A segment the walk skips early is never judged, so a command it learns to act
// on has to be one the early exit lets through.
describe('the early exit for a segment that cannot matter', () => {
  test('lets through every command the walk acts on', () => {
    const acted = [...new Set([...names('dg_is_wrapper'), ...names('dg_command')])];
    expect(acted).toEqual(expect.arrayContaining(['sudo', 'bounded-run', 'cd', 'popd', 'git', 'bash', 'eval', 'ssh', 'gh', 'glab']));
    const skipped = bash('for w; do dg_may_matter "/usr/bin/$w"$\'\\003\' || echo "$w"; done', ...acted);
    expect(skipped).toBe('');
  });

  test('skips a segment that names none of them', () => {
    expect(bash('dg_may_matter a$\'\\003\' || echo skipped')).toBe('skipped');
  });

  test('a skipped segment still ends what a || may skip', () => {
    const script = 'seen() { echo "$DG_AFTER_OR"; }; agentkit_git_segments seen "$1"';
    expect(bash(script, 'a || git status')).toBe('1');
    expect(bash(script, 'a || b && git status')).toBe('0');
  });
});
