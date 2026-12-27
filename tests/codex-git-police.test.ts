import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(import.meta.dir);
const installTimeoutMs = 60_000;

function temp(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'agentkit-codex-police-')));
}

function environment(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    AGENTKIT_HOME: join(home, '.agentkit'),
    AGENTKIT_SKIP_SKILL_DEPS: '1',
    GIT_CONFIG_NOSYSTEM: '1',
  };
}

function installer(home: string, ...args: string[]): string {
  const result = spawnSync(
    'bash',
    [join(repoRoot, 'install.sh'), '--global', '--no-session-scope', '--no-prompt', ...args],
    { cwd: repoRoot, env: environment(home), encoding: 'utf-8', timeout: installTimeoutMs },
  );
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

const read = (path: string) => readFileSync(path, 'utf-8');
const hooksJson = (home: string) => join(home, '.codex', 'hooks.json');

function commands(home: string): string[] {
  const groups = JSON.parse(read(hooksJson(home))).hooks.PreToolUse as any[];
  return groups.flatMap((group) => group.hooks.map((hook: any) => hook.command as string));
}

// "group:handler", as Codex keys its trust.
function positions(home: string, suffix: string): string[] {
  const groups = JSON.parse(read(hooksJson(home))).hooks.PreToolUse as any[];
  return groups.flatMap((group, g) =>
    group.hooks.flatMap((hook: any, h: number) => (hook.command.endsWith(suffix) ? [`${g}:${h}`] : []))
  );
}

const gitPolice = (home: string) => commands(home).filter((c) => c.endsWith('/git-police.sh'));
const reviewGate = (home: string) => commands(home).filter((c) => c.endsWith('/review-police.sh'));

function git(cwd: string, home: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
    cwd,
    env: environment(home),
    encoding: 'utf-8',
  });
  expect(result.status, result.stderr).toBe(0);
}

