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

async function refused(run: 'bash' | 'plugin', command: string, cwd: string): Promise<boolean> {
  if (run === 'bash') {
    const res = spawnSync('bash', [HOOK], {
      cwd,
      input: JSON.stringify({ tool_input: { command } }),
      encoding: 'utf-8',
      env: { ...process.env, XDG_CONFIG_HOME: join(root, 'config') },
    });
    expect(res.status).toBe(0);
    return /"permissionDecision":\s*"deny"/.test(res.stdout);
  }
  const warn = console.warn;
  console.warn = () => {};
  try {
    const hooks = await gitPolice({ directory: cwd } as any);
    await hooks['tool.execute.before']!({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
    return false;
  } catch {
    return true;
  } finally {
    console.warn = warn;
  }
}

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
  'git add -A && git commit -m "$(cat <<\'EOF\'\nmsg\nEOF\n)"',
];

describe.each(['bash', 'plugin'] as const)('git-police keeps refusing what it refused: %s', (run) => {
  test.each(ANYWHERE)('%s', async (command) => {
    expect(await refused(run, command, feature)).toBe(true);
  });

  test.each(ON_MAIN)('on main: %s', async (command) => {
    expect(await refused(run, command, main)).toBe(true);
    expect(await refused(run, command, feature)).toBe(false);
  });
});
