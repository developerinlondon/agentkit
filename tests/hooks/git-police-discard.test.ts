import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import gitPolice from '../../plugins/git-police';
import { pathWithout } from '../fixtures/path-without';

const HOOK = join(import.meta.dir, '..', '..', 'hooks', 'claude', 'git-police.sh');

type Verdict = { denied: boolean; unchecked: boolean; text: string };
type Runner = (command: string, cwd?: string, env?: Record<string, string>) => Promise<Verdict>;

let root: string;
let template: string;
let repo: string;
let other: string;
let outside: string;
let home: string;
let savedXdg: string | undefined;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function put(dir: string, file: string, text = 'changed\n'): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

const shell: Runner = async (command, cwd = repo, env = {}) => {
  const base: Record<string, string | undefined> = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  delete base.AGENTKIT_ALLOW_DISCARD;
  const res = spawnSync('bash', [HOOK], {
    cwd,
    input: JSON.stringify({ tool_input: { command } }),
    encoding: 'utf-8',
    env: { ...base, ...env },
  });
  expect(res.status).toBe(0);
  const out = res.stdout.trim() ? JSON.parse(res.stdout) : {};
  const hook = out.hookSpecificOutput ?? {};
  const text = `${hook.permissionDecisionReason ?? ''}${hook.additionalContext ?? ''}`;
  return { denied: hook.permissionDecision === 'deny' && text.includes('discard'), unchecked: text.includes('UNCHECKED'), text };
};

const plugin: Runner = async (command, cwd = repo, env = {}) => {
  const warned: string[] = [];
  const warn = console.warn;
  const saved = process.env.AGENTKIT_ALLOW_DISCARD;
  delete process.env.AGENTKIT_ALLOW_DISCARD;
  Object.assign(process.env, env);
  console.warn = (message: string) => void warned.push(message);
  let error = '';
  try {
    const hooks = await gitPolice({ directory: cwd } as any);
    await hooks['tool.execute.before']!({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
  } catch (e) {
    error = (e as Error).message;
  } finally {
    console.warn = warn;
    delete process.env.AGENTKIT_ALLOW_DISCARD;
    if (saved !== undefined) process.env.AGENTKIT_ALLOW_DISCARD = saved;
  }
  const text = `${error}${warned.join('\n')}`;
  return { denied: error.includes('discard'), unchecked: text.includes('UNCHECKED'), text };
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'agentkit-discard-'));
  home = join(root, 'home');
  mkdirSync(join(home, '.config'), { recursive: true });
  savedXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  template = join(root, 'template');
  mkdirSync(template);
  git(template, 'init', '-q', '-b', 'feat/work');
  git(template, 'config', 'user.email', 'test@example.com');
  git(template, 'config', 'user.name', 'test');
  git(template, 'config', 'commit.gpgsign', 'false');
  for (const file of ['a.txt', 'src/b.txt', 'src/c.txt', 'docs/d.txt']) put(template, file, 'original\n');
  put(template, '.gitignore', 'ignored/\n*.log\n');
  git(template, 'add', '-A');
  git(template, 'commit', '-q', '-m', 'init');
  git(template, 'branch', 'side');
});

let count = 0;
beforeEach(() => {
  count += 1;
  repo = join(root, `repo-${count}`);
  other = join(root, `other ${count}`);
  outside = join(root, `outside-${count}`);
  cpSync(template, repo, { recursive: true });
  cpSync(template, other, { recursive: true });
  mkdirSync(outside);
});

afterAll(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  rmSync(root, { force: true, recursive: true });
});

const unstaged = (dir = repo, file = 'src/b.txt') => put(dir, file);
const staged = (dir = repo, file = 'src/b.txt') => {
  put(dir, file);
  git(dir, 'add', file);
};
const untracked = () => put(repo, 'new/file.txt');
const ignored = () => {
  put(repo, 'ignored/cache.bin');
  put(repo, 'trace.log');
};

