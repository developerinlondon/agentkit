import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hook = join(repoRoot, 'hooks', 'claude', 'xtrace-police.sh');
const pluginHook = join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'xtrace-police.sh');

let home: string;
let workdir: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentkit-xtrace-home-'));
  workdir = mkdtempSync(join(tmpdir(), 'agentkit-xtrace-cwd-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
});

function run(command: string, env: Record<string, string> = {}, hookPath = hook) {
  const result = spawnSync('bash', [hookPath], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: workdir }),
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      AGENTKIT_SKIP_HOOKS: '',
      ...env,
    },
    encoding: 'utf-8',
  });
  expect(result.status).toBe(0);
  return result.stdout;
}

function denied(command: string, env: Record<string, string> = {}): boolean {
  const out = run(command, env);
  if (out.trim() === '') return false;
  const parsed = JSON.parse(out);
  expect(parsed.decision).toBe('block');
  return parsed.hookSpecificOutput.permissionDecision === 'deny';
}

describe('xtrace-police denies xtrace on commands that touch secrets', () => {
  test.each([
    ['bash -x on a bao-kv script', 'bash -x ./rotate.sh bao-kv get secrets/x'],
    ['a combined flag cluster', 'bash -xe deploy.sh --token-file ~/.config/agentkit/openbao-senior-token'],
    ['sh -x with a TOKEN variable', 'TOKEN=$(cat t) sh -x run.sh'],
    ['set -x before reading a token file', 'set -x; curl -H "Authorization: $(cat ~/.cf-token)" https://api'],
    ['set -ex', 'set -ex && bao-kv list secrets/'],
    ['set -o xtrace', 'set -o xtrace; vault read secrets/data/platform/x'],
    ['curl -v with a bearer token variable', 'curl -v -H "Authorization: Bearer $CF_TOKEN" https://api.example/x'],
    ['curl --verbose', 'curl --verbose https://openbao.example/v1/sys/health'],
    ['curl --trace-ascii', 'curl --trace-ascii - -H "X-Vault-Token: $BAO_TOKEN" https://x'],
    ['a clustered curl flag', 'curl -vsS https://x -H "X-Token: $API_TOKEN"'],
  ])('%s', (_name, command) => {
    expect(denied(command)).toBe(true);
  });

  test('a script file that reads secrets, traced from a clean command line', () => {
    writeFileSync(join(workdir, 'deploy.sh'), '#!/bin/bash\nTOKEN=$(bao-kv get secrets/cf token)\n');
    expect(denied('bash -x deploy.sh')).toBe(true);
    expect(denied(`bash -x ${join(workdir, 'deploy.sh')}`)).toBe(true);
  });
});

describe('xtrace-police leaves other commands alone', () => {
  test.each([
    ['xtrace on a command with no secrets', 'bash -x build.sh'],
    ['set -x with no secrets', 'set -x; make test'],
    ['curl -v with no secrets', 'curl -v https://example.com'],
    ['secrets without xtrace', 'bao-kv get secrets/platform/x | jq .'],
    ['a quiet curl with a token', 'curl -sS -H "Authorization: Bearer $CF_TOKEN" https://api.example/x'],
    ['bash -e (no x)', 'bash -e deploy.sh bao-kv'],
    ['a tool named like set', 'reset -x openbao'],
    ['curl --version', 'curl --version; echo $TOKEN'],
    ['a script that is clean', 'bash -x clean.sh'],
  ])('%s', (_name, command) => {
    writeFileSync(join(workdir, 'clean.sh'), 'echo hello\n');
    expect(denied(command)).toBe(false);
  });
});

describe('xtrace-police switches', () => {
  const traced = 'bash -x run.sh bao-kv get secrets/x';

  test('AGENTKIT_SKIP_HOOKS turns it off', () => {
    expect(denied(traced, { AGENTKIT_SKIP_HOOKS: 'xtrace-police' })).toBe(false);
  });

  test('the packaged plugin copy behaves the same', () => {
    expect(JSON.parse(run(traced, {}, pluginHook)).hookSpecificOutput.permissionDecision).toBe('deny');
  });
});
