import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Mirrors install-claude-plugin.test.ts: slice the Muse functions out of
// install.sh, run them against a fake `muse` binary that records its argv,
// and pin the install/update/approve/remove choreography. The fake's list
// output serves the initial state on the first call and the post-install
// state after, the same two-read pattern the Claude installer performs.

const repoRoot = dirname(import.meta.dir);
const installSource = readFileSync(join(repoRoot, 'install.sh'), 'utf-8');
const functionStart = installSource.indexOf('muse_plugin_targets() {');
const functionEnd = installSource.indexOf('\n# ─── User Config', functionStart);
const installFunction = installSource.slice(functionStart, functionEnd);
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

const listJson = (ids: string[]) =>
  JSON.stringify({ plugins: ids.map((id) => ({ plugin: { id } })) });

function runMuseInstall(opts: {
  initialIds?: string[];
  postIds: string[];
  selectedKits?: string;
  operationExit?: number;
  missingBinary?: boolean;
}) {
  const home = mkdtempSync(join(tmpdir(), 'agentkit-muse-install-'));
  homes.push(home);
  const bin = join(home, 'bin');
  const log = join(home, 'muse.log');
  const listCount = join(home, 'list-count');
  mkdirSync(bin);
  if (!opts.missingBinary) {
    writeFileSync(
      join(bin, 'muse'),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$MUSE_CALL_LOG"
if [ "$1 $2" = "plugins list" ]; then
  count=0
  if [ -f "$MUSE_LIST_COUNT" ]; then count="$(cat "$MUSE_LIST_COUNT")"; fi
  count=$((count + 1))
  printf '%s\\n' "$count" > "$MUSE_LIST_COUNT"
  if [ "$count" -eq 1 ]; then
    printf '%s\\n' "$MUSE_LIST_JSON"
  else
    printf '%s\\n' "$MUSE_POST_LIST_JSON"
  fi
  exit 0
fi
if [ "$1 $2" = "plugins install" ] || [ "$1 $2" = "plugins update" ] || [ "$1 $2" = "plugins approve" ]; then
  exit "$MUSE_OPERATION_EXIT"
fi
if [ "$1 $2" = "plugins remove" ]; then
  exit 0
fi
`,
    );
    chmodSync(join(bin, 'muse'), 0o755);
  }

  const path = opts.missingBinary
    ? `${bin}:/usr/bin:/bin`
    : `${bin}:${process.env.PATH}`;
  const result = spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail\nREPO_DIR="$1"\nsource "$1/lib/skill-kits.sh"\nSELECTED_KITS="${opts.selectedKits ?? 'core'}"\nkit_selected() { case " $SELECTED_KITS " in *" $1 "*) return 0 ;; esac; return 1; }\n${installFunction}\nif install_muse_plugin; then exit 0; else exit $?; fi`,
      'bash',
      repoRoot,
    ],
    {
      encoding: 'utf-8',
      env: {
        ...process.env,
        MUSE_CALL_LOG: log,
        MUSE_LIST_COUNT: listCount,
        MUSE_LIST_JSON: listJson(opts.initialIds ?? []),
        MUSE_OPERATION_EXIT: String(opts.operationExit ?? 0),
        MUSE_POST_LIST_JSON: listJson(opts.postIds),
        HOME: home,
        PATH: path,
      },
    },
  );

  const calls = existsSync(log)
    ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean)
    : [];
  return { calls, result };
}

describe('install_muse_plugin', () => {
  test('fresh core-only install installs and approves just the core plugin', () => {
    const { calls, result } = runMuseInstall({ postIds: ['agentkit'] });
    expect(result.status).toBe(0);
    expect(calls.some((c) => c.startsWith('plugins install '))).toBe(true);
    expect(calls).toContain('plugins approve agentkit');
    expect(calls.some((c) => c.includes('agentkit-brain'))).toBe(false);
    expect(calls.some((c) => c.includes('agentkit-adversarial-review'))).toBe(false);
    expect(calls.some((c) => c.includes('agentkit-neutron'))).toBe(false);
  });

  test('selected hook kits install and approve one plugin each', () => {
    const { calls, result } = runMuseInstall({
      postIds: [
        'agentkit',
        'agentkit-adversarial-review',
        'agentkit-brain',
        'agentkit-neutron',
      ],
      selectedKits: 'core adversarial-review brain neutron',
    });
    expect(result.status).toBe(0);
    for (const id of [
      'agentkit',
      'agentkit-adversarial-review',
      'agentkit-brain',
      'agentkit-neutron',
    ]) {
      expect(calls).toContain(`plugins approve ${id}`);
    }
    expect(calls.filter((c) => c.startsWith('plugins install '))).toHaveLength(4);
  });

  test('an already-installed plugin is updated, not reinstalled', () => {
    const { calls, result } = runMuseInstall({
      initialIds: ['agentkit'],
      postIds: ['agentkit'],
    });
    expect(result.status).toBe(0);
    expect(calls).toContain('plugins update agentkit');
    expect(calls.some((c) => c.startsWith('plugins install '))).toBe(false);
  });

  test('a deselected kit plugin is removed', () => {
    const { calls, result } = runMuseInstall({
      initialIds: ['agentkit', 'agentkit-brain'],
      postIds: ['agentkit'],
    });
    expect(result.status).toBe(0);
    expect(calls).toContain('plugins remove agentkit-brain');
  });

  test('missing muse binary fails loudly', () => {
    const { result } = runMuseInstall({ postIds: ['agentkit'], missingBinary: true });
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('muse CLI not found');
  });

  test('a failed muse operation aborts the install', () => {
    const { result } = runMuseInstall({
      postIds: ['agentkit'],
      operationExit: 1,
    });
    expect(result.status).not.toBe(0);
  });
});
