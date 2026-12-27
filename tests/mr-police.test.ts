import { afterEach, beforeAll, beforeEach, afterAll, describe, expect, test } from 'bun:test';
import { execSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathWithout } from './fixtures/path-without';

// mr-police must resolve the repo from the COMMAND (an explicit --repo flag or
// a `cd <path>` prefix), not the hook's cwd, and honor an inline
// AGENTKIT_MR_POLICE_MAX. Tests run against a glab shim so nothing talks to a
// real GitLab: the shim answers `api /user` and `mr list`, reporting one open
// MR (iid 42, branch feat/mine) whenever its arguments mention "busy", and logs every invocation.

const HOOK = join(import.meta.dir, '..', 'hooks', 'claude', 'mr-police.sh');

let root: string;
let shimLog: string;
let repoBusy: string;
let repoFree: string;

function makeRepo(dir: string, originUrl: string): void {
  mkdirSync(dir);
  execSync('git init -q -b main', { cwd: dir, stdio: 'pipe' });
  execSync(`git remote add origin ${originUrl}`, { cwd: dir, stdio: 'pipe' });
}

function runHook(cwd: string, command: string): string {
  const input = JSON.stringify({ tool_input: { command } });
  const env = { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, SHIM_LOG: shimLog, SHIM_DIR: root };
  delete env.AGENTKIT_MR_POLICE_MAX;
  delete env.GITLAB_HOST;
  const res = spawnSync('bash', [HOOK], { cwd, input, encoding: 'utf-8', env });
  return res.stdout ?? '';
}

function shimCalls(): string {
  try {
    return readFileSync(shimLog, 'utf-8');
  } catch {
    return '';
  }
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'agentkit-mrpolice-'));
  shimLog = join(root, 'shim.log');
  mkdirSync(join(root, 'bin'));
  const shim = `#!/usr/bin/env bash
echo "\${GITLAB_HOST:-nohost}|$*" >> "$SHIM_LOG"
case "$1 $2" in
  "api /user") echo '{"username":"tester"}' ;;
  "mr list") [[ "$*" == *busy* ]] && echo '[{"iid":42,"source_branch":"feat/mine"}]' || echo '[]' ;;
  "api projects/"*)
    [[ "$2" =~ merge_requests/([0-9]+)/ ]] && [[ -f "$SHIM_DIR/mr\${BASH_REMATCH[1]}.json" ]] && cat "$SHIM_DIR/mr\${BASH_REMATCH[1]}.json" ;;
esac
exit 0
`;
  writeFileSync(join(root, 'bin', 'glab'), shim);
  chmodSync(join(root, 'bin', 'glab'), 0o755);
  repoBusy = join(root, 'repo-busy');
  repoFree = join(root, 'repo-free');
  makeRepo(repoBusy, 'git@gitlab.example.com:group/busy.git');
  makeRepo(repoFree, 'git@gitlab.example.com:group/free.git');
});

