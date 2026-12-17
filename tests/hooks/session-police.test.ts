import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hook = join(repoRoot, 'hooks', 'claude', 'session-police.sh');
const pluginHook = join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'session-police.sh');
const MB = 1024 * 1024;

let home: string;
let transcript: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentkit-session-home-'));
  transcript = join(home, 'session.jsonl');
  writeFileSync(transcript, '');
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

// Sparse files: the hook must judge the size without reading the content.
function sizeTo(mb: number) {
  truncateSync(transcript, mb * MB);
}

function run(env: Record<string, string> = {}, session = 's1', hookPath = hook) {
  const result = spawnSync('bash', [hookPath], {
    input: JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: session,
      transcript_path: transcript,
      cwd: home,
      prompt: 'next',
    }),
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), AGENTKIT_SKIP_HOOKS: '', ...env },
    encoding: 'utf-8',
  });
  expect(result.status).toBe(0);
  return result.stdout;
}

function warning(env: Record<string, string> = {}, session = 's1'): string | null {
  const out = run(env, session);
  if (out.trim() === '') return null;
  const parsed = JSON.parse(out);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
  if (parsed.systemMessage !== undefined) expect(parsed.systemMessage).toBe(parsed.hookSpecificOutput.additionalContext);
  return parsed.hookSpecificOutput.additionalContext;
}

describe('session-police', () => {
  test('stays silent below the 40 MB default, where healthy sessions run', () => {
    sizeTo(39);
    expect(warning()).not.toContain('transcript is');
    sizeTo(15);
    expect(warning({}, 'quiet')).toBeNull();
  });

  test('warns at the default threshold and tells the agent to tell the user', () => {
    sizeTo(55);
    const message = warning();
    expect(message).toContain('55 MB');
    expect(message).toContain('/compact');
    expect(message).toContain('fresh session');
    expect(message).toContain('Tell the user');
  });

  test('leads with a fresh-session handoff and says /compact does not shrink the transcript', () => {
    sizeTo(55);
    const message = warning() as string;
    expect(message.indexOf('fresh session')).toBeLessThan(message.indexOf('/compact'));
    expect(message).toContain('does not reduce the file size');
  });

  test('a prompt under the threshold spawns neither git nor awk', () => {
    const shims = join(home, 'shims');
    const marker = join(home, 'spawned');
    mkdirSync(shims);
    for (const tool of ['git', 'awk']) {
      writeFileSync(join(shims, tool), `#!/bin/sh\necho ${tool} >>'${marker}'\n`);
      chmodSync(join(shims, tool), 0o755);
    }
    sizeTo(10);
    expect(warning({ PATH: `${shims}:${process.env.PATH}` })).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  test('leaves no temp file behind in the state directory', () => {
    sizeTo(45);
    expect(warning()).not.toBeNull();
    expect(readdirSync(join(home, '.agentkit', 'session-police'))).toEqual(['s1']);
  });

  test('warns once per 10 MB band, not on every prompt', () => {
    sizeTo(41);
    expect(warning()).not.toBeNull();
    expect(warning()).toBeNull();
    sizeTo(49);
    expect(warning()).toBeNull();
    sizeTo(50);
    expect(warning()).toContain('Next warning at 60 MB');
    expect(warning()).toBeNull();
  });

  test('keeps band state per session', () => {
    sizeTo(45);
    expect(warning({}, 'a')).not.toBeNull();
    expect(warning({}, 'b')).not.toBeNull();
  });

  test('the threshold is configurable from the environment and config.yaml', () => {
    sizeTo(12);
    expect(warning()).toBeNull();
    expect(warning({ AGENTKIT_SESSION_WARN_MB: '10' }, 'env')).toContain('threshold 10 MB');
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), 'session-police:\n  warn_mb: 8 # MB\n');
    expect(warning({}, 'config')).toContain('threshold 8 MB');
  });

  test('a garbage threshold falls back to the default instead of warning on every session', () => {
    sizeTo(12);
    expect(warning({ AGENTKIT_SESSION_WARN_MB: '0' })).toBeNull();
    expect(warning({ AGENTKIT_SESSION_WARN_MB: 'lots' })).toBeNull();
  });

  test('off switches silence it', () => {
    sizeTo(60);
    expect(warning({ AGENTKIT_SKIP_HOOKS: 'session-police' })).toBeNull();
    mkdirSync(join(home, '.config', 'agentkit'), { recursive: true });
    writeFileSync(join(home, '.config', 'agentkit', 'config.yaml'), 'session-police:\n  enabled: false\n');
    expect(warning()).toBeNull();
  });

  test('fails open on a missing transcript or missing jq', () => {
    rmSync(transcript);
    expect(warning()).toBeNull();
    const result = spawnSync('/bin/bash', [hook], {
      input: JSON.stringify({ transcript_path: transcript }),
      env: { HOME: home, PATH: '/nonexistent' },
      encoding: 'utf-8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });

  test('the plugin copy is the same hook', () => {
    sizeTo(45);
    expect(run({}, 'p', pluginHook)).toBe(run({}, 'q'));
  });

  test('tells the agent the milestone restart rule once, after real work, with no size warning', () => {
    sizeTo(25);
    const message = warning() as string;
    expect(message).toContain('handoff memory');
    expect(message).toContain('continue <project> from the handoff');
    expect(message).toContain('Never recommend a restart while builders are mid-task');
    expect(message).not.toContain('transcript is');
    expect(warning()).toBeNull();
    expect(warning({}, 'other-session')).not.toBeNull();
  });

  test('the size warning carries the rule too, so a restart is not urged mid-build', () => {
    sizeTo(55);
    const message = warning() as string;
    expect(message).toContain('handoff memory');
    expect(message).toContain('unless the session is already unresponsive');
  });

  test('the milestone note honors the off switch and the remind_mb override', () => {
    sizeTo(25);
    expect(warning({ AGENTKIT_SKIP_HOOKS: 'session-police' })).toBeNull();
    expect(warning({ AGENTKIT_SESSION_REMIND_MB: '30' }, 'raised')).toBeNull();
  });
});
