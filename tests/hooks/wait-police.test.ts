import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const hook = join(repoRoot, 'hooks', 'claude', 'wait-police.sh');
const pluginHook = join(repoRoot, 'plugins-cc', 'agentkit', 'hooks', 'wait-police.sh');

let home: string;
let workdir: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentkit-wait-home-'));
  workdir = mkdtempSync(join(tmpdir(), 'agentkit-wait-cwd-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(workdir, { recursive: true, force: true });
});

type Entry = Record<string, unknown>;

function assistant(...blocks: Entry[]): Entry {
  return { type: 'assistant', message: { role: 'assistant', content: blocks } };
}

function user(...blocks: Entry[]): Entry {
  return { type: 'user', message: { role: 'user', content: blocks } };
}

function bgStart(id: string, command: string, toolUseId = `toolu_${id}`): Entry[] {
  return [
    assistant({
      type: 'tool_use',
      id: toolUseId,
      name: 'Bash',
      input: { command, run_in_background: true },
    }),
    user({
      type: 'tool_result',
      tool_use_id: toolUseId,
      content:
        `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output. You will be notified when it completes.`,
    }),
  ];
}

function taskNotificationText(id: string): string {
  return `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>`;
}

function bgDone(id: string): Entry {
  return user({ type: 'text', text: taskNotificationText(id) });
}

function spawnAgent(name: string): Entry[] {
  return [
    assistant({
      type: 'tool_use',
      id: `toolu_${name}`,
      name: 'Agent',
      input: { name, description: `run ${name}`, subagent_type: 'general-purpose' },
    }),
    user({
      type: 'tool_result',
      tool_use_id: `toolu_${name}`,
      content: [{ type: 'text', text: `Spawned successfully.\nagent_id: ${name}@team\nname: ${name}` }],
    }),
  ];
}

function idleNotificationText(name: string): string {
  return `Another Claude session sent a message:\n<teammate-message teammate_id="${name}">\n{"type":"idle_notification","from":"${name}","idleReason":"available","result":"done"}\n</teammate-message>`;
}

function agentIdle(name: string): Entry {
  return user({ type: 'text', text: idleNotificationText(name) });
}

function sendMessage(to: string): Entry {
  return assistant({ type: 'tool_use', id: `toolu_msg_${to}`, name: 'SendMessage', input: { to, message: 'more' } });
}

// A teammate poll (Monitor, SendMessage) can relay a completion signal verbatim
// inside its own tool_result rather than as a top-level text block — the shape
// that slipped past the original detector.
function relayedToolResult(text: string, asArray: boolean, label: string): Entry[] {
  const toolUseId = `toolu_relay_${label}`;
  return [
    assistant({ type: 'tool_use', id: toolUseId, name: 'Monitor', input: {} }),
    user({
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: asArray ? [{ type: 'text', text }] : text,
    }),
  ];
}

function transcript(entries: Entry[]): string {
  const path = join(workdir, 'transcript.jsonl');
  writeFileSync(path, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return path;
}

interface RunOptions {
  stopHookActive?: boolean;
  env?: Record<string, string>;
  hookPath?: string;
  transcriptPath?: string;
}

function run(entries: Entry[], options: RunOptions = {}) {
  const payload = JSON.stringify({
    session_id: 'test-session',
    transcript_path: options.transcriptPath ?? transcript(entries),
    cwd: workdir,
    hook_event_name: 'Stop',
    stop_hook_active: options.stopHookActive ?? false,
  });
  const result = spawnSync('bash', [options.hookPath ?? hook], {
    input: payload,
    encoding: 'utf-8',
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), ...(options.env ?? {}) },
  });
  expect(result.status).toBe(0);
  return `${result.stdout ?? ''}`;
}

const blocked = (out: string) => out.trim().length > 0 && JSON.parse(out).decision === 'block';
const reason = (out: string) => JSON.parse(out).reason as string;