afterEach(() => {
  rmSync(shimLog, { force: true });
  rmSync(join(root, 'mr42.json'), { force: true });
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe('mr-police repo resolution', () => {
  test('denies via the cd-targeted repo, passing its origin to glab', () => {
    const out = runHook(root, `cd ${repoBusy} && glab mr create --assignee me --title x`);
    expect(out).toContain('"deny"');
    expect(out).toContain('!42');
    expect(shimCalls()).toContain('--repo git@gitlab.example.com:group/busy.git');
    expect(shimCalls()).toContain('gitlab.example.com|');
  });

  test('allows when the cd-targeted repo has no open MRs, whatever the cwd repo has', () => {
    const out = runHook(repoBusy, `cd ${repoFree} && glab mr create --assignee me --title x`);
    expect(out).not.toContain('"deny"');
    expect(shimCalls()).toContain('--repo git@gitlab.example.com:group/free.git');
  });

  test('an explicit --repo flag wins over the cwd repo', () => {
    const out = runHook(repoBusy, 'glab mr create --repo group/free --assignee me --title x');
    expect(out).not.toContain('"deny"');
    expect(shimCalls()).toContain('mr list --author tester --repo group/free');
  });

  test('falls back to the cwd repo when the command names none', () => {
    const out = runHook(repoBusy, 'glab mr create --assignee me --title x');
    expect(out).toContain('"deny"');
    expect(shimCalls()).toContain('--repo git@gitlab.example.com:group/busy.git');
  });
});

function runSessionHook(cwd: string, command: string, sessionId: string | undefined, stateHome: string): string {
  const input = JSON.stringify({ session_id: sessionId, tool_input: { command } });
  const env = {
    ...process.env,
    PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    SHIM_LOG: shimLog,
    SHIM_DIR: root,
    XDG_STATE_HOME: stateHome,
  };
  delete env.AGENTKIT_MR_POLICE_MAX;
  delete env.GITLAB_HOST;
  return spawnSync('bash', [HOOK], { cwd, input, encoding: 'utf-8', env }).stdout ?? '';
}

describe('mr-police per-session count', () => {
  const create = (repo: string, extra = '') =>
    `cd ${repo} && ${extra}glab mr create --assignee me --source-branch feat/mine --title x`;
  let state: string;
  const registry = () => join(state, 'agentkit', 'mr-police', 'opened.jsonl');
  const registryText = () => {
    try {
      return readFileSync(registry(), 'utf-8');
    } catch {
      return '';
    }
  };

  beforeEach(() => {
    state = mkdtempSync(join(tmpdir(), 'agentkit-mrstate-'));
  });
  afterEach(() => {
    rmSync(state, { force: true, recursive: true });
  });

  test('an MR opened by another session does not block this one', () => {
    expect(runSessionHook(root, create(repoFree), 'sess-a', state)).not.toContain('"deny"');
    const out = runSessionHook(root, create(repoBusy), 'sess-b', state);
    expect(out).not.toContain('"deny"');
  });

  test('this session’s own open MR blocks, and the message says so', () => {
    expect(runSessionHook(root, create(repoBusy), 'sess-a', state)).not.toContain('"deny"');
    const out = runSessionHook(root, create(repoBusy), 'sess-a', state);
    expect(out).toContain('"deny"');
    expect(out).toContain('opened by this session on this repo');
    expect(out).toContain('!42');
  });

  test('the inline override still lifts the limit', () => {
    runSessionHook(root, create(repoBusy), 'sess-a', state);
    const out = runSessionHook(root, create(repoBusy, 'AGENTKIT_MR_POLICE_MAX=2 '), 'sess-a', state);
    expect(out).not.toContain('"deny"');
  });

  test('with no session id the per-account count applies, and the message says so', () => {
    const out = runSessionHook(root, create(repoBusy), undefined, state);
    expect(out).toContain('"deny"');
    expect(out).toContain('no session id');
    expect(registryText()).toBe('');
  });

  test('the registry line is written on allow and not on deny', () => {
    runSessionHook(root, create(repoBusy), 'sess-a', state);
    const lines = registryText().trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      session_id: 'sess-a',
      repo: 'group/busy',
      source_branch: 'feat/mine',
    });
    expect(runSessionHook(root, create(repoBusy), 'sess-a', state)).toContain('"deny"');
    expect(registryText().trim().split('\n')).toHaveLength(1);
  });
});

describe('mr-police threshold override', () => {
  test('the block names the small, non-overlapping exception and the exact limit to set', () => {
    const out = runHook(root, `cd ${repoBusy} && glab mr create --assignee me --title x`);
    expect(out).toContain('"deny"');
    expect(out).toContain('cannot conflict with those open MRs');
    expect(out).toContain('AGENTKIT_MR_POLICE_MAX=2');
  });

  test('inline AGENTKIT_MR_POLICE_MAX raises the limit for that command', () => {
    const out = runHook(
      root,
      `cd ${repoBusy} && AGENTKIT_MR_POLICE_MAX=2 glab mr create --assignee me --title x`,
    );
    expect(out).not.toContain('"deny"');
  });

  test('environment AGENTKIT_MR_POLICE_MAX still works', () => {
    const input = JSON.stringify({
      tool_input: { command: `cd ${repoBusy} && glab mr create --assignee me --title x` },
    });
    const res = spawnSync('bash', [HOOK], {
      cwd: root,
      input,
      encoding: 'utf-8',
      env: {
        ...process.env,
        PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        SHIM_LOG: shimLog,
        AGENTKIT_MR_POLICE_MAX: '2',
      },
    });
    expect(res.stdout ?? '').not.toContain('"deny"');
  });
});