describe.each([
  ['bash hook', shell],
  ['opencode plugin', plugin],
])('git-police discard guard: %s', (_name, run) => {
  const denies = async (command: string, cwd?: string) => {
    const v = await run(command, cwd);
    expect({ command, denied: v.denied }).toEqual({ command, denied: true });
    return v;
  };
  const allows = async (command: string, cwd?: string) => {
    const v = await run(command, cwd);
    expect({ command, denied: v.denied, unchecked: v.unchecked }).toEqual({ command, denied: false, unchecked: false });
  };
  const unsure = async (command: string, cwd?: string) => {
    const v = await run(command, cwd);
    expect({ command, denied: v.denied, unchecked: v.unchecked }).toEqual({ command, denied: false, unchecked: true });
  };

  const wholeTree = [
    'git reset --hard',
    'git reset -q --hard HEAD',
    'git reset --hard HEAD@{0}',
    'git checkout -f',
    'git checkout --force side',
    'git checkout -qf side',
    'git checkout -fb feat/new',
    'git switch -f side',
    'git switch --force side',
    'git switch --discard-changes side',
  ];

  test.each(wholeTree)('refuses on unstaged and staged changes: %s', async (command) => {
    unstaged();
    await denies(command);
    git(repo, 'add', '-A');
    await denies(command);
  });

  test.each(wholeTree)('allows on a clean tree with untracked files: %s', async (command) => {
    untracked();
    await allows(command);
  });

  test.each(['git reset', 'git reset --soft HEAD', 'git checkout side', 'git checkout -b feat/new', 'git switch side'])(
    'allows a command that keeps the changes: %s',
    async (command) => {
      unstaged();
      await allows(command);
    },
  );

  const paths = [
    'git checkout -- src',
    'git checkout -- src/',
    'git checkout -- .',
    'git checkout .',
    'git checkout HEAD -- src',
    'git checkout side src',
    "git checkout -- 'src/*.txt'",
    'git checkout -q -- src 2>/dev/null',
    'git restore src',
    'git restore .',
    'git restore :/',
    "git restore '*.txt'",
    'git restore --worktree src',
    'git restore --staged --worktree src',
    'git restore -SW src',
    'git restore --source=HEAD src',
    'git restore -s HEAD .',
    "git restore ':(top)src'",
    'git checkout HEAD@{0} -- src',
  ];

  test.each(paths)('refuses when unstaged changes are under the path: %s', async (command) => {
    unstaged();
    await denies(command);
  });

  test.each(paths)('allows when changes are only outside the path: %s', async (command) => {
    if (command.includes(' .') || command.includes(':/') || command.includes("'*.txt'")) untracked();
    else unstaged(repo, 'docs/d.txt');
    await allows(command);
  });

  test.each([
    'git checkout HEAD -- src',
    'git checkout side src',
    'git restore --source=HEAD src',
    'git restore --source HEAD src',
    'git restore -s HEAD src',
    'git restore -sHEAD src',
    'git restore --staged --worktree src',
  ])('counts staged changes where the command overwrites the index: %s', async (command) => {
    staged();
    await denies(command);
  });

  test.each([
    'git checkout -- src',
    'git checkout .',
    'git restore src',
    'git restore --staged src',
    'git restore -S .',
  ])('allows when only the index would differ: %s', async (command) => {
    staged();
    await allows(command);
  });

  test.each([
    'git checkout -- src/b.txt',
    'git checkout HEAD -- src/b.txt docs/d.txt',
    'git checkout src/b.txt',
    'git restore src/b.txt',
    'git restore --source=HEAD src/b.txt',
  ])('allows files named one by one: %s', async (command) => {
    unstaged();
    unstaged(repo, 'docs/d.txt');
    await allows(command);
  });

  test('a worktree edit on top of a staged one counts as unstaged', async () => {
    staged();
    put(repo, 'src/b.txt', 'original\n');
    await denies('git checkout -- src');
  });

  test('judges only the broad path of a mixed list', async () => {
    unstaged(repo, 'a.txt');
    await allows('git checkout -- a.txt docs');
    await denies('git checkout -- a.txt .');
  });

  test.each(['git clean -f', 'git clean -fd', 'git clean -fdx', 'git clean -xdf', 'git clean --force -d', 'git clean -ffd'])(
    'refuses to remove untracked files: %s',
    async (command) => {
      put(repo, 'loose.txt');
      untracked();
      await denies(command);
    },
  );

  test.each(['git clean -f', 'git clean -fd', 'git clean -fdx', 'git clean -xdf'])(
    'allows a clean that removes nothing but ignored files: %s',
    async (command) => {
      ignored();
      unstaged();
      await allows(command);
    },
  );

  test.each([
    'git clean -n',
    'git clean -nfd',
    'git clean --dry-run -fd',
    'git clean -fdX',
    'git clean -id',
    'git clean -fd -e new',
    'git clean -fd --exclude=new',
    'git clean -fd src',
    'git clean -f',
  ])('allows a clean whose scope spares the untracked directory: %s', async (command) => {
    untracked();
    await allows(command);
  });

  test('a nested repository goes only with a doubled force', async () => {
    git(repo, 'init', '-q', 'nested');
    put(repo, 'nested/file.txt');
    await allows('git clean -fd');
    await denies('git clean -ffd');
    await denies('git clean -d -f --force');
  });

  test('allows a clean without force, which git refuses itself', async () => {
    untracked();
    await allows('git clean -d');
  });

  test('a redirect is not read as a clean path', async () => {
    untracked();
    await denies('git clean -fd > clean.out 2>&1');
  });

  test('-C is judged against that repository', async () => {
    unstaged(other);
    await denies(`git -C "${other}" reset --hard`);
    await denies(`git -C "${other}" reset --hard`, outside);
    unstaged();
    cpSync(template, join(outside, 'clean'), { recursive: true });
    await allows(`git -C ${join(outside, 'clean')} reset --hard`);
    await allows('git -c core.quotePath=false -C clean reset --hard', outside);
  });

  test('cd is judged against that repository', async () => {
    unstaged(other);
    await denies(`cd "${other}" && git reset --hard`);
    await denies(`pushd "${other}" && git reset --hard`);
    await denies(`cd '${other}' && git checkout -- src`);
    await allows(`cd "${other}" && git status`);
    unstaged();
    cpSync(template, join(outside, 'clean'), { recursive: true });
    await allows(`cd ${join(outside, 'clean')} && git reset --hard`);
    await allows('cd clean && git checkout .', outside);
  });

  test('a cd inside a subshell does not outlive it', async () => {
    unstaged(other);
    await allows(`(cd "${other}" && git status) && git reset --hard`);
    unstaged();
    await denies(`(cd "${outside}" && ls) && git reset --hard`);
  });

  test('each of two repositories in one command is judged on its own', async () => {
    unstaged(other);
    const command = `git -C ${repo} reset --hard && git -C "${other}" reset --hard`;
    const v = await denies(command);
    expect(v.text).toContain(other);
    git(other, 'checkout', '-q', '--', '.');
    await allows(command);
  });

  test.each([
    'git commit -m "undo with git reset --hard"',
    "echo 'git checkout -- .'",
    'grep -rn "git clean -fdx" .',
    'cat <<EOF\ngit reset --hard\nEOF',
    "cat <<'EOF' > notes.md\ngit checkout .\nEOF",
    'echo git reset --hard',
    'ls # git reset --hard',
    `git commit -m "$(cat <<'EOF'\nDon't run git reset --hard (or git checkout .)\nEOF\n)"`,
    'case "$x" in a) git status ;; esac # then git clean -fd',
  ])('ignores text that only mentions a discard: %s', async (command) => {
    unstaged();
    untracked();
    await allows(command);
  });

  test.each([
    'echo "$(git reset --hard)"',
    'if true; then git reset --hard; fi',
    'GIT_PAGER=cat git reset --hard',
    '/usr/bin/git reset --hard',
    'git status\ngit reset --hard',
    'git log -1 | cat; git reset --hard',
    'sudo -u eda git reset --hard',
    'sudo -E git reset --hard',
    'env -u FOO git reset --hard',
    'env -i A=1 git reset --hard',
    'time -p git reset --hard',
    'nice -n 5 git reset --hard',
    'timeout 60 git reset --hard',
    'timeout -k 5 --preserve-status 60 git reset --hard',
    'coproc git reset --hard',
    'xargs git reset --hard',
    'nohup git reset --hard',
    'setsid git reset --hard',
    'stdbuf -oL git reset --hard',
    'ionice -c 3 git reset --hard',
    'flock /tmp/lock git reset --hard',
    'agentkit-run --profile default -- git reset --hard',
    'bounded-run -- git reset --hard',
    'command git reset --hard',
    'exec git reset --hard',
    'git reset --har',
    'pushd src && git reset --hard',
    "x=$'it\\'s'\ngit reset --hard",
  ])('finds a discard that really runs: %s', async (command) => {
    unstaged();
    await denies(command);
  });

  test.each([
    'git -C $(pwd) reset --hard',
    'git -C "$(pwd)" reset --hard',
    'git -C `pwd` checkout -- .',
    'cd "$PWD" && git reset --hard',
    'cd $(git rev-parse --show-toplevel) && git checkout .',
  ])('reads the directory a substitution of the current one names: %s', async (command) => {
    unstaged();
    await denies(command);
  });

  test.each([
    'git stash && git reset --hard',
    'git stash -q && git checkout -- .',
    'git stash push -m "wip $(date +%s)" && git reset --hard',
    'git stash save before reset && git reset --hard',
    'git stash >/dev/null 2>&1 && git restore .',
    'git stash && git checkout side && git reset --hard',
    'git stash &&\n  git reset --hard',
    'git stash -u && git clean -fd',
    'git stash push --include-untracked && git clean -fd',
    'git stash -a && git clean -fdx',
    'git stash push -um why && git clean -f',
  ])('allows a discard after a stash joined by &&: %s', async (command) => {
    unstaged();
    untracked();
    await allows(command);
  });

  test.each([
    'git stash; git reset --hard',
    'git stash || git reset --hard',
    'git stash && true; git reset --hard',
    'git stash pop && git reset --hard',
    'git stash list && git reset --hard',
    'git stash push -- a.txt && git reset --hard',
    'git stash push a.txt && git reset --hard',
    'git stash --staged && git reset --hard',
    'git reset --hard && git stash',
    'git stash && git clean -fd',
    'git stash -m -u && git clean -fd',
  ])('refuses when the stash does not cover the discard: %s', async (command) => {
    unstaged();
    untracked();
    await denies(command);
  });

  test('a stash in one repository does not cover another', async () => {
    unstaged(other);
    await denies(`git stash && git -C "${other}" reset --hard`);
    await allows(`git -C "${other}" stash && git -C "${other}" reset --hard`);
  });

  test('the override allows, inline or from the environment', async () => {
    unstaged();
    await allows('AGENTKIT_ALLOW_DISCARD=1 git reset --hard');
    expect((await run('git reset --hard', repo, { AGENTKIT_ALLOW_DISCARD: '1' })).denied).toBe(false);
    await denies('AGENTKIT_ALLOW_DISCARD=0 git reset --hard');
    await denies('NOT_AGENTKIT_ALLOW_DISCARD=1 git reset --hard');
  });

  test('the refusal names what would be lost and how to keep it', async () => {
    for (let i = 10; i < 23; i += 1) put(repo, `many/f${i}.txt`);
    git(repo, 'add', '-A');
    const v = await denies('git reset --hard');
    expect(v.text).toContain('many/f10.txt');
    expect(v.text).toContain('many/f19.txt');
    expect(v.text).not.toContain('many/f20.txt');
    expect(v.text).toContain('3 more');
    expect(v.text).toContain('git stash push -u -m "<why>"');
    expect(v.text).toContain('AGENTKIT_ALLOW_DISCARD=1');
    expect(v.text).toContain('Another agent');
  });

  test.each([
    'cd "$WORK" && git reset --hard',
    'git -C "$WORK" reset --hard',
    'cd /no/such/directory && git clean -fd',
    'git clone x fresh && cd fresh && git checkout .',
    'git --git-dir=/tmp/x/.git reset --hard',
    'git --git-dir /tmp/x/.git reset --hard',
    'git --work-tree /tmp/x checkout .',
    'GIT_DIR=/tmp/x/.git git reset --hard',
    'GIT_WORK_TREE=/tmp/x git checkout .',
    'git checkout -- "$DIR/"',
  ])('advises UNCHECKED and allows when the target cannot be known: %s', async (command) => {
    unstaged();
    untracked();
    await unsure(command);
  });

  test('a directory half-written by a substitution is not guessed at', async () => {
    unstaged(other);
    await unsure(`git -C "${other}/$(echo sub)" reset --hard`);
    await unsure(`cd "${other}/\`echo sub\`" && git reset --hard`);
  });

  test('an unresolved directory stays quiet for a branch switch', async () => {
    await allows('cd "$WORK" && git checkout side && git status');
  });

  test('judges a discard that follows a long file body', async () => {
    unstaged();
    await denies(`cat > notes.txt <<'EOF'\n${'a; b | c (d)\n'.repeat(1500)}EOF\ngit reset --hard`);
  });

  function addSubmodule(): void {
    const sub = join(outside, 'lib');
    cpSync(template, sub, { recursive: true });
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'core');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'add core');
    put(repo, 'core/src/b.txt');
  }

  const wholeAndBroad = ['git reset --hard', 'git checkout .', 'git restore .', 'git checkout -f'];

  test.each(wholeAndBroad)('leaves an untouched submodule out: %s', async (command) => {
    addSubmodule();
    await allows(command);
  });

  test('counts a submodule the command recurses into', async () => {
    addSubmodule();
    await denies('git reset --hard --recurse-submodules');
    await denies('git restore --recurse-submodules .');
    await denies('git -c submodule.recurse=true reset --hard');
    git(repo, 'config', 'submodule.recurse', 'true');
    await denies('git reset --hard');
    await allows('git reset --hard --no-recurse-submodules');
  });

  test.each(['git checkout -- .', 'git restore .', 'git restore src/', 'git reset --hard', 'git switch -f side'])(
    'allows bringing back files deleted from the worktree: %s',
    async (command) => {
      rmSync(join(repo, 'src'), { recursive: true });
      await allows(command);
    },
  );

  test.each(['git reset --hard', 'git checkout HEAD -- .', 'git restore -SW .'])(
    'allows bringing back files removed from the index: %s',
    async (command) => {
      git(repo, 'rm', '-rq', 'src');
      await allows(command);
    },
  );

  test('still counts a staged removal whose path holds a new file', async () => {
    git(repo, 'rm', '-q', '--cached', 'src/b.txt');
    put(repo, 'src/b.txt', 'only copy\n');
    await denies('git reset --hard');
  });

  test('counts content only the index holds under a deleted file', async () => {
    staged();
    put(repo, 'new.txt');
    git(repo, 'add', 'new.txt');
    rmSync(join(repo, 'src/b.txt'));
    rmSync(join(repo, 'new.txt'));
    const v = await denies('git reset --hard');
    expect(v.text).toContain('src/b.txt');
    expect(v.text).toContain('new.txt');
    await allows('git checkout -- src');
  });

  test.each([
    'git stash && git stash pop && git reset --hard',
    'git stash && git checkout -q side && git checkout -q - && git stash pop && git checkout -- .',
    'git stash && git stash apply && git reset --hard',
    'git stash && git stash drop && git reset --hard',
    'git stash && git stash clear && git reset --hard',
    'git stash -u && git stash pop && git clean -fd',
  ])('a stash taken back covers nothing: %s', async (command) => {
    unstaged();
    untracked();
    await denies(command);
  });

  test.each([
    'git reset -q && git checkout -- docs',
    'git reset; git restore docs',
    'git reset --mixed && git checkout .',
    'git restore --staged . && git restore .',
    'git restore --staged docs && git checkout -- docs',
  ])('counts a staged edit that an earlier step unstages: %s', async (command) => {
    staged(repo, 'docs/d.txt');
    await denies(command);
  });

  test.each(['git add -A && git reset --hard', 'git add . && git reset --hard', 'git add new && git checkout -f side'])(
    'counts untracked files an earlier add puts at risk: %s',
    async (command) => {
      untracked();
      const v = await denies(command);
      expect(v.text).toContain('new/file.txt');
    },
  );

  test.each(['git add a.txt && git reset --hard', 'git add -u && git reset --hard', 'git add -n . && git reset --hard', 'git add --dry-run . && git reset --hard', 'git add --update && git reset --hard'])(
    'allows when the add takes nothing untracked: %s',
    async (command) => {
      untracked();
      await allows(command);
    },
  );

  test.each([
    'git commit -qam wip && git reset --hard HEAD~1',
    'git add -A && git commit -qm wip && git checkout -q side && git reset --hard HEAD',
    'git add -A && git commit -qm x && git clean -fd',
    'git add --all && git commit -qm "$(cat <<\'EOF\'\nwip\nEOF\n)" && git reset --hard',
    'git add new && git commit -qm wip && git reset --hard',
  ])('a commit earlier in the chain saves the work: %s', async (command) => {
    unstaged();
    if (command.includes('add new')) git(repo, 'checkout', '-q', '--', '.');
    if (!command.includes('-qam')) untracked();
    await allows(command);
  });

  test.each([
    'git commit -qam wip; git reset --hard',
    'git commit -qm wip && git reset --hard',
    'git commit -qam wip && git clean -fd',
    'git commit -qam wip src/b.txt && git reset --hard',
    'git commit --dry-run -a && git reset --hard',
    'git commit -qam wip && git reset HEAD~1 && git checkout .',
  ])('refuses when the earlier commit does not save the work: %s', async (command) => {
    unstaged();
    untracked();
    await denies(command);
  });

  test.each(['git checkout "$BRANCH"', 'git checkout "$BRANCH" && git pull', 'git checkout -q $(git branch --show-current)'])(
    'stays quiet for a branch held in a variable: %s',
    async (command) => {
      unstaged();
      await allows(command);
    },
  );

  test('a discard after nested quoted substitutions is still seen', async () => {
    unstaged();
    await denies('echo "$(git -C "$(pwd)" status)"; git reset --hard');
    await denies('echo "$( (cd src) ; pwd )" && git reset --hard');
    await denies('echo "a `echo "$(pwd)"` b" && git reset --hard');
  });

  test('the override is read inside a subshell', async () => {
    unstaged();
    await allows('(AGENTKIT_ALLOW_DISCARD=1 git reset --hard)');
  });

  test('a path with brackets that exists is read as written', async () => {
    put(repo, 'app/[slug]/page.tsx', 'original\n');
    git(repo, 'add', '-A');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'page');
    put(repo, 'app/[slug]/page.tsx');
    await allows("git checkout -- 'app/[slug]/page.tsx'");
    await allows('git restore "app/[slug]/page.tsx"');
    await denies('cd "app/[slug]" && git checkout .');
    await denies('git -C "app/[slug]" checkout .');
  });

  test('reset --merge counts staged changes only', async () => {
    unstaged();
    await allows('git reset --merge');
    staged(repo, 'docs/d.txt');
    const v = await denies('git reset --merge');
    expect(v.text).toContain('docs/d.txt');
    expect(v.text).not.toContain('src/b.txt');
  });

  function sideTracksLoose(): void {
    git(repo, 'checkout', '-q', 'side');
    put(repo, 'loose.txt', 'from side\n');
    put(repo, 'extra/e.txt', 'from side\n');
    git(repo, 'add', '-A');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'loose');
    git(repo, 'checkout', '-q', 'feat/work');
  }

  test.each([
    'git reset --hard side',
    'git checkout -f side',
    'git switch -f side',
    'git checkout side -- .',
    'git checkout side .',
    'git restore --source=side .',
    'git restore -s side .',
  ])('refuses to overwrite an untracked file the target holds: %s', async (command) => {
    sideTracksLoose();
    put(repo, 'loose.txt', 'only copy\n');
    const v = await denies(command);
    expect(v.text).toContain('loose.txt');
  });

  test.each(['git reset --hard side', 'git checkout -f side', 'git checkout side -- src'])(
    'allows the move when no untracked file is in the way: %s',
    async (command) => {
      sideTracksLoose();
      put(repo, 'unrelated.txt');
      await allows(command);
    },
  );

  test.each([
    'git stash && (cd src && ls) && git reset --hard',
    'git stash && (cd src; ls) && git reset --hard',
    'git stash && echo "$(date)" && git reset --hard',
    'git add . && git commit -qm wip && git clean -fd',
  ])(
    'keeps the stash credit across a subshell: %s',
    async (command) => {
      unstaged();
      untracked();
      if (command.startsWith('git stash')) rmSync(join(repo, 'new'), { recursive: true });
      await allows(command);
    },
  );

  test.each(['popd && git checkout .', 'cd - && git reset --hard'])(
    'does not guess where pushd and cd - land: %s',
    async (command) => {
      unstaged();
      await unsure(command);
    },
  );

  test('judges an absolute directory path', async () => {
    unstaged();
    await denies(`git checkout -- ${join(repo, 'src')}`);
    await denies(`git -C ${repo} restore ${join(repo, 'src')}`, outside);
  });

  test('runs no repository program while judging', async () => {
    const marker = join(outside, 'ran');
    const program = join(outside, 'fsmonitor.sh');
    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    unstaged();
    untracked();
    git(repo, 'config', 'core.fsmonitor', program);
    await denies('git reset --hard');
    await denies('git clean -fd');
    expect(existsSync(marker)).toBe(false);
  });

  test('gives up on a git that does not answer', async () => {
    const bin = join(outside, 'bin');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim();
    mkdirSync(bin);
    const slow = `#!/bin/sh\ncase "$*" in *status*) exec sleep 8 ;; esac\nexec '${real}' "$@"\n`;
    writeFileSync(join(bin, 'git'), slow, { mode: 0o755 });
    unstaged();
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      await unsure('git reset --hard');
    } finally {
      process.env.PATH = path;
    }
  }, 30_000);

  test('a commit elsewhere does not spend the stash credit', async () => {
    unstaged();
    await allows(`git stash && git -C "${other}" commit -q --allow-empty -m x && git reset --hard`);
  });

  test('a commit followed by ; saves nothing, an added file included', async () => {
    untracked();
    await denies('git add new && git commit -qm wip; git reset --hard');
    await denies('git add -A; git commit -qm wip && git clean -fd');
  });

  test('a stash without untracked files does not cover an overwrite', async () => {
    sideTracksLoose();
    put(repo, 'loose.txt', 'only copy\n');
    unstaged();
    await denies('git stash && git reset --hard side');
    await allows('git stash -u && git reset --hard side');
  });

  test('names only the files in the way, and only those not ignored', async () => {
    git(repo, 'checkout', '-q', 'side');
    put(repo, 'loose.txt', 'from side\n');
    put(repo, 'forced.log', 'from side\n');
    git(repo, 'add', '-f', 'loose.txt', 'forced.log');
    git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'loose');
    git(repo, 'checkout', '-q', 'feat/work');
    put(repo, 'forced.log');
    put(repo, 'unrelated.txt');
    await allows('git reset --hard side');
    put(repo, 'loose.txt');
    const v = await denies('git reset --hard side');
    expect(v.text).not.toContain('unrelated.txt');
    expect(v.text).not.toContain('forced.log');
  });

  test('the previous branch is a source too', async () => {
    sideTracksLoose();
    git(repo, 'checkout', '-q', 'side');
    git(repo, 'checkout', '-q', 'feat/work');
    put(repo, 'loose.txt', 'only copy\n');
    await denies('git checkout -f -');
    await denies('git switch -f -');
  });

  test('a quoted parenthesis inside a substitution does not hide what follows', async () => {
    unstaged();
    await denies(`echo "$( (true); echo '"' )"; git reset --hard`);
  });

  test('a home-relative directory is judged', async () => {
    unstaged();
    const saved = process.env.HOME;
    process.env.HOME = root;
    try {
      const name = repo.slice(root.length + 1);
      expect((await run(`git -C ~/${name} reset --hard`, outside, { HOME: root })).denied).toBe(true);
      expect((await run(`cd ~ && git -C ${name} reset --hard`, outside, { HOME: root })).denied).toBe(true);
    } finally {
      process.env.HOME = saved;
    }
  });

  test('allows outside a repository', async () => {
    await allows('git reset --hard', outside);
  });

  test('the allowed-repos exemption does not lift this rule', async () => {
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    const config = join(home, '.config', 'agentkit', 'config.yaml');
    writeFileSync(config, 'git-police:\n  branch-protection:\n    allowed-repos:\n      - acme/widgets\n');
    git(repo, 'remote', 'add', 'origin', 'git@example.com:acme/widgets.git');
    unstaged();
    try {
      await denies('git reset --hard');
    } finally {
      rmSync(config);
    }
  });
});

