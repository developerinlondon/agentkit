import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export const repoRoot = join(import.meta.dir, '..', '..', '..');
export const BATCH = 'police-batch.sh';

export function bashPolice(): string[] {
  const hooks = JSON.parse(readFileSync(join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'hooks.json'), 'utf-8'));
  const names: string[] = [];
  for (const kit of hooks.hooks.PreToolUse) {
    if (kit.matcher !== 'Bash') continue;
    for (const hook of kit.hooks) names.push(String(hook.command).split('/').pop()!);
  }
  return names;
}

function git(cwd: string, ...args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf-8', env: { ...gitEnv(), HOME: cwd } });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
}

function gitEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Golden',
    GIT_AUTHOR_EMAIL: 'golden@example.com',
    GIT_COMMITTER_NAME: 'Golden',
    GIT_COMMITTER_EMAIL: 'golden@example.com',
  };
}

export interface Fixture {
  root: string;
  plainRepo: string;
  featureRepo: string;
  staleRepo: string;
  tasteRepo: string;
  stubs: string;
  noJq: string;
  tasteScripts: string;
}

const RELEASE_TASTE = [
  '---',
  'name: release-tier',
  'scope: project',
  'strength: require',
  'enforce: block',
  'provenance: 2026-08-05 · session correction',
  'rule:',
  '  kind: "command"',
  '  match: "git tag .*\\\\bv[0-9]+\\\\.[0-9]+\\\\.0\\\\b"',
  '  remedy: "Cut a patch tag instead."',
  '  override: "AGENTKIT_RELEASE_TIER"',
  '---',
  '',
  'Cut patch releases by default.',
  '',
  'Why: a release request never names the tier.',
  '',
  'How to apply: propose the patch version in the release PR.',
  '',
].join('\n');

function makeRepo(root: string, name: string, files: Record<string, string>): string {
  const origin = join(root, `${name}-origin.git`);
  const repo = join(root, name);
  mkdirSync(repo, { recursive: true });
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(repo, 'init', '-q', '-b', 'main');
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  return repo;
}

// gh and glab would reach the network, and with the owner's credentials;
// stubbed, every forge question gets the same empty answer on every run.
function makeStubs(root: string): string {
  const dir = join(root, 'stubs');
  mkdirSync(dir);
  for (const name of ['gh', 'glab']) {
    writeFileSync(join(dir, name), '#!/bin/sh\nexit 1\n');
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

// Every command PATH offers except jq, so the no-jq runs differ from the
// others in that one respect.
function makeNoJq(root: string, stubs: string): string {
  const dir = join(root, 'nojq');
  mkdirSync(dir);
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    if (!entry || !existsSync(entry) || entry === stubs) continue;
    let names: string[] = [];
    try {
      names = readdirSync(entry);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name === 'jq' || existsSync(join(dir, name))) continue;
      try {
        symlinkSync(join(entry, name), join(dir, name));
      } catch {
        // a name already linked from an earlier PATH entry wins, as in PATH
      }
    }
  }
  return dir;
}

export function makeFixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentkit-police-golden-')));
  const plainRepo = makeRepo(root, 'plain', { 'README.md': 'golden\n', 'bun.lock': '{}\n', 'package.json': '{}\n' });
  const featureRepo = makeRepo(root, 'feature', { 'README.md': 'feature\n' });
  git(featureRepo, 'checkout', '-q', '-b', 'feat/golden');
  // A branch whose upstream was merged and deleted, as squash merges leave them.
  const staleRepo = makeRepo(root, 'stale', { 'README.md': 'stale\n' });
  git(staleRepo, 'checkout', '-q', '-b', 'merged-work');
  git(staleRepo, 'push', '-q', '-u', 'origin', 'merged-work');
  git(staleRepo, 'checkout', '-q', 'main');
  git(staleRepo, 'push', '-q', 'origin', '--delete', 'merged-work');
  const tasteRepo = makeRepo(root, 'tastes', { 'README.md': 'tastes\n', '.agentkit/tastes/release-tier.md': RELEASE_TASTE });
  const stubs = makeStubs(root);
  return {
    root,
    plainRepo,
    featureRepo,
    staleRepo,
    tasteRepo,
    stubs,
    noJq: makeNoJq(root, stubs),
    tasteScripts: join(repoRoot, 'skills', 'taste', 'scripts'),
  };
}

export function dropFixture(fixture: Fixture): void {
  rmSync(fixture.root, { recursive: true, force: true });
}

const CONFIGURED = `git-police:
  branch-protection:
    allowed-repos: []
resource-police:
  enabled: true
delegation-police:
  enabled: true
editor-police:
  enabled: true
  repos:
    - "myorg/*/wiki"
  editors:
    ana: "Ana Example <ana@example.com>"
  fallback-email: team@example.com
`;

export function freshHome(fixture: Fixture, configured: boolean): string {
  const home = mkdtempSync(join(fixture.root, 'home-'));
  if (configured) {
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), CONFIGURED);
  }
  return home;
}

export interface RunEnv {
  home: string;
  path: string;
  locale: Record<string, string>;
  tasteScripts: string;
}

export function envFor(run: RunEnv): Record<string, string> {
  return {
    PATH: run.path,
    HOME: run.home,
    TMPDIR: run.home,
    XDG_CONFIG_HOME: join(run.home, '.config'),
    XDG_STATE_HOME: join(run.home, '.local', 'state'),
    GIT_CONFIG_NOSYSTEM: '1',
    AGENTKIT_TASTE_SCRIPTS: run.tasteScripts,
    ...run.locale,
  };
}