describe('mr-police assignee rule', () => {
  test('denies an unassigned MR before ever calling glab', () => {
    const out = runHook(root, `cd ${repoFree} && glab mr create --title x`);
    expect(out).toContain('"deny"');
    expect(out).toContain('assignee');
    expect(shimCalls()).toBe('');
  });
});

// The command-text gates below run BEFORE the glab lookups, so they need no
// shim — a PATH without a forge CLI proves they fire on their own.
function runTextGate(command: string, configYaml?: string): string {
  const home = mkdtempSync(join(tmpdir(), 'agentkit-mrcfg-'));
  try {
    if (configYaml) {
      mkdirSync(join(home, 'agentkit'), { recursive: true });
      writeFileSync(join(home, 'agentkit', 'config.yaml'), configYaml);
    }
    const res = spawnSync('bash', [HOOK], {
      cwd: root,
      input: JSON.stringify({ tool_input: { command } }),
      encoding: 'utf-8',
      env: { PATH: '/usr/bin:/bin', HOME: root, CLAUDE_PROJECT_DIR: root, XDG_CONFIG_HOME: home },
    });
    return res.stdout ?? '';
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
}

function textGateDenied(command: string, configYaml?: string): boolean {
  return runTextGate(command, configYaml).includes('"deny"');
}

describe('mr-police: the REST path is the same creation as the CLI', () => {
  test('a REST merge request with no assignee is refused', () => {
    const out = runTextGate(
      'glab api --method POST "projects/g%2Fr/merge_requests" -f source_branch=fix -f title=x',
    );
    expect(out).toContain('"deny"');
    expect(out).toContain('REST API with no assignee');
  });

  test('a REST merge request naming an assignee passes', () => {
    expect(
      textGateDenied('glab api --method POST "projects/g%2Fr/merge_requests" -f title=x -f assignee_id=42'),
    ).toBe(false);
  });

  test('a GitHub pull request created over the API carries the same rule', () => {
    expect(textGateDenied('gh api --method POST /repos/o/r/pulls -f title=x -f base=main')).toBe(true);
  });

  test('reading merge requests is not a creation', () => {
    expect(textGateDenied('glab api "projects/g%2Fr/merge_requests?state=opened"')).toBe(false);
  });

  test('a merge_requests URL quoted in a body is not a creation', () => {
    expect(
      textGateDenied('glab api --method POST "projects/g%2Fr/issues" -f description="see /merge_requests"'),
    ).toBe(false);
  });
});

describe('mr-police: issue-first is the project’s call', () => {
  const noRef = 'glab mr create --assignee sam --title "fix the poller" --description "widens the filter"';

  test('nothing is required by default', () => {
    expect(textGateDenied(noRef)).toBe(false);
  });

  test('with the requirement on, an MR naming no issue is refused', () => {
    expect(textGateDenied(noRef, 'mr-police:\n  require-issue-reference: true\n')).toBe(true);
  });

  test('a reference satisfies it', () => {
    expect(
      textGateDenied(
        'glab mr create --assignee sam --title x --description "Addresses #42"',
        'mr-police:\n  require-issue-reference: true\n',
      ),
    ).toBe(false);
  });
});

describe('mr-police: closing keywords decide completion for someone else', () => {
  const closing = 'glab mr create --assignee sam --title x --description "Closes #42"';

  test('allowed by default, because many projects want the auto-close', () => {
    expect(textGateDenied(closing)).toBe(false);
  });

  test('refused where the project has turned it off', () => {
    const out = runTextGate(closing, 'mr-police:\n  forbid-closing-keywords: true\n');
    expect(out).toContain('"deny"');
    expect(out).toContain('closing keyword');
  });

  test('the word alone, with no issue number beside it, is prose and passes', () => {
    expect(
      textGateDenied(
        'glab mr create --assignee sam --title x --description "this fixes the poller"',
        'mr-police:\n  forbid-closing-keywords: true\n',
      ),
    ).toBe(false);
  });
});

describe('mr-police: the small, non-overlapping exception is decided by the hook', () => {
  let n = 0;

  function makeChangeRepo(files: Record<string, string>): string {
    const dir = join(root, `repo-busy-change-${n++}`);
    makeRepo(dir, 'git@gitlab.example.com:group/busy.git');
    const git = (args: string) =>
      execSync(`git -c user.name=t -c user.email=t@t -c commit.gpgsign=false ${args}`, { cwd: dir, stdio: 'pipe' });
    writeFileSync(join(dir, 'base.txt'), 'base\n');
    git('add -A');
    git('commit -q -m base');
    git('update-ref refs/remotes/origin/main HEAD');
    git('checkout -q -b feat');
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    git('add -A');
    git('commit -q -m change');
    return dir;
  }

  function openMrFiles(...paths: string[]): void {
    writeFileSync(join(root, 'mr42.json'), JSON.stringify(paths.map((p) => ({ old_path: p, new_path: p }))));
  }

  function openMrDiff(path: string, header: string, extra: Record<string, unknown> = {}): void {
    const diff = `${header}\n-old\n+new\n`;
    writeFileSync(join(root, 'mr42.json'), JSON.stringify([{ old_path: path, new_path: path, diff, ...extra }]));
  }

  // A file on base with 3000 lines; the branch edits one line at `line`.
  function makeBigFileRepo(line: number): string {
    const dir = join(root, `repo-busy-change-${n++}`);
    makeRepo(dir, 'git@gitlab.example.com:group/busy.git');
    const git = (args: string) =>
      execSync(`git -c user.name=t -c user.email=t@t -c commit.gpgsign=false ${args}`, { cwd: dir, stdio: 'pipe' });
    const lines = Array.from({ length: 3000 }, (_, i) => `l${i + 1}`);
    writeFileSync(join(dir, 'hosts.yml'), lines.join('\n') + '\n');
    git('add -A');
    git('commit -q -m base');
    git('update-ref refs/remotes/origin/main HEAD');
    git('checkout -q -b feat');
    lines[line - 1] = 'changed';
    writeFileSync(join(dir, 'hosts.yml'), lines.join('\n') + '\n');
    git('add -A');
    git('commit -q -m change');
    return dir;
  }

  const create = (dir: string) => runHook(root, `cd ${dir} && glab mr create --assignee me --title x`);

  test('a small change sharing no file with the open MR is allowed, naming the neighbour', () => {
    const dir = makeChangeRepo({ 'src/new.txt': 'a\nb\nc\n' });
    openMrFiles('docs/other.md');
    const out = create(dir);
    expect(out).not.toContain('"deny"');
    expect(out).toContain('!42');
  });

  test('under the per-session count the exception sees this session’s MRs and the allowed MR is registered', () => {
    const dir = makeChangeRepo({ 'src/new.txt': 'a\n' });
    openMrFiles('docs/other.md');
    const state = mkdtempSync(join(tmpdir(), 'agentkit-mrstate-'));
    try {
      const cmd = `cd ${dir} && glab mr create --assignee me --source-branch feat/mine --title x`;
      execSync('git branch -m feat feat/mine', { cwd: dir, stdio: 'pipe' });
      mkdirSync(join(state, 'agentkit', 'mr-police'), { recursive: true });
      writeFileSync(
        join(state, 'agentkit', 'mr-police', 'opened.jsonl'),
        JSON.stringify({ session_id: 'sess-a', repo: 'group/busy', source_branch: 'feat/mine' }) + '\n',
      );
      const out = runSessionHook(root, cmd, 'sess-a', state);
      expect(out).not.toContain('"deny"');
      expect(out).toContain('!42');
      expect(readFileSync(join(state, 'agentkit', 'mr-police', 'opened.jsonl'), 'utf-8').trim().split('\n')).toHaveLength(2);
    } finally {
      rmSync(state, { force: true, recursive: true });
    }
  });

  test('a change touching a file the open MR also touches is denied, naming file and MR', () => {
    const dir = makeChangeRepo({ 'src/new.txt': 'a\n' });
    openMrFiles('src/new.txt');
    const out = create(dir);
    expect(out).toContain('"deny"');
    expect(out).toContain('src/new.txt');
    expect(out).toContain('!42 also touches');
  });

  test('a change over the line threshold is denied, naming the count', () => {
    const dir = makeChangeRepo({ 'src/big.txt': 'x\n'.repeat(60) });
    openMrFiles('docs/other.md');
    const out = create(dir);
    expect(out).toContain('"deny"');
    expect(out).toContain('60 changed lines');
  });

  test('an open MR whose file list cannot be read fails closed', () => {
    const dir = makeChangeRepo({ 'src/new.txt': 'a\n' });
    const out = create(dir);
    expect(out).toContain('"deny"');
    expect(out).toContain('could not read the changed files of !42');
  });

  test('a branch with no readable diff against the target fails closed', () => {
    const out = runHook(root, `cd ${repoBusy} && glab mr create --assignee me --title x`);
    expect(out).toContain('"deny"');
    expect(out).toContain('could not read this branch');
  });

  test('the same file changed far apart is allowed (hunk at 1300 vs 2792)', () => {
    const dir = makeBigFileRepo(2792);
    openMrDiff('hosts.yml', '@@ -1298,3 +1298,3 @@');
    const out = create(dir);
    expect(out).not.toContain('"deny"');
    expect(out).toContain('!42');
  });

  test('the same file changed far apart is allowed when the branch hunk comes first', () => {
    const dir = makeBigFileRepo(100);
    openMrDiff('hosts.yml', '@@ -1298,3 +1298,3 @@');
    expect(create(dir)).not.toContain('"deny"');
  });

  test('a mode-only change has no hunk, so it counts as the whole file', () => {
    const dir = makeBigFileRepo(2792);
    execSync('git reset -q --hard origin/main && chmod +x hosts.yml', { cwd: dir, stdio: 'pipe' });
    execSync('git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qam mode', { cwd: dir, stdio: 'pipe' });
    openMrDiff('hosts.yml', '@@ -1298,3 +1298,3 @@');
    expect(create(dir)).toContain('"deny"');
  });

  test('the same file changed within the margin is denied, naming both ranges', () => {
    const dir = makeBigFileRepo(2792);
    openMrDiff('hosts.yml', '@@ -2800,4 +2800,4 @@');
    const out = create(dir);
    expect(out).toContain('"deny"');
    expect(out).toContain('hosts.yml (line 2792)');
    expect(out).toContain('!42 also touches (lines 2800-2803)');
  });

  test('the margin is configurable', () => {
    const dir = makeBigFileRepo(2792);
    openMrDiff('hosts.yml', '@@ -2800,4 +2800,4 @@');
    const out = runHook(root, `cd ${dir} && AGENTKIT_MR_POLICE_HUNK_MARGIN=3 glab mr create --assignee me --title x`);
    expect(out).toContain('"deny"');
  });

  test('an open MR file marked new_file counts as the whole file', () => {
    const dir = makeBigFileRepo(2792);
    openMrDiff('hosts.yml', '@@ -0,0 +1,2 @@', { new_file: true });
    const out = create(dir);
    expect(out).toContain('"deny"');
    expect(out).toContain('the whole file');
  });

  test.each([{ collapsed: true }, { too_large: true }, { diff: '' }])(
    'an open MR diff that cannot be placed (%o) fails closed',
    (flag) => {
      const dir = makeBigFileRepo(2792);
      openMrDiff('hosts.yml', '@@ -1298,3 +1298,3 @@', flag);
      expect(create(dir)).toContain('"deny"');
    },
  );
});

describe('mr-police asks the forge the command uses', () => {
  let bin: string;
  let repo: string;
  let log: string;

  const ghShim = `#!/usr/bin/env bash
echo "gh $*" >> "$SHIM_LOG"
[[ -z "\${GH_FAILS:-}" ]] || exit 1
case "$1 $2" in
  "pr list") echo "\${GH_PRS:-[]}" ;;
  "api repos/"*) echo "\${GH_FILES:-[]}" ;;
esac
`;
  const glabShim = `#!/usr/bin/env bash
echo "glab $*" >> "$SHIM_LOG"
exit 1
`;

  beforeAll(() => {
    bin = join(root, 'gh-bin');
    log = join(root, 'gh.log');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), ghShim, { mode: 0o755 });
    writeFileSync(join(bin, 'glab'), glabShim, { mode: 0o755 });
    repo = join(root, 'gh-repo');
    makeRepo(repo, 'git@github.com:acme/widgets.git');
    const git = (args: string) =>
      execSync(`git -c user.name=t -c user.email=t@t -c commit.gpgsign=false ${args}`, { cwd: repo, stdio: 'pipe' });
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    git('add -A');
    git('commit -q -m base');
    git('update-ref refs/remotes/origin/main HEAD');
    git('checkout -q -b feat');
    writeFileSync(join(repo, 'new.txt'), 'a\n');
    git('add -A');
    git('commit -q -m change');
  });

  beforeEach(() => rmSync(log, { force: true }));

  function gh(command: string, env: Record<string, string> = {}) {
    const res = spawnSync('bash', [HOOK], {
      cwd: repo,
      input: JSON.stringify({ tool_input: { command } }),
      encoding: 'utf-8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SHIM_LOG: log, AGENTKIT_MR_POLICE_MAX: '', ...env },
    });
    return { code: res.status, out: res.stdout ?? '', calls: (() => { try { return readFileSync(log, 'utf-8'); } catch { return ''; } })() };
  }

  const create = 'gh pr create --title x --body y --assignee me';
  const one = '[{"number":7,"headRefName":"feat/mine"}]';
  const files = (name: string) => `[{"filename":"${name}","status":"modified","patch":"@@ -1 +1 @@\\n-a\\n+b"}]`;

  test('a gh creation never asks glab, and passes with nothing open', () => {
    const r = gh(create);
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(r.calls).toContain('gh pr list --author @me');
    expect(r.calls).not.toContain('glab');
  });

  test('an open pull request on the same lines refuses the next one', () => {
    const r = gh(create, { GH_PRS: one, GH_FILES: files('new.txt') });
    expect(r.out).toContain('"deny"');
    expect(r.out).toContain('#7');
  });

  test('a small change beside an unrelated pull request is allowed, naming it', () => {
    const r = gh(create, { GH_PRS: one, GH_FILES: files('other.txt') });
    expect(r.out).not.toContain('"deny"');
    expect(r.out).toContain('allowed beside open MR(s) #7');
    expect(r.calls).toContain('api repos/{owner}/{repo}/pulls/7/files');
  });

  test('an unreadable pull request diff refuses', () => {
    const r = gh(create, { GH_PRS: one });
    expect(r.out).toContain('"deny"');
    expect(r.out).toContain('could not read the changed files of #7');
  });

  test('an explicit --repo reaches both the list and the files call', () => {
    const r = gh(`${create} --repo other/place`, { GH_PRS: one, GH_FILES: files('other.txt') });
    expect(r.calls).toContain('--repo other/place');
    expect(r.calls).toContain('api repos/other/place/pulls/7/files');
  });

  test('a failing gh is reported UNCHECKED, not passed in silence', () => {
    const r = gh(create, { GH_FAILS: '1' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('UNCHECKED: mr-police could not list your open requests with gh');
    expect(r.out).not.toContain('"deny"');
  });

  test('a failing glab is reported UNCHECKED too', () => {
    const r = gh('glab mr create --assignee me --title x');
    expect(r.code).toBe(0);
    expect(r.out).toContain('UNCHECKED: mr-police could not list your open requests with glab');
  });

  test('a crash reports itself instead of exiting non-zero', () => {
    const broken = join(root, 'broken-sed');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'sed'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
    const r = gh('gh pr create --title "x" --assignee me', { PATH: `${broken}:${process.env.PATH}` });
    expect(r.code).toBe(0);
    expect(r.out).toContain('UNCHECKED: mr-police failed');
  });

  test('an unread command keeps its exit status, leaving the notice to git-police', () => {
    const broken = join(root, 'unread-jq');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'jq'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
    const r = gh(create, { PATH: `${broken}:${process.env.PATH}` });
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
  });

  test.each([
    'glab mr list; gh pr create --title x --body y',
    'glab api /user && gh pr create --title x --body y',
    "gh pr create --title x --body-file - <<'E'\nran glab mr list\nE",
  ])('the creating command picks the forge, not a mention: %s', (command) => {
    const r = gh(command, { GH_PRS: one, GH_FILES: files('new.txt') });
    expect(r.out).toContain('"deny"');
    expect(r.out).toContain('#7');
  });

  test('both forges are asked when the command creates on both', () => {
    const r = gh('gh pr create --title x && glab mr create --assignee me --title y', { GH_PRS: one, GH_FILES: files('other.txt') });
    expect(r.calls).toContain('gh pr list');
    expect(r.calls).toContain('glab api /user');
    expect(r.out).toContain('could not list your open requests with glab');
    expect(r.out).toContain('allowed beside open MR(s) #7');
  });

  test('a quoted cd path reaches the forge', () => {
    const spaced = join(root, 'with space');
    execSync(`cp -R '${repo}' '${spaced}'`);
    const r = gh(`cd "${spaced}" && gh pr create --title x`, { GH_PRS: one, GH_FILES: files('new.txt') });
    expect(r.calls).toContain('gh pr list');
    expect(r.out).toContain('"deny"');
  });

  test('a quoted --repo value is read', () => {
    const r = gh(`${create} --repo "other/place"`, { GH_PRS: one, GH_FILES: files('other.txt') });
    expect(r.calls).toContain('--repo other/place');
    expect(r.calls).toContain('api repos/other/place/pulls/7/files');
  });

  test('one registry key for --repo and for the origin URL', () => {
    const state = join(root, 'gh-state');
    rmSync(state, { force: true, recursive: true });
    const run = (command: string) =>
      spawnSync('bash', [HOOK], {
        cwd: repo,
        input: JSON.stringify({ session_id: 'sess-k', tool_input: { command } }),
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SHIM_LOG: log, XDG_STATE_HOME: state, GH_PRS: '[{"number":7,"headRefName":"feat"}]', GH_FILES: files('new.txt'), AGENTKIT_MR_POLICE_MAX: '' },
      }).stdout ?? '';
    const registry = () => readFileSync(join(state, 'agentkit', 'mr-police', 'opened.jsonl'), 'utf-8');
    run('gh pr create --title x --head feat');
    expect(JSON.parse(registry().trim()).repo).toBe('acme/widgets');
    expect(run('gh pr create --title x --repo acme/widgets --head feat')).toContain('"deny"');
    expect(run('gh pr create --title x --repo https://github.com/acme/widgets.git --head feat')).toContain('"deny"');
    expect(run('gh pr create --title x --repo github.com/acme/widgets --head feat')).toContain('"deny"');
  });

  test('asking for help is not a creation', () => {
    const r = gh('gh pr create --help', { GH_FAILS: '1' });
    expect(r.out).toBe('');
    expect(r.calls).toBe('');
  });

  test('glab output that is no list is UNCHECKED, its empty sentence is not', () => {
    const answers = join(root, 'glab-says');
    mkdirSync(answers, { recursive: true });
    writeFileSync(join(answers, 'glab'), `#!/usr/bin/env bash\n[[ "$1" == api ]] && { echo '{"username":"t"}'; exit 0; }\necho "$SAYS"\n`, { mode: 0o755 });
    const say = (SAYS: string) => gh('glab mr create --assignee me --title x', { PATH: `${answers}:${process.env.PATH}`, SAYS });
    expect(say('ERROR: 502 Bad Gateway').out).toContain('UNCHECKED');
    expect(say('No open merge requests available on group/x.').out).toBe('');
  });

  test('a forge that hangs is given up on', () => {
    const slow = join(root, 'slow-gh');
    mkdirSync(slow, { recursive: true });
    writeFileSync(join(slow, 'gh'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    const started = Date.now();
    const r = gh(create, { PATH: `${slow}:${process.env.PATH}` });
    expect(r.out).toContain('UNCHECKED');
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 40_000);

  test('a forge that hangs is given up on where timeout is missing', () => {
    const slow = join(root, 'slow-gh-bare');
    mkdirSync(slow, { recursive: true });
    writeFileSync(join(slow, 'gh'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    const tools = pathWithout(['timeout', 'gtimeout', 'gh', 'glab'], join(root, 'tools-bare'));
    const started = Date.now();
    const r = gh(create, { PATH: `${slow}:${tools}` });
    expect(r.out).toContain('UNCHECKED');
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 40_000);

  test('a directory held in a variable is UNCHECKED', () => {
    const r = gh('cd "$WORK" && gh pr create --title x', { GH_PRS: one });
    expect(r.out).toContain('cannot tell which directory');
    expect(r.calls).toBe('');
  });

  test('the same creation twice asks once', () => {
    const r = gh(`${create} && ${create}`);
    expect(r.calls.match(/gh pr list/g)).toHaveLength(1);
  });
});
