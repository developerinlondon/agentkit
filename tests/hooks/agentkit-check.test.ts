import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let repo: string;
let base: string;
let item: string | undefined;

function run(command: string, args: string[], input = '', code = 0) {
  return spawnSync(command, args, {
    cwd: repo,
    input,
    encoding: 'utf8',
    env: {
      HOME: root,
      XDG_CONFIG_HOME: join(root, '.config'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_DIR: join(repo, '.git'),
      PATH: root + ':' + process.env.PATH,
      RESULT: String(code),
      ...(item === undefined ? {} : { AGENTKIT_ITEM: item }),
      RECORD: join(root, 'calls'),
    },
  });
}

function git(...args: string[]) {
  const result = run('git', args);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function check(code = 0, args: string[] = [], input = '') {
  return run('bash', [join(root, 'agentkit-check'), '--base', base, ...args], input, code);
}

function commit(name: string) {
  writeFileSync(join(repo, name), 'changed');
  git('add', '.');
  git('commit', '-qm', 'change');
}

const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(Boolean);

beforeEach(() => {
  item = undefined;
  root = mkdtempSync(join(tmpdir(), 'agentkit-check-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('config', 'core.hooksPath', '/dev/null');
  git('config', '--add', 'agentkit.check', 'src/* app:test');
  git('config', '--add', 'agentkit.check', 'lib/* app:test');
  git('config', '--add', 'agentkit.check', 'ui/* web:test');
  mkdirSync(join(repo, 'src'));
  commit('src/original');
  base = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'calls'), '');
  copyFileSync(join(import.meta.dir, '../../tools/agentkit-check'), join(root, 'agentkit-check'));
  for (const name of ['bounded-run', 'mise']) {
    writeFileSync(join(root, name), '#!/bin/sh\n[ -z "$GIT_DIR" ] || exit 99\necho "$*" >> "$RECORD"\nexit "$RESULT"\n', {
      mode: 0o755,
    });
  }
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test('selects both sides of renames, runs each target once and ignores unrelated edits', () => {
  commit('README');
  expect(check().status).toBe(0);
  expect(calls()).toEqual([]);
  mkdirSync(join(repo, 'ui'));
  mkdirSync(join(repo, 'lib'));
  renameSync(join(repo, 'src/original'), join(repo, 'ui/file with spaces'));
  commit('lib/file');
  expect(check().status).toBe(0);
  expect(calls()).toHaveLength(2);
  expect(calls()[0]).toEndWith('exec -- moon run app:test');
  expect(calls()[1]).toEndWith('exec -- moon run web:test');
  if (process.platform === 'linux') expect(calls()[0]).toContain('--timing -- mise exec');
});

test('refuses a blind retry, rechecks on explicit retry or a new commit, and never caches success', () => {
  commit('src/file');
  expect(check(7).status).toBe(7);
  const retry = check();
  expect(retry.status).not.toBe(0);
  expect(retry.stderr).toContain('--retry');
  expect(calls()).toHaveLength(1);
  expect(check(0, ['--retry']).status).toBe(0);
  expect(check(1).status).toBe(1);
  commit('src/fix');
  expect(check().status).toBe(0);
  expect(calls()).toHaveLength(4);
});

test('a refused retry does not erase the previous failure on the same revision', () => {
  commit('src/file');
  expect(check(7).status).toBe(7);
  expect(check(75, ['--retry']).status).toBe(75);
  expect(check().stderr).toContain('--retry');
  expect(calls()).toHaveLength(2);
});

test('diagnoses repeated target failures across revisions, ignoring refusals and resetting after a pass', () => {
  commit('src/file');
  expect(check(3).stderr).not.toContain('failed again');
  expect(check(75, ['--retry']).status).toBe(75);
  commit('src/fix');
  const second = check(7);
  expect(second.status).toBe(7);
  expect(second.stderr).toContain('app:test failed again');
  expect(check(0, ['--retry']).status).toBe(0);
  expect(check(4).stderr).not.toContain('failed again');
  git('config', '--replace-all', 'agentkit.check', 'src/* web:test');
  const different = check(5);
  expect(different.status).toBe(5);
  expect(different.stderr).not.toContain('failed again');
});

test('infers a single branch key, respects overrides and never guesses between two tickets', () => {
  commit('src/file');
  git('branch', '-m', 'perf/AK-4-delivery');
  expect(check(7).status).toBe(7);
  git('branch', '-m', 'perf/AK-4-AK-5');
  expect(check(75, ['--retry']).status).toBe(75);
  item = 'AK-5';
  expect(check(0, ['--retry']).status).toBe(0);
  const summary = () => check(0, ['--summary']);
  expect(summary().stdout).toContain('AK-5 pass=1 fail=0 ambiguous=0');
  item = 'AK-4';
  expect(summary().stdout).toContain('AK-4 pass=0 fail=1 ambiguous=0');
  item = 'AK-6';
  expect(summary().stdout).toContain('AK-6 pass=0 fail=0 ambiguous=0 elapsed_seconds=0');
  item = '';
  expect(summary().status).toBe(2);
  item = 'AK-4 secret';
  expect(summary().status).toBe(2);
  item = undefined;
  expect(summary().stdout).toContain('all pass=1 fail=1 ambiguous=1');
  expect(check(0, ['--summary', '--pre-push']).status).toBe(2);
  expect(calls()).toHaveLength(3);
});

test('bounds private history, totals observed seconds and omits command and revision details', () => {
  commit('src/file');
  const history = join(repo, '.git', 'agentkit-check.history');
  writeFileSync(history, ('100 AK-4 ' + 'a'.repeat(40) + ' pass 3\n').repeat(128));
  item = 'AK-4';
  expect(check(0, ['--summary']).stdout).toContain('elapsed_seconds=384');
  item = 'AK-5';
  expect(check().status).toBe(0);
  const records = readFileSync(history, 'utf8').trim().split('\n');
  expect(records).toHaveLength(128);
  expect(records.at(-1)).toMatch(/^\d+ AK-5 [a-f0-9]{40,64} pass \d+$/);
  expect(records.at(-1)).not.toContain(git('rev-parse', 'HEAD'));
  expect(statSync(history).mode & 0o777).toBe(0o600);
  item = 'AK-4';
  expect(check(0, ['--summary']).stdout).toContain('elapsed_seconds=381');
});

test('unavailable history never masks the target status or alters retry handling', () => {
  commit('src/file');
  mkdirSync(join(repo, '.git', 'agentkit-check.history.lock'));
  const failed = check(9);
  expect(failed.status).toBe(9);
  expect(failed.stderr).toContain('local history unavailable');
  expect(check().stderr).toContain('--retry');
  expect(check(0, ['--retry']).status).toBe(0);
});

test('a passing target cannot approve a different working tree', () => {
  commit('src/file');
  for (const name of ['bounded-run', 'mise']) {
    writeFileSync(join(root, name), '#!/bin/sh\necho dirty > src/file\n');
  }
  expect(check().status).not.toBe(0);
});

test('gate refusal is not a failing test and never triggers a raw fallback', () => {
  commit('src/file');
  expect(check(64, ['--wait-seconds', '01']).status).not.toBe(0);
  expect(calls()).toEqual([]);
  expect(check(64).status).toBe(64);
  expect(check(75).status).toBe(75);
  expect(calls()).toHaveLength(2);
  expect(check().status).toBe(0);
  expect(calls()).toHaveLength(3);
});

test('rejects invalid mappings, unknown bases and dirty or mismatched push revisions', () => {
  commit('src/file');
  const head = git('rev-parse', 'HEAD');
  const ref = (sha: string) => 'refs/heads/topic ' + sha + ' refs/heads/topic ' + base + '\n';
  expect(check(0, ['--pre-push', '--wait-seconds', '12'], ref(head)).status).toBe(0);
  expect(calls()).toHaveLength(1);
  if (process.platform === 'linux') expect(calls()[0]).toContain('--wait-seconds 12');
  expect(check(0, ['--pre-push'], ref(base)).status).not.toBe(0);
  writeFileSync(join(repo, 'src/file'), 'uncommitted');
  expect(check(0, ['--pre-push'], ref(head)).status).not.toBe(0);
  git('restore', 'src/file');
  expect(check(0, ['--pre-push'], ref('0'.repeat(40))).status).toBe(0);
  expect(check(0, ['--base', 'missing']).status).not.toBe(0);
  git('config', '--add', 'agentkit.check', 'src/* app:test;echo nope');
  expect(check().status).not.toBe(0);
  expect(calls()).toHaveLength(1);
});