describe('wait-police detects live delegated work', () => {
  test('a session with nothing delegated stops silently', () => {
    expect(run([assistant({ type: 'text', text: 'all done' })])).toBe('');
  });

  test('a background task with no notification blocks, naming the task and its command', () => {
    const out = run(bgStart('bxyz123', 'bun run build --release'));
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('bxyz123');
    expect(reason(out)).toContain('bun run build');
    expect(reason(out)).toContain('wait-for --cap');
  });

  test('a background task that already notified is not live', () => {
    expect(run([...bgStart('bxyz123', 'bun run build'), bgDone('bxyz123')])).toBe('');
  });

  test('a running subagent blocks, naming the subagent', () => {
    const out = run(spawnAgent('lane-a'));
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('lane-a');
  });

  test('a subagent that reported idle is not live', () => {
    expect(run([...spawnAgent('lane-a'), agentIdle('lane-a')])).toBe('');
  });

  test('messaging an idle subagent puts it back to work', () => {
    const out = run([...spawnAgent('lane-a'), agentIdle('lane-a'), sendMessage('lane-a')]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('lane-a');
  });
});

function spawnBackgroundAgent(description: string, agentId: string): Entry[] {
  const toolUseId = `toolu_bg_${agentId}`;
  return [
    assistant({ type: 'tool_use', id: toolUseId, name: 'Agent', input: { description, prompt: 'work' } }),
    user({
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: [{
        type: 'text',
        text:
          `Async agent launched successfully.\nagentId: ${agentId} (internal ID - do not mention to user.)\nThe agent is working in the background.`,
      }],
    }),
  ];
}

function taskStopped(id: string, label: string): Entry[] {
  const toolUseId = `toolu_stop_${id}`;
  return [
    assistant({ type: 'tool_use', id: toolUseId, name: 'TaskStop', input: { task_id: id } }),
    user({
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: JSON.stringify({ message: `Successfully stopped task: ${id} (${label})`, task_id: id }),
    }),
  ];
}

describe('wait-police clears background work that ended without an idle notification', () => {
  test('a background agent still running blocks, naming it', () => {
    const out = run(spawnBackgroundAgent('build the map', 'a1111c4bcf04d1a06'));
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('build the map');
  });

  test('a background agent whose task notification arrived is not live', () => {
    expect(run([...spawnBackgroundAgent('build the map', 'a1111c4bcf04d1a06'), bgDone('a1111c4bcf04d1a06')])).toBe('');
  });

  test('a background agent stopped with TaskStop is not live', () => {
    expect(run([...spawnBackgroundAgent('build the map', 'a1111c4bcf04d1a06'), ...taskStopped('a1111c4bcf04d1a06', 'build the map')]))
      .toBe('');
  });

  test('a background Bash task stopped with TaskStop is not live', () => {
    expect(run([...bgStart('bxyz123', 'bun run build'), ...taskStopped('bxyz123', 'bun run build')])).toBe('');
  });

  test('stopping one background agent does not clear another', () => {
    const out = run([
      ...spawnBackgroundAgent('build the map', 'a1111c4bcf04d1a06'),
      ...spawnBackgroundAgent('write the search', 'a714fcbd651aca0a2'),
      ...taskStopped('a1111c4bcf04d1a06', 'build the map'),
    ]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('write the search');
    expect(reason(out)).not.toContain('build the map');
  });
});

// A foreground agent's tool_result is its final report: the harness only writes
// the trailing usage block once the agent has finished, so the result itself is
// the completion signal. No task-notification or idle_notification follows it.
function spawnForegroundAgent(description: string, agentId: string): Entry[] {
  const toolUseId = `toolu_fg_${agentId}`;
  return [
    assistant({
      type: 'tool_use',
      id: toolUseId,
      name: 'Agent',
      input: { description, subagent_type: 'general-purpose', run_in_background: false, prompt: 'work' },
    }),
    user({
      type: 'tool_result',
      tool_use_id: toolUseId,
      content: [{
        type: 'text',
        text: `Renamed the function; all 4 tests pass.\nagentId: ${agentId} (use SendMessage with to: '${agentId}', `
          + `summary: '<5-10 word recap>' to continue this agent)\n<usage>subagent_tokens: 31419\ntool_uses: 12\n`
          + 'duration_ms: 20264</usage>',
      }],
    }),
  ];
}

describe('wait-police clears a foreground subagent that has returned', () => {
  test('a foreground agent whose report came back is not live', () => {
    expect(run(spawnForegroundAgent('rename and fix', 'abdfc43108fbc36cc'))).toBe('');
  });

  test('a returned foreground agent does not clear a background agent still running', () => {
    const out = run([
      ...spawnBackgroundAgent('build the map', 'a1111c4bcf04d1a06'),
      ...spawnForegroundAgent('rename and fix', 'abdfc43108fbc36cc'),
    ]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('build the map');
    expect(reason(out)).not.toContain('rename and fix');
  });

  test('a returned foreground agent does not clear a teammate with no idle notification', () => {
    const out = run([...spawnAgent('lane-a'), ...spawnForegroundAgent('rename and fix', 'abdfc43108fbc36cc')]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('lane-a');
  });
});

// SendMessage to a returned agent resumes it in the background, addressed by its
// raw agentId; its task-notification later carries that same id as task-id.
describe('wait-police clears an agent resumed with SendMessage once it notifies', () => {
  const id = 'a63a78c9274d29197';

  test('a resumed agent whose task notification arrived is not live', () => {
    expect(run([...spawnForegroundAgent('reply alpha', id), sendMessage(id), bgDone(id)])).toBe('');
  });

  test('a resumed agent with no notification yet still blocks', () => {
    const out = run([...spawnForegroundAgent('reply alpha', id), sendMessage(id)]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain(id);
  });

  test('a notification for one resumed agent does not clear another', () => {
    const other = 'a714fcbd651aca0a2';
    const out = run([
      ...spawnForegroundAgent('reply alpha', id),
      ...spawnForegroundAgent('reply gamma', other),
      sendMessage(id),
      sendMessage(other),
      bgDone(id),
    ]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain(other);
    expect(reason(out)).not.toContain(id);
  });
});

describe('wait-police finds notifications relayed inside a tool_result', () => {
  test('an idle notification relayed as a tool_result string clears the subagent', () => {
    const out = run([
      ...spawnAgent('lane-a'),
      ...relayedToolResult(idleNotificationText('lane-a'), false, 'idle-str'),
    ]);
    expect(out).toBe('');
  });

  test('an idle notification relayed as a tool_result text-block array clears the subagent', () => {
    const out = run([
      ...spawnAgent('lane-a'),
      ...relayedToolResult(idleNotificationText('lane-a'), true, 'idle-arr'),
    ]);
    expect(out).toBe('');
  });

  test('a task notification relayed as a tool_result string clears the background task', () => {
    const out = run([
      ...bgStart('bxyz123', 'bun run build'),
      ...relayedToolResult(taskNotificationText('bxyz123'), false, 'task-str'),
    ]);
    expect(out).toBe('');
  });

  test('a task notification relayed as a tool_result text-block array clears the background task', () => {
    const out = run([
      ...bgStart('bxyz123', 'bun run build'),
      ...relayedToolResult(taskNotificationText('bxyz123'), true, 'task-arr'),
    ]);
    expect(out).toBe('');
  });

  test('a relayed idle notification does not mask a different subagent still running', () => {
    const out = run([
      ...spawnAgent('lane-a'),
      ...spawnAgent('lane-b'),
      ...relayedToolResult(idleNotificationText('lane-a'), false, 'idle-partial'),
    ]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('lane-b');
    expect(reason(out)).not.toContain('lane-a —');
  });
});

describe('wait-police recognises an armed poll', () => {
  test('a live wait-for task lets the turn end', () => {
    expect(run(bgStart('bpoll', 'wait-for --cap 1800 --every 30 --pr-checks owner/repo 437'))).toBe('');
  });

  test('a hand-rolled loop carrying its own deadline counts', () => {
    const command =
      'deadline=$(( $(date +%s) + 900 )); while [ $(date +%s) -lt $deadline ]; do gh pr view 1 && break; sleep 30; done';
    expect(run(bgStart('bpoll', command))).toBe('');
  });

  test('a timeout-capped watch counts', () => {
    expect(run(bgStart('bpoll', 'timeout 900 gh run watch 123 -R owner/repo'))).toBe('');
  });

  test('a bare watch with no deadline does not count', () => {
    const out = run(bgStart('bwatch', 'gh pr checks 437 -R owner/repo --watch'));
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('bwatch');
  });

  test('an uncapped sleep loop does not count', () => {
    const out = run(bgStart('bloop', 'while true; do gh pr view 1; sleep 30; done'));
    expect(blocked(out)).toBe(true);
  });

  test('an armed poll covers a subagent running alongside it', () => {
    expect(run([...spawnAgent('lane-a'), ...bgStart('bpoll', 'wait-for --cap 600 --every 20 --url https://x.test')]))
      .toBe('');
  });

  test('a poll that already finished stops covering anything', () => {
    const out = run([
      ...spawnAgent('lane-a'),
      ...bgStart('bpoll', 'wait-for --cap 600 --every 20 --url https://x.test'),
      bgDone('bpoll'),
    ]);
    expect(blocked(out)).toBe(true);
    expect(reason(out)).toContain('lane-a');
  });
});

describe('wait-police cannot trap a session', () => {
  test('stop_hook_active suppresses a second consecutive block', () => {
    expect(run(spawnAgent('lane-a'), { stopHookActive: true })).toBe('');
  });

  test('a missing transcript fails open and says so in the audit log', () => {
    const out = run([], { transcriptPath: join(workdir, 'absent.jsonl') });
    expect(out).toBe('');
    expect(readFileSync(join(home, '.agentkit', 'wait-audit.log'), 'utf-8')).toContain('OPEN');
  });

  test('unparseable transcript lines do not hide the events around them', () => {
    const path = join(workdir, 'mixed.jsonl');
    const good = bgStart('bxyz123', 'bun run build');
    writeFileSync(
      path,
      `not json at all\n${good.map((e) => JSON.stringify(e)).join('\n')}\n{"truncated": \n`,
    );
    expect(blocked(run([], { transcriptPath: path }))).toBe(true);
  });

  test('a block is recorded in the audit log', () => {
    run(spawnAgent('lane-a'));
    expect(readFileSync(join(home, '.agentkit', 'wait-audit.log'), 'utf-8')).toContain('BLOCK');
  });
});

describe('wait-police kill switches', () => {
  test('AGENTKIT_SKIP_HOOKS names the unit', () => {
    expect(run(spawnAgent('lane-a'), { env: { AGENTKIT_SKIP_HOOKS: 'wait-police' } })).toBe('');
    expect(run(spawnAgent('lane-a'), { env: { AGENTKIT_SKIP_HOOKS: 'coding-police, wait-police' } })).toBe('');
    expect(run(spawnAgent('lane-a'), { env: { AGENTKIT_SKIP_HOOKS: 'all' } })).toBe('');
    expect(blocked(run(spawnAgent('lane-a'), { env: { AGENTKIT_SKIP_HOOKS: 'prose-police' } }))).toBe(true);
  });

  test('the repository can turn it off with git config', () => {
    spawnSync('git', ['init', '-q', workdir]);
    spawnSync('git', ['-C', workdir, 'config', 'agentkit.waitpolice.enabled', 'false']);
    expect(run(spawnAgent('lane-a'))).toBe('');
    spawnSync('git', ['-C', workdir, 'config', 'agentkit.waitpolice.enabled', 'true']);
    expect(blocked(run(spawnAgent('lane-a')))).toBe(true);
  });

  test('config.yaml can turn it off globally', () => {
    const config = join(home, '.config', 'agentkit');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'config.yaml'), 'wait-police:\n  enabled: false\n');
    expect(run(spawnAgent('lane-a'))).toBe('');
    writeFileSync(join(config, 'config.yaml'), 'wait-police:\n  enabled: true\n');
    expect(blocked(run(spawnAgent('lane-a')))).toBe(true);
  });

  test('another unit\'s disabled section is not this one\'s', () => {
    const config = join(home, '.config', 'agentkit');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'config.yaml'), 'prose-police:\n  enabled: false\n');
    expect(blocked(run(spawnAgent('lane-a')))).toBe(true);
  });
});

describe('the packaged copy behaves the same', () => {
  test('the plugin hook blocks and allows identically', () => {
    expect(blocked(run(spawnAgent('lane-a'), { hookPath: pluginHook }))).toBe(true);
    expect(run([...spawnAgent('lane-a'), agentIdle('lane-a')], { hookPath: pluginHook })).toBe('');
    expect(run(spawnForegroundAgent('rename and fix', 'abdfc43108fbc36cc'), { hookPath: pluginHook })).toBe('');
  });
});
