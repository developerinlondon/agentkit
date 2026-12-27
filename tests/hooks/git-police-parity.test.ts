import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import gitPolice from '../../plugins/git-police';

// Commands the hook refused before it read commands segment by segment, each of
// which really pushes or commits where it must not. All stay refused.

const HOOK = join(import.meta.dir, '..', '..', 'hooks', 'claude', 'git-police.sh');

let root: string;
let feature: string;
let main: string;
let savedXdg: string | undefined;

// Why the command was refused, or '' when it was allowed.
async function refusal(run: 'bash' | 'plugin', command: string, cwd: string): Promise<string> {
  if (run === 'bash') {
    const res = spawnSync('bash', [HOOK], {
      cwd,
      input: JSON.stringify({ tool_input: { command } }),
      encoding: 'utf-8',
      env: { ...process.env, XDG_CONFIG_HOME: join(root, 'config') },
    });
    expect(res.status).toBe(0);
    const out = res.stdout.trim() ? JSON.parse(res.stdout) : {};
    return out.hookSpecificOutput?.permissionDecisionReason ?? '';
  }
  const warn = console.warn;
  console.warn = () => {};
  try {
    const hooks = await gitPolice({ directory: cwd } as any);
    await hooks['tool.execute.before']!({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
    return '';
  } catch (e) {
    return (e as Error).message;
  } finally {
    console.warn = warn;
  }
}

const refused = async (run: 'bash' | 'plugin', command: string, cwd: string) => (await refusal(run, command, cwd)) !== '';

function makeRepo(name: string, branch: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'sub'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', branch);
  writeFileSync(join(dir, 'sub', 'file'), 'x\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  return dir;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'agentkit-parity-'));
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

const HERE = 'D="$(cd "$(dirname "$0")" && pwd)"';

// Refused from a feature branch: the push itself names what it may not do.
const ANYWHERE = [
  `${HERE}; git push origin main`,
  `${HERE}\ngit add -A\ngit push --force`,
  'cd "$(dirname "$(pwd)")" && git push origin main',
  "bash -c '\ngit push origin main\n'",
  "ssh h '\ngit push -f origin feat/x\n'",
  "cat a | ssh h '\nset -e\ncd /r\ngit push origin main\n'",
  'sh -c "set -e\ngit push origin main"',
  "bash -lc 'git push origin main'",
  'eval "git push origin main"',
  'sudo -u git git push origin main',
  'sudo -u git git push -f origin feat/x',
  'sudo -u git git -C /srv/r.git push origin main',
  'flock /tmp/git git push origin main',
  'env -C /srv/git git push origin main',
  'git submodule foreach git push origin main',
  "git submodule foreach 'git push -f origin feat/x'",
  'git rebase --exec "git push origin main" origin/main',
  'git push origin {main,feat/x}',
  'git push --force-w origin feat/x',
  `cat > notes <<'EOF'\n${'a; b | c (d)\n'.repeat(26000)}EOF\ngit push origin main`,
  'xargs git push origin main',
  'git add -A && git commit -m "title\n\nbody text" && cat > deploy.sh <<\'EOF\'\ngit push origin main\nEOF\nbash deploy.sh',
  'python3 -c "\nimport json\nprint(1)\n" > out.json; cat > run.sh <<\'EOF\'\ngit push origin main\nEOF\nbash run.sh',
  'cat > "$D"/t.sh <<E\ngit push origin main\nE\nbash "$D"/t.sh',
  'git push --forc origin feat/x',
  'strace -f git push origin main',
  "flock /tmp/l -c 'git push origin main'",
  "flock -n /tmp/l -c 'git push -f'",
  `echo "$( (true); echo '"' )"; git push origin main`,
  'timeout 60 git push origin main',
  'nice -n 5 git push -f',
  'agentkit-run --profile default -- git push origin main',
  '/usr/bin/git push origin main',
  'echo $((1<<X))\ngit push origin main',
  "bash <<'EOF'\ngit push origin main\nEOF",
  "cat <<EOF | sh\ngit push origin main\nEOF",
  "cat > deploy.sh <<'EOF'\ngit push -f\nEOF",
  'x=$(git push origin main 2>&1); echo "$x"',
  'if true; then git push origin HEAD:refs/heads/main; fi',
  // A substitution or an earlier quote leaves the word it is in intact.
  'cat > "$(git rev-parse --show-toplevel)/scripts/t.sh" <<E\ngit push origin main\nE',
  'cat > "$(dirname "$X")/t.sh" <<E\ngit push origin main\nE',
  'cat > "$D/$(basename "$X" .py).sh" <<E\ngit push origin main\nE',
  'sudo tee "$(brew --prefix)/bin/t.sh" >/dev/null <<E\ngit push origin main\nE',
  '"$(git rev-parse --show-toplevel)/t.sh" <<E\ngit push origin main\nE',
  'install -m 755 /dev/stdin "$(dirname "$X")/t.sh" <<E\ngit push origin main\nE',
  'echo "a\n\nb" && tee "$D"/t.sh <<E\ngit push origin main\nE',
  'echo "a\n\nb" && sudo tee "$D"/t.sh <<E\ngit push origin main\nE',
  'psql -c "\nselect 1" && sudo ./run.sh <<E\ngit push origin main\nE',
  'echo "a\nb" && dd of="$D"/t.sh <<E\ngit push origin main\nE',
  'gh pr create --body "$(cat f\n)" && cat > "$D"/t.sh <<E\ngit push origin main\nE',
  '$(true) ./t.sh <<E\ngit push origin main\nE',
];

// Refused on main: it is where the command runs that makes it forbidden.
const ON_MAIN = [
  'echo "$(echo "$(pwd)")"; git commit -m x',
  "bash -c '\ngit commit -m x\n'",
  'sudo -u git git commit -m x',
  'git submodule foreach git commit -m x',
  'cd "$PWD" && git commit -m x',
  'cd "${PWD}/sub" && git commit -m x',
  'git -C "$PWD" commit -m x',
  'cd $(git rev-parse --show-toplevel) && git commit -m x',
  'cd "$(git rev-parse --show-toplevel)" && git push',
  'git -C $(pwd) commit -m x',
  'pushd sub && git commit -m x',
  'GIT_DIR=.git git commit -m x',
  'cd sub && git commit -m x',
  // An opening line that also ends a quoted string, or sits inside "$(...)".
  'echo "a\nb" && cat > t.sh <<E\ngit commit -m x\nE',
  'x="$(cat > t.sh <<E\ngit commit -m x\nE\n)"',
  'echo "a\nb" && cat > "$D"/t.sh <<E\ngit commit -m x\nE',
  'echo \'a\nb\' && cat > "$D"/t.sh <<E\ngit commit -m x\nE',
  'x="$(cat > "$D"/t.sh <<E\ngit commit -m x\nE\n)"',
  'x="a $(echo b) $(cat > "$D"/t.sh <<E\ngit commit -m x\nE\n)"',
  'cat <<E | docker exec -i c tee /t.sh\ngit commit -m x\nE',
  'echo "$(date)" && cat > "$D"/t.sh <<E\ngit commit -m x\nE',
  'cat <<E | kubectl exec -i p -- tee /t.sh\ngit commit -m x\nE',
  // A script is a script however its path is quoted.
  'cat > "$D"/t.sh <<E\ngit commit -m x\nE\nbash "$D"/t.sh',
  'cat > "$D/t.sh" <<E\ngit commit -m x\nE\nbash "$D/t.sh"',
  'tee --append t.sh <<E\ngit commit -m x\nE\nbash t.sh',
  'sudo ./t.sh <<E\ngit commit -m x\nE',
  'cat > "${D}"/t.sh <<E\ngit commit -m x\nE',
  'cat > "$D/a b/t.sh" <<E\ngit commit -m x\nE',
  'cat > /tmp/"t".sh <<E\ngit commit -m x\nE',
  'cat > a\\ b.sh <<E\ngit commit -m x\nE',
  'cat > t"".sh <<E\ngit commit -m x\nE',
  'cat <<E > "$D"/t.sh\ngit commit -m x\nE',
  'tee "$D"/t.sh <<E\ngit commit -m x\nE',
  'tee x t.sh <<E\ngit commit -m x\nE',
  'tee -a -i t.sh <<E\ngit commit -m x\nE',
  'install -m755 /dev/stdin t.sh <<E\ngit commit -m x\nE',
  'dd of=t.sh <<E\ngit commit -m x\nE',
  'cp /dev/stdin t.sh <<E\ngit commit -m x\nE',
  '"$D"/t.sh <<E\ngit commit -m x\nE',
  '"./t.sh" <<E\ngit commit -m x\nE',
  'env A=1 ./t.sh <<E\ngit commit -m x\nE',
  'A=1 ./t.sh <<E\ngit commit -m x\nE',
  'timeout 5 ./t.sh <<E\ngit commit -m x\nE',
  '. ./t.sh <<E\ngit commit -m x\nE',
  // A switch the shell may skip is not believed.
  'git show-ref -q y || git checkout -b y && git commit -m x',
  'true || git checkout -B y && git commit -m x',
  'true ||\n  git switch -c y && git commit -m x',
  'true || git checkout -b "y$(date)" && git commit -m x',
  // A written script that a shell in the same command reads or runs.
  'bash <<E\nsh -c "cd $W && git commit -m x"\nE',
  'cat <<E | sh\nsh -c "cd $W && git commit -m x"\nE',
  'cat > t.sh <<\'E\'\nsh -c "cd $W/clone && git commit -m x"\nE\nbash t.sh',
  'cat > t.sh <<\'E\'\nsh -c "cd $W/clone && git commit -m x"\nE\nchmod +x t.sh && ./t.sh',
  'cat > f <<E && bash f\ngit commit -m x\nE',
  'cat > f <<E; ./run.sh f\ngit commit -m x\nE',
  'tee t.sh <<E\ngit commit -m x\nE',
  'cat > "t.sh" <<\'E\'\nsh -c "cd $W/clone && git commit -m x"\nE\nbash t.sh',
  'cat <<E | tee copy.sh | sh\nsh -c "cd $W && git commit -m x"\nE',
  'cat <<E >> "$D/t.sh"\ngit commit -m x\nE',
  // A file restored from a ref moves no branch.
  'git checkout other -- a && git commit -m x',
  'git checkout HEAD -- a && git commit -m x',
  'git checkout origin/main -- a && git commit -m x',
  'git checkout v1 -- a && git push',
  'git checkout other -- a && git push origin HEAD',
  'git checkout other a && git commit -m x',
  'git checkout HEAD && git commit -m x',
  // Checkout text that is only data, or runs elsewhere, moves none either.
  'echo git checkout -b x && git commit -m x',
  'grep -c git checkout -b x f && git commit -m x',
  'cat > n.sh <<E && git commit -m x\ngit checkout -b x\nE',
  'cat > r.sh <<"E"\ngit checkout -b x\nE\ngit commit -m x',
  'bash <<E\ngit checkout -b x\nE\ngit commit -m x',
  'ssh h <<"E"\ngit checkout x\nE\ngit push',
  'ssh h "git checkout -b x" && git commit -m x',
  // Only a plain switch in this shell is believed.
  'git checkout -b x && (git checkout main) && git commit -m x',
  'git checkout -b x && echo $(git checkout main) && git commit -m x',
  'git checkout -b x && (git checkout main) && echo "$(date)" && git commit -m x',
  '! git checkout -b x && git commit -m x',
  'git checkout -b x --help && git commit -m x',
  'git checkout -b x && git branch -D x && git commit -m x',
  'git checkout -b x && git checkout -f main && git commit -m x',
  'git checkout -b x && git checkout "$B" && git commit -m x',
  'git checkout -B "$B" && git commit -m x',
  'sudo git checkout -b x && git commit -m x',
  'git switch --detach && git commit -m x',
  'git add -A && git commit -m "$(cat <<\'EOF\'\nmsg\nEOF\n)"',
];

// Ordinary work on a feature branch that mentions or restores from main.
const ON_FEATURE = [
  'git checkout main -- a && git commit -m x',
  'git checkout main -- a; git commit -m x',
  'git checkout main -- . && git commit -m x',
  'git checkout main a && git commit -m x',
  'git checkout main -- a\ngit add a\ngit commit -m x\ngit push -u origin HEAD',
  'cat > r.sh <<"E"\ngit checkout main\nmake\nE\ngit add r.sh\ngit commit -m x',
  'cat > r.sh <<"E"\ngit checkout main\nE\nchmod +x r.sh; git push -u origin HEAD',
  'ssh h <<"E"\ngit checkout main\nE\ngit commit -m x',
  'echo git checkout main; git commit -m x',
  'ssh h "git checkout main && make"; git commit -m x',
  'bash -c "git checkout main && make"; git commit -m x',
  '(git checkout main) && git commit -m x',
  'git checkout -f main && git commit -m x',
  'git checkout main && git pull && git checkout - && git commit -m x',
  'git checkout main && git pull && git checkout -f other && git commit -m x',
  'git checkout main && git pull && git checkout feat/x && git commit -m x',
  'git checkout main && git pull && git checkout --orphan y && git commit -m x',
  'git checkout main && git pull && git checkout --detach && git commit -m x',
  'git checkout main && git pull && git checkout -qb y && git commit -m x',
  'git checkout main && git pull && git checkout a+b && git commit -m x',
  'git checkout main && git pull && git checkout v1.0^0 && git commit -m x',
  'git checkout main && git pull && git checkout "$B" && git commit -m x',
  'git checkout main && git pull && (git checkout feat/x) && git commit -m x',
  'git checkout main && git pull && time git checkout feat/x && git commit -m x',
  'git checkout main && git pull && X=1 git checkout feat/x && git commit -m x',
  'git checkout main && git pull && git checkout feat/x && git branch -d old && git commit -m x',
  'bash -c "git checkout main"; bash -c "git commit -m x"',
  // Text quoted earlier on the line is not the command being run.
  'git commit -m "a\n\nsee deploy.sh" && cat > n.md <<E\nThen run git push origin main\nE',
  'echo "a\nrun.sh" > l; cat > n.md <<E\nThen run git push origin main\nE',
  'chmod +x "$(git rev-parse --show-toplevel)/t.sh"; cat > n.md <<E\nThen run git push origin main\nE',
  'echo "wrote $(date): a.sh" && cat > n.md <<E\nThen run git push origin main\nE',
];

describe.each(['bash', 'plugin'] as const)('git-police keeps refusing what it refused: %s', (run) => {
  test.each(ANYWHERE)('%s', async (command) => {
    expect(await refused(run, command, feature)).toBe(true);
  });

  test.each(ON_FEATURE)('on a feature branch, allowed: %s', async (command) => {
    expect(await refused(run, command, feature)).toBe(false);
  });

  test.each(ON_MAIN)('on main: %s', async (command) => {
    expect(await refused(run, command, main)).toBe(true);
    // Off main, the only refusal left may be the one about where a branch is cut from.
    expect(await refusal(run, command, feature)).not.toMatch(/Committing directly|Pushing (directly|from)/);
  });
});
