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

function run(home: string, ...args: string[]) {
  return spawnSync(
    'bash',
    [join(repoRoot, 'install.sh'), '--global', '--no-session-scope', '--no-prompt', ...args],
    { cwd: repoRoot, env: environment(home), encoding: 'utf-8', timeout: installTimeoutMs },
  );
}

function installer(home: string, ...args: string[]): string {
  const result = run(home, ...args);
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
function runHook(home: string, command: string, commandDir: unknown, sessionDir = home): string {
  const result = spawnSync('bash', ['-c', gitPolice(home)[0]!], {
    cwd: sessionDir,
    env: { ...environment(home), OLDPWD: home },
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

      // A directory it cannot use is said out loud, never judged in silence.
      for (const cwd of [undefined, '', 7, {}, '-', 'repo', join(home, 'gone')]) {
        const said = JSON.parse(runHook(home, 'git status', cwd));
        expect(said.hookSpecificOutput.additionalContext, String(cwd)).toContain('UNCHECKED');
      }
      // The session directory is still judged, and the denial stays readable JSON.
      for (const cwd of ['-', join(home, 'gone')]) {
        const denied = JSON.parse(runHook(home, 'git reset --hard', cwd, repo));
        expect(denied.hookSpecificOutput.permissionDecision, cwd).toBe('deny');
      }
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

const hook = (command: string) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] });
const GATE = 'AGENTKIT_HOOK_TARGET=codex /old/fail-closed-hook.sh 45 /old/review-police.sh';

function seedHooks(home: string, text: string): void {
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(hooksJson(home), text);
}

const leftovers = (dir: string) => readdirSync(dir).filter((name) => /\.tmp$|agentkit-new/.test(name));

describe('the user is told which of their hooks moved', () => {
  test('on upgrade, on switching the gate off, and on uninstall', () => {
    const home = temp();
    try {
      // What an install that had only the gate looks like, with one of theirs after it.
      installer(home, '--with', 'adversarial-review');
      const parsed = JSON.parse(read(hooksJson(home)));
      parsed.hooks.PreToolUse = [...parsed.hooks.PreToolUse.slice(1), hook('/theirs/late')];
      writeFileSync(hooksJson(home), JSON.stringify(parsed));

      const upgraded = installer(home, '--with', 'adversarial-review');
      expect(upgraded).toContain('hooks of yours moved');
      expect(upgraded).toContain('"/theirs/late"');
      expect(installer(home)).not.toContain('hooks of yours moved');

      const off = installer(home, '--without', 'adversarial-review');
      expect(off).toContain('hooks of yours moved');
      expect(off).toContain('"/theirs/late"');

      const removed = installer(home, '--uninstall');
      expect(removed).toContain('"/theirs/late"');
      expect(commands(home)).toEqual(['/theirs/late']);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 5 * installTimeoutMs);

  test('one command under two matchers is named for each', () => {
    const home = temp();
    try {
      const stale = 'AGENTKIT_HOOK_TARGET=codex /old/git-police.sh';
      const theirs = (matcher: string) => ({ ...hook('/theirs/both'), matcher });
      seedHooks(home, JSON.stringify({ hooks: { PreToolUse: [hook(stale), theirs('Bash'), theirs('Edit')] } }));

      const removed = installer(home, '--uninstall');

      expect(removed).toContain('"/theirs/both" (matcher Bash)');
      expect(removed).toContain('"/theirs/both" (matcher Edit)');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, installTimeoutMs);

  test('and not when none did', () => {
    const home = temp();
    try {
      seedHooks(home, JSON.stringify({ hooks: { PreToolUse: [hook('/theirs/early')] } }));
      for (const args of [[], ['--with', 'adversarial-review'], ['--uninstall']]) {
        expect(installer(home, ...args)).not.toContain('hooks of yours moved');
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 3 * installTimeoutMs);
});

describe('a project install', () => {
  test('names the hooks it moved too', () => {
    const home = temp();
    try {
      const project = join(home, 'project');
      mkdirSync(join(project, '.codex'), { recursive: true });
      const file = join(project, '.codex', 'hooks.json');
      const stale = 'AGENTKIT_HOOK_TARGET=codex /old/git-police.sh';
      writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [hook(stale), hook(stale), hook('/theirs/late')] } }));

      const result = spawnSync('bash', [join(repoRoot, 'install.sh'), '--no-prompt', project], {
        cwd: repoRoot,
        env: environment(home),
        encoding: 'utf-8',
        timeout: installTimeoutMs,
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('"/theirs/late"');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, installTimeoutMs);
});

describe('a config jq cannot read', () => {
  test('fails without leaving a scratch file', () => {
    for (const name of ['.claude/settings.json', '.config/opencode/opencode.json']) {
      const home = temp();
      try {
        mkdirSync(dirname(join(home, name)), { recursive: true });
        mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
        writeFileSync(join(home, '.config', 'opencode', 'AGENTS.md'), '# mine\n');
        writeFileSync(join(home, name), '{ nope');

        expect(run(home).status, name).not.toBe(0);
        expect(leftovers(dirname(join(home, name))), name).toEqual([]);
        expect(read(join(home, name))).toBe('{ nope');
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    }
  }, 2 * installTimeoutMs);
});

describe('a hooks.json that cannot be merged', () => {
  test('empty counts as {} and keeps its mode', () => {
    for (const text of ['', ' \n']) {
      const home = temp();
      try {
        seedHooks(home, text);
        chmodSync(hooksJson(home), 0o660);
        installer(home);
        expect(gitPolice(home)).toHaveLength(1);
        expect(statSync(hooksJson(home)).mode & 0o777).toBe(0o660);
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    }
  }, 2 * installTimeoutMs);

  test('malformed is left alone with a warning and the install finishes', () => {
    for (const text of ['{ nope', '[]', '{"hooks":{"PreToolUse":{}}}', '{"hooks":{"PreToolUse":[1]}}', '{ nope /review-police.sh']) {
      const home = temp();
      try {
        seedHooks(home, text);
        const result = run(home);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toContain('git-police is NOT active in Codex');
        expect(result.stdout).toContain('Done. Installed globally');
        expect(read(hooksJson(home))).toBe(text);
        expect(existsSync(join(home, '.codex', 'rules', 'git-police.rules'))).toBe(true);
        expect(leftovers(join(home, '.codex'))).toEqual([]);
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    }
  }, 5 * installTimeoutMs);

  test('uninstall keeps the scripts its entries still name, and fails', () => {
    const home = temp();
    try {
      installer(home, '--with', 'adversarial-review');
      writeFileSync(hooksJson(home), `${read(hooksJson(home))}nope`);
      const before = read(hooksJson(home));

      const result = run(home, '--uninstall');

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('could not strip git-police');
      expect(result.stderr).toContain('could not strip the review gate');
      expect(result.stderr).toContain('Uninstall incomplete');
      expect(read(hooksJson(home))).toBe(before);
      for (const file of ['git-police.sh', 'review-police.sh', 'fail-closed-hook.sh', 'lib/hook-input.sh']) {
        expect(existsSync(join(home, '.codex', 'hooks', file)), file).toBe(true);
      }
      expect(leftovers(join(home, '.codex'))).toEqual([]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 2 * installTimeoutMs);
});

describe('a malformed hooks.json naming only a hook of theirs', () => {
  test('does not fail the uninstall', () => {
    const home = temp();
    try {
      const text = '{ nope "command": "/theirs/git-police.sh"';
      installer(home);
      writeFileSync(hooksJson(home), text);

      const result = run(home, '--uninstall');

      expect(result.status, result.stderr).toBe(0);
      expect(read(hooksJson(home))).toBe(text);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, 2 * installTimeoutMs);
});

describe('read-only configs', () => {
  test('are rewritten and stay read-only through install and uninstall', () => {
    for (const mode of [0o444, 0o400]) {
      const home = temp();
      try {
        const files = {
          '.claude/settings.json': '{"model":"opus"}\n',
          '.codex/hooks.json': `${JSON.stringify({ hooks: { PreToolUse: [hook('/theirs/own')] } })}\n`,
          '.codex/config.toml': 'model = "x"\n',
          '.config/opencode/opencode.json': '{"theme":"x"}\n',
        };
        for (const [name, text] of Object.entries(files)) {
          mkdirSync(dirname(join(home, name)), { recursive: true });
          writeFileSync(join(home, name), text);
          chmodSync(join(home, name), mode);
        }
        writeFileSync(join(home, '.config', 'opencode', 'AGENTS.md'), '# mine\n');
        const check = () => {
          for (const name of Object.keys(files)) {
            expect(statSync(join(home, name)).mode & 0o777, name).toBe(mode);
            expect(leftovers(dirname(join(home, name))), name).toEqual([]);
          }
        };

        installer(home, '--with', 'adversarial-review');
        check();
        expect(commands(home)).toHaveLength(4);
        installer(home, '--uninstall');
        check();
        expect(commands(home)).toEqual(['/theirs/own']);
        expect(read(join(home, '.claude', 'settings.json'))).not.toContain('hooks');
      } finally {
        rmSync(home, { force: true, recursive: true });
      }
    }
  }, 4 * installTimeoutMs);
});

describe('rewrite_file', () => {
  test('leaves neither scratch file behind when it cannot write', () => {
    const dir = temp();
    try {
      const target = join(dir, 'config');
      writeFileSync(target, 'old\n');
      const source = join(dir, 'config.tmp');
      writeFileSync(source, 'new\n');
      const result = spawnSync(
        'bash',
        ['-euc', 'source "$1"; mv() { return 1; }; rewrite_file "$2" "$3"', 'bash',
          join(repoRoot, 'lib', 'install-platform.sh'), source, target],
        { encoding: 'utf-8' },
      );
      expect(result.status).toBe(1);
      expect(readdirSync(dir)).toEqual(['config']);
      expect(read(target)).toBe('old\n');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
