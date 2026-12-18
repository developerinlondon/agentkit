import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const repoRoot = dirname(dirname(import.meta.dir));
const installScript = join(repoRoot, 'install.sh');
const globalInstallTimeoutMs = 60_000;

// What an Ansible `become` or `sudo -u <user> -H` install sees: the system PATH,
// without ~/.bun/bin or any version-manager shim that provides bun.
const pathWithoutBun = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((dir) => dir && !existsSync(join(dir, 'bun')))
  .join(delimiter);

function install(home: string) {
  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    PATH: pathWithoutBun,
    AGENTKIT_PLATFORM: 'linux',
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    AGENTKIT_HOME: join(home, '.agentkit'),
    CODEX_HOME: join(home, '.codex'),
    FAKE_BUN_LOG: join(home, 'bun.log'),
  };
  delete env.BUN_INSTALL;
  delete env.AGENTKIT_SKIP_SKILL_DEPS;
  return spawnSync('bash', [installScript, '--global', '--no-session-scope'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
    timeout: globalInstallTimeoutMs,
  });
}

function fakeBun(home: string) {
  const bin = join(home, '.bun', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'bun'), `#!/bin/bash
echo "$PWD $*" >> "$FAKE_BUN_LOG"
case "$1" in
  -e) printf '%s' "$0" ;;
  install) mkdir -p node_modules && echo fake > node_modules/.installed-by-fake-bun ;;
esac
`);
  chmodSync(join(bin, 'bun'), 0o755);
}

const publishPage = (home: string) => join(home, '.agentkit', 'skills', 'publish-page');

describe('skill dependencies when bun is not on PATH', () => {
  test('bun at ~/.bun/bin installs the skill dependencies', () => {
    const home = mkdtempSync(join(tmpdir(), 'agentkit-skill-deps-'));
    try {
      fakeBun(home);
      const result = install(home);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain('usable bun executable not found');
      expect(existsSync(join(publishPage(home), 'node_modules', '.installed-by-fake-bun'))).toBe(true);
      expect(readFileSync(join(home, 'bun.log'), 'utf-8')).toContain(`${publishPage(home)} install --silent`);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, globalInstallTimeoutMs * 2);

  test('with no bun anywhere, a reinstall keeps the working node_modules', () => {
    const home = mkdtempSync(join(tmpdir(), 'agentkit-skill-deps-'));
    try {
      expect(install(home).status).toBe(0);
      const modules = join(publishPage(home), 'node_modules', 'marked');
      mkdirSync(modules, { recursive: true });
      writeFileSync(join(modules, 'package.json'), '{"name":"marked"}\n');

      const result = install(home);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Kept the previous node_modules for publish-page');
      expect(readFileSync(join(modules, 'package.json'), 'utf-8')).toBe('{"name":"marked"}\n');
      expect(existsSync(join(publishPage(home), 'SKILL.md'))).toBe(true);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  }, globalInstallTimeoutMs * 3);
});
