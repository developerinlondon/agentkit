import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import gitPolice from '../../plugins/git-police';

const HOOK = join(import.meta.dir, '..', '..', 'hooks', 'claude', 'git-police.sh');

type Refusal = 'many' | 'force' | 'target' | 'from' | 'commit' | 'unchecked' | 'none';

let root: string;
let feature: string;
let main: string;
let savedXdg: string | undefined;

function classify(text: string): Refusal {
  if (text.includes('Force push is forbidden')) return 'force';
  if (text.includes('many refs')) return 'many';
  if (text.includes('Pushing directly to')) return 'target';
  if (text.includes('Pushing from a protected branch')) return 'from';
  if (text.includes('Committing directly to')) return 'commit';
  return text.includes('UNCHECKED') ? 'unchecked' : 'none';
}

const shell = async (command: string, cwd: string): Promise<Refusal> => {
  const res = spawnSync('bash', [HOOK], {
    cwd,
    input: JSON.stringify({ tool_input: { command } }),
    encoding: 'utf-8',
    env: { ...process.env, XDG_CONFIG_HOME: join(root, 'config') },
  });
  expect(res.status).toBe(0);
  const out = res.stdout.trim() ? JSON.parse(res.stdout) : {};
  const hook = out.hookSpecificOutput ?? {};
  return classify(`${hook.permissionDecisionReason ?? ''}${hook.additionalContext ?? ''}`);
};

const plugin = async (command: string, cwd: string): Promise<Refusal> => {
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (message: string) => void warned.push(message);
  try {
    const hooks = await gitPolice({ directory: cwd } as any);
    await hooks['tool.execute.before']!({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
    return classify(warned.join('\n'));
  } catch (e) {
    return classify((e as Error).message);
  } finally {
    console.warn = warn;
  }
};

function makeRepo(name: string, branch: string): string {
  const dir = join(root, name);
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', branch);
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'file'), 'x\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  return dir;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'agentkit-refusals-'));
  savedXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = join(root, 'config');
  feature = makeRepo('feature', 'feat/work');
  main = makeRepo('main', 'main');
});

afterAll(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  rmSync(root, { force: true, recursive: true });
});