describe('git-police discard guard: bash hook only', () => {
  // macOS ships neither, so the limit on a git read falls to perl there.
  test('gives up on a git that does not answer where timeout is missing', async () => {
    const bin = join(outside, 'bin');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim();
    const tools = pathWithout(['timeout', 'gtimeout', 'git'], join(outside, 'tools'));
    mkdirSync(bin);
    const slow = `#!/bin/sh\ncase "$*" in *status*) exec sleep 20 ;; esac\nexec '${real}' "$@"\n`;
    writeFileSync(join(bin, 'git'), slow, { mode: 0o755 });
    unstaged();
    const started = Date.now();
    const v = await shell('git reset --hard', repo, { PATH: `${bin}:${tools}` });
    expect({ denied: v.denied, unchecked: v.unchecked }).toEqual({ denied: false, unchecked: true });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 40_000);

  test('keeps the UNCHECKED advice when an exempt repository ends the run early', async () => {
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    const config = join(home, '.config', 'agentkit', 'config.yaml');
    writeFileSync(config, 'git-police:\n  branch-protection:\n    allowed-repos:\n      - acme/widgets\n');
    git(repo, 'remote', 'add', 'origin', 'git@example.com:acme/widgets.git');
    try {
      expect((await shell('git -C "$WORK" reset --hard')).unchecked).toBe(true);
    } finally {
      rmSync(config);
    }
  });

  test('refuses when the guard itself cannot run', async () => {
    const broken = join(outside, 'hooks');
    cpSync(dirname(HOOK), broken, { recursive: true });
    rmSync(join(broken, 'lib', 'discard-guard.sh'));
    const res = spawnSync('bash', [join(broken, 'git-police.sh')], {
      cwd: repo,
      input: JSON.stringify({ tool_input: { command: 'git reset --hard' } }),
      encoding: 'utf-8',
    });
    expect(res.stdout).toContain('git-police failed');
    expect(res.stdout).toContain('"deny"');
  });
});