function dirtyRepo(home: string): string {
  const repo = join(home, 'repo');
  mkdirSync(repo);
  git(repo, home, 'init', '-q', '-b', 'feat/x');
  writeFileSync(join(repo, 'a.txt'), 'saved\n');
  git(repo, home, 'add', 'a.txt');
  git(repo, home, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  writeFileSync(join(repo, 'a.txt'), 'unsaved\n');
  return repo;
}

// The payload Codex 0.180 sends: no workdir field, the command's directory in
// cwd, while the hook process itself runs in the session directory.
function runHook(home: string, command: string, commandDir: string): string {
  const result = spawnSync('bash', ['-c', gitPolice(home)[0]!], {
    cwd: home,
    env: environment(home),
    encoding: 'utf-8',
    input: JSON.stringify({
      session_id: 's',
      cwd: commandDir,
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    }),
    timeout: 20_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

describe('git-police in Codex', () => {
  test('a default install wires it and it judges the directory the command runs in', () => {
    const home = temp();
    try {
      const output = installer(home);
      expect(output).toContain('until you trust it');
      expect(output).toContain('/hooks');
      expect(gitPolice(home)).toEqual([
        `AGENTKIT_HOOK_TARGET=codex '${join(home, '.codex', 'hooks')}'/git-police.sh`,
      ]);
      expect(reviewGate(home)).toEqual([]);
      expect(readdirSync(join(home, '.codex', 'hooks', 'lib')).sort()).toEqual(
        readdirSync(join(repoRoot, 'hooks', 'claude', 'lib')).sort(),
      );
      expect(existsSync(join(home, '.codex', 'config.toml'))).toBe(true);
      expect(read(join(home, '.codex', 'config.toml'))).not.toContain('trusted_hash');

      const repo = dirtyRepo(home);
      const refused = JSON.parse(runHook(home, 'git reset --hard', repo));
      expect(refused.hookSpecificOutput.permissionDecision).toBe('deny');
      expect(refused.reason).toContain('a.txt');
      expect(runHook(home, 'git status', repo)).toBe('');
      expect(runHook(home, 'git stash push -u && git reset --hard', repo)).toBe('');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, installTimeoutMs);

  test('turning the review gate on and off leaves one git-police and other hooks', () => {
    const home = temp();
    try {
      mkdirSync(join(home, '.codex'), { recursive: true });
      const theirs = [
        '/theirs/policy.sh',
        'AGENTKIT_HOOK_TARGET=codex /theirs/other.sh',
        '/theirs/git-police.sh',
      ];
      writeFileSync(
        hooksJson(home),
        JSON.stringify({
          description: 'keep me',
          hooks: {
            Stop: [{ hooks: [{ type: 'command', command: '/theirs/stop' }] }],
            PreToolUse: [
              { matcher: 'Bash', hooks: theirs.map((command) => ({ type: 'command', command })) },
            ],
          },
        }),
      );
      const check = (reviewEntries: number) => {
        expect(gitPolice(home).filter((c) => c.startsWith('AGENTKIT_HOOK_TARGET=codex'))).toHaveLength(1);
        expect(reviewGate(home)).toHaveLength(reviewEntries);
        expect(commands(home)).toEqual(expect.arrayContaining(theirs));
        expect(commands(home)).toHaveLength(theirs.length + 1 + reviewEntries);
        const parsed = JSON.parse(read(hooksJson(home)));
        expect(parsed.description).toBe('keep me');
        expect(parsed.hooks.Stop[0].hooks[0].command).toBe('/theirs/stop');
        for (const file of ['git-police.sh', 'lib/hook-input.sh', 'lib/discard-guard.sh']) {
          expect(existsSync(join(home, '.codex', 'hooks', file)), file).toBe(true);
        }
      };

      installer(home);
      check(0);
      installer(home, '--with', 'adversarial-review');
      check(2);
      installer(home, '--without', 'adversarial-review');
      check(0);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 3 * installTimeoutMs);

  test('a reinstall does not move a current entry, which would drop its trust', () => {
    const home = temp();
    try {
      installer(home, '--with', 'adversarial-review');
      const parsed = JSON.parse(read(hooksJson(home)));
      parsed.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: '/theirs/late' }] });
      writeFileSync(hooksJson(home), JSON.stringify(parsed));
      const before = commands(home);

      installer(home, '--with', 'adversarial-review');
      expect(commands(home)).toEqual(before);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 2 * installTimeoutMs);

  test('switching the review gate never moves git-police', () => {
    const home = temp();
    try {
      mkdirSync(join(home, '.codex'), { recursive: true });
      const theirs = { matcher: 'Bash', hooks: [{ type: 'command', command: '/theirs/early' }] };
      writeFileSync(hooksJson(home), JSON.stringify({ hooks: { PreToolUse: [theirs] } }));

      installer(home);
      expect(positions(home, '/git-police.sh')).toEqual(['1:0']);

      // One of theirs added after ours must not pull git-police behind it.
      const parsed = JSON.parse(read(hooksJson(home)));
      parsed.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: '/theirs/late' }] });
      writeFileSync(hooksJson(home), JSON.stringify(parsed));

      for (const kit of ['--with', '--without']) {
        const output = installer(home, kit, 'adversarial-review');
        expect(output).not.toContain('review gate moved');
        expect(positions(home, '/git-police.sh'), kit).toEqual(['1:0']);
        expect(positions(home, '/theirs/early'), kit).toEqual(['0:0']);
        const before = read(hooksJson(home));
        installer(home);
        expect(read(hooksJson(home)), kit).toBe(before);
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 6 * installTimeoutMs);

  test('an existing review gate makes room once and the installer says so', () => {
    const home = temp();
    try {
      mkdirSync(join(home, '.codex'), { recursive: true });
      const hook = (command: string) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] });
      const gate = 'AGENTKIT_HOOK_TARGET=codex /old/fail-closed-hook.sh 45 /old/review-police.sh';
      writeFileSync(
        hooksJson(home),
        JSON.stringify({ hooks: { PreToolUse: [hook('/theirs/early'), hook(gate), hook(gate)] } }),
      );

      expect(installer(home, '--with', 'adversarial-review')).toContain('review gate moved');
      expect(positions(home, '/theirs/early')).toEqual(['0:0']);
      expect(positions(home, '/git-police.sh')).toEqual(['1:0']);
      expect(positions(home, '/review-police.sh')).toEqual(['2:0', '3:0']);

      const before = read(hooksJson(home));
      expect(installer(home)).not.toContain('review gate moved');
      expect(read(hooksJson(home))).toBe(before);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 2 * installTimeoutMs);

  test('uninstall removes what was installed and nothing else', () => {
    const home = temp();
    try {
      installer(home, '--with', 'adversarial-review');
      const parsed = JSON.parse(read(hooksJson(home)));
      parsed.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: '/theirs/late' }] });
      writeFileSync(hooksJson(home), JSON.stringify(parsed));
      const mine = join(home, '.codex', 'hooks', 'lib', 'theirs.sh');
      writeFileSync(mine, '# theirs\n');

      installer(home, '--uninstall');

      expect(commands(home)).toEqual(['/theirs/late']);
      expect(readdirSync(join(home, '.codex', 'hooks'))).toEqual(['lib']);
      expect(readdirSync(join(home, '.codex', 'hooks', 'lib'))).toEqual(['theirs.sh']);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 2 * installTimeoutMs);
});

describe('configs the installer rewrites', () => {
  // 0660 is a mode neither a 022 nor a 002 umask produces.
  const MODE = 0o660;

  test('keep their mode and stay symlinks through install and uninstall', () => {
    const home = temp();
    try {
      const real = join(home, 'dotfiles');
      mkdirSync(real);
      const linked: Record<string, string> = {
        '.claude/settings.json': '{"model":"opus"}\n',
        '.claude/CLAUDE.md': '# mine\n',
        '.codex/hooks.json': '{"description":"keep me"}\n',
        '.codex/config.toml': 'model = "x"\n',
        '.config/opencode/opencode.json': '{"theme":"x"}\n',
        '.bashrc': '# mine\n# >>> agentkit session shims >>>\nexport A=1\n# <<< agentkit session shims <<<\n',
      };
      const paths = Object.entries(linked).map(([name, text], i) => {
        const target = join(real, String(i));
        writeFileSync(target, text);
        chmodSync(target, MODE);
        const link = join(home, name);
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(target, link);
        return { name, link, target, text };
      });
      // Its presence is what makes the installer write opencode.json at all.
      writeFileSync(join(home, '.config', 'opencode', 'AGENTS.md'), '# mine\n');

      const check = (step: string) => {
        for (const { name, link } of paths) {
          expect(lstatSync(link).isSymbolicLink(), `${step}: ${name} is a link`).toBe(true);
          expect(statSync(link).mode & 0o777, `${step}: ${name} mode`).toBe(MODE);
        }
      };

      installer(home);
      // A second run takes the update-in-place paths.
      installer(home);
      check('install');
      for (const { name, link, text } of paths) {
        if (name !== '.bashrc') expect(read(link), `${name} was not rewritten`).not.toBe(text);
      }

      installer(home, '--uninstall');
      check('uninstall');
      expect(read(join(home, '.bashrc'))).toBe('# mine\n');
      expect(read(join(home, '.claude', 'settings.json'))).toContain('opus');
      expect(readdirSync(real).sort()).toEqual(paths.map((_, i) => String(i)));
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 3 * installTimeoutMs);

  test('a symlinked file left empty by uninstall is kept as a link', () => {
    const home = temp();
    try {
      const real = join(home, 'dotfiles');
      mkdirSync(real);
      mkdirSync(join(home, '.claude'));
      mkdirSync(join(home, '.codex'));
      const links = [join(home, '.claude', 'settings.json'), hooksJson(home)];
      links.forEach((link, i) => {
        writeFileSync(join(real, String(i)), '{}\n');
        symlinkSync(join(real, String(i)), link);
      });

      installer(home);
      installer(home, '--uninstall');

      for (const link of links) expect(lstatSync(link).isSymbolicLink(), link).toBe(true);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 2 * installTimeoutMs);
});