describe.each([
  ['bash hook', shell],
  ['opencode plugin', plugin],
])('git-police push and commit refusals: %s', (_name, run) => {
  const gives = async (want: Refusal, command: string, cwd = feature) => {
    expect({ command, got: await run(command, cwd) }).toEqual({ command, got: want });
  };

  test.each([
    'git push -u origin fix/skip-main-reruns',
    'git push origin feat/main-menu',
    'git push origin main-2',
    'git push origin domain',
    'git push origin main:feat/copy',
    'git push origin feat/x:fix/master-list',
    'git push -u origin feat/x; docker rm -f pg',
    'git push origin feat/x && rm -rf build',
    'git push origin feat/x | grep -f patterns',
    'git push origin feat/x -o merge_request.title=-f',
    'git push -ofast origin feat/x',
    'git push origin feat/x 2>&1 | tail -f',
    'git log --grep=push && tail -f log',
    "git commit -m \"$(cat <<'EOF'\nnever git push --force to main\nEOF\n)\"",
    "git commit -F - <<'EOF'\ngit push origin main is refused\nEOF",
    "gh pr create --title x --body \"$(cat <<EOF\ngit push -f\nEOF\n)\"",
  ])('allows: %s', async (command) => {
    await gives('none', command);
  });

  test.each([
    'git push -f origin feat/x',
    'git push --mirror',
    'git push --mirror origin',
    'git push origin feat/x -f',
    'git push -uf origin feat/x',
    'git push -fu origin feat/x',
    'git push --force origin feat/x',
    'git push --force-with-lease origin feat/x',
    'git push --force-with-lease=feat/x:abc origin feat/x',
    'git push origin +feat/x',
    'git push origin +main',
    'git push mirror +feat/x:feat/x',
    'git -C /tmp push --force',
    'sudo git push -f origin feat/x',
    'GIT PUSH -F origin feat/x',
    'git push --FORCE origin feat/x',
    'docker rm x; git push -f',
    'git push origin feat/x ${FORCE:+--force}',
    'bash <<EOF\ngit push -f origin feat/x\nEOF',
    "cat <<EOF' && git push --force origin main && echo '",
    "echo $'it\\'s' && git push -f origin feat/x",
  ])('refuses a force push: %s', async (command) => {
    await gives('force', command);
  });

  test.each([
    'git push origin main',
    'git push origin master',
    'git push origin MAIN',
    'git push origin HEAD:main',
    'git push origin feat/x:refs/heads/main',
    'git push origin refs/heads/main',
    'git push origin :main',
    'git push origin --delete main',
    'git push origin "main"',
    'git push origin main>/dev/null',
    'git push --push-option ci.skip origin main',
    'git push -qo ci.skip origin main',
    'git push origin feat/x main',
    'git push origin ${B:-main}',
    'xargs git push origin main',
    'bash <<EOF\ngit push origin main\nEOF',
    "echo $'it\\'s' && git push origin main",
    'git -C "$WORK" push origin main',
  ])('refuses a push to a protected branch: %s', async (command) => {
    await gives('target', command);
  });

  test.each([
    'git push',
    'git push origin',
    'git push -u origin HEAD',
    'git push --tags',
    'git push origin "$(git branch --show-current)"',
    'git push origin feat/x HEAD',
  ])(
    'refuses a push run on main: %s',
    async (command) => {
      await gives('from', command, main);
      await gives('none', command);
    },
  );

  test.each(['git push origin feat/x', 'git push -u origin feat/x:feat/x', 'git push origin HEAD:feat/x', 'git push origin tag v1'])(
    'judges the destination, not the branch checked out: %s',
    async (command) => {
      await gives('none', command, main);
    },
  );

  test.each([
    'git push --all',
    'git push --all origin',
    'git push --branches origin',
    'git push --mirror',
    'git push origin :',
    "git push origin 'refs/heads/*:refs/heads/*'",
  ])('refuses a push of many refs from any branch: %s', async (command) => {
    const got = await run(command, feature);
    expect(['many', 'force']).toContain(got);
  });

  test.each([
    'git push --all mirror',
    'git push --mirror backup',
    'git push -n origin main',
    'git push --dry-run -f origin feat/x',
    'git push origin tag main',
    'git push --force-if-includes origin feat/x',
    "cat > d.md <<'EOF'\nRun git push origin main\nEOF",
    "cat > d.md <<'EOF'\nRun git push --force\nEOF",
    "cat <<EOF >> notes.md\nthen git commit -m x\nEOF",
  ])('allows: %s', async (command) => {
    await gives('none', command, command.includes('commit') ? main : feature);
  });

  test.each([
    'git checkout -b feat/x && git commit -m x',
    'git switch -c feat/x && git add -A && git commit -m "$(cat <<\'EOF\'\nm\nEOF\n)"',
    'git fetch && git checkout -b feat/x origin/main && git commit -m x',
    'git checkout -q -B feat/x && git commit -m x && git push -u origin HEAD',
    'git checkout -b "$NAME" && git commit -m x',
    'git switch other && git commit -m x',
    'true || false && git checkout -b feat/y && git commit -m x',
    'git checkout -b feat/x && git checkout -- sub && git commit -m x',
    'git checkout -b feat/x && git checkout main sub && git commit -m x',
    'git checkout -b feat/x && git checkout -p && git commit -m x',
    'echo $(git checkout main) && git checkout -b feat/y && echo "$(date)" && git commit -m x',
    'bash -c "git checkout -b feat/x && git commit -m x"',
    'git checkout -b feat/x && git commit -m x && git push',
    'git checkout main; git checkout -b feat/x && git commit -m x',
  ])('allows work on a branch an && chain switched to: %s', async (command) => {
    await gives('none', command, main);
  });

  test.each([
    'git checkout -b feat/x; git commit -m x',
    'git checkout -b feat/x\ngit commit -m x',
    'git switch -c feat/x || git commit -m x',
    'git checkout -b feat/x 2>&1 | tail -1 && git commit -m x',
    'git checkout -b feat/x && git checkout main && git commit -m x',
    'git checkout -b feat/x && git switch - && git commit -m x',
    'git checkout -- sub && git commit -m x',
    'git checkout sub && git commit -m x',
    'git switch other extra && git commit -m x',
    'git switch --detach && git commit -m x',
    'git checkout --detach && git commit -m x',
    '(git checkout -b feat/x) && git commit -m x',
  ])('refuses a commit the switch does not cover: %s', async (command) => {
    await gives('commit', command, main);
  });

  test('a refusal after an unjoined switch suggests &&', async () => {
    const res = spawnSync('bash', [HOOK], {
      cwd: main,
      input: JSON.stringify({ tool_input: { command: 'git checkout -b feat/x; git commit -m x' } }),
      encoding: 'utf-8',
    });
    expect(res.stdout).toContain('join the steps with &&');
  });

  test.each([
    'git checkout main && git commit -m x',
    'git switch main && git commit -m x',
    'git checkout main; git commit -m x',
    'git checkout master\ngit commit -m x',
    'git checkout main && git branch -d old && git commit -m x',
    'git checkout main && true || git checkout feat/x && git commit -m x',
  ])('refuses a commit after a switch to a protected branch: %s', async (command) => {
    await gives('commit', command);
  });

  test('a switch to a protected branch refuses a bare push too', async () => {
    await gives('from', 'git checkout main && git push');
  });

  test('a variable branch is not believed', async () => {
    await gives('commit', 'git checkout "$B" && git commit -m x', main);
    await gives('none', 'git checkout "$B" && git commit -m x');
  });

  test.each([
    'cat > t.sh <<\'E\'\nsh -c "cd $W/clone && git commit -m x"\nE',
    'cat > t.sh <<E\nbash -c \'cd "$W" && git push && echo ok\'\nE',
  ])('a directory named inside a written script is not guessed: %s', async (command) => {
    await gives('unchecked', command, main);
  });

  test.each([
    'ls a.sh; cat > m1.py <<\'E\'\ngit commit -m t\nE',
    'cat > notes.md <<E # see x.sh\ngit commit -m t\nE',
    'cat > t.sh <<E\n# then `git push` by hand\nE',
    'cat > t.sh <<E\n  # git push origin main is refused\nE',
    'bash <<E\n# git commit -m x\necho done\nE',
  ])('text that nothing runs is not judged: %s', async (command) => {
    await gives('none', command, main);
  });

  test('a commit sent to another host is unchecked', async () => {
    await gives('unchecked', "ssh host 'git commit -m x'", main);
  });

  test('a wrapper changes directory for its own command only', async () => {
    await gives('none', `env -C ${feature} git commit -m x`, main);
    await gives('commit', `env -C ${feature} git status && git commit -m x`, main);
  });

  test('judges a push where its own segment runs', async () => {
    await gives('none', `cd ${feature} && git push`, main);
    await gives('from', `cd ${main} && git push`);
    await gives('from', `git -C ${main} push`);
    await gives('none', 'git push mirror main', main);
  });

  test('judges a commit where its own segment runs', async () => {
    await gives('none', `cd ${feature} && git commit -m x`, main);
    await gives('none', `git log && cd ${feature} && git commit -m x`, main);
    await gives('none', `cd ${main} && git status; cd ${feature}; git commit -m x`);
    await gives('commit', `cd ${feature} && git status && cd ${main} && git commit -m x`);
    await gives('commit', `git -C ${main} commit -m x`);
    await gives('commit', 'git commit -m x', main);
    await gives('commit', 'git add . && git commit -m "$(date)"', main);
    await gives('commit', `(cd ${feature} && git status) && git commit -m x`, main);
    await gives('commit', `git -C ${feature} commit -m a && git -C ${main} commit -m b`);
  });

  test.each([
    'git worktree add ../fresh -b feat/fresh && cd ../fresh && git commit -m x',
    'cd "$WORK" && git commit -m x',
    'git -C "$WORK" commit -m x',
    'cd "$WORK" && git push',
  ])('reports UNCHECKED where the directory cannot be read: %s', async (command) => {
    await gives('unchecked', command, main);
  });
});
