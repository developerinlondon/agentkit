import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// scripts/sync-muse-plugin.sh generates plugins-muse/agentkit* from the
// canonical Claude wiring in hooks/claude/settings.json. Muse plugin hooks
// key on `event` alone (the validator rejects a `matcher` field), so these
// tests pin the whole translation: no matcher anywhere, timeouts converted
// to milliseconds, one launcher per hook ID (Muse forbids two IDs sharing a
// source path), canonical copies byte-identical to their sources, and every
// canonical wiring entry generated exactly once. Mirrors the parity tests
// for the Claude plugins in agentkit-plugin.test.ts.

const repoRoot = join(import.meta.dir, '..');
const pluginIds = [
  'agentkit',
  'agentkit-adversarial-review',
  'agentkit-brain',
  'agentkit-neutron',
];

type MuseHook = {
  id: string;
  event: string;
  command: string[];
  timeoutMs: number;
  statusMessage?: string;
  async?: boolean;
};
type Manifest = { name: string; capabilities: { hooks: MuseHook[] } };

const hooksDirOf = (id: string) => join(repoRoot, 'plugins-muse', id, 'hooks');

function manifest(id: string): Manifest {
  return JSON.parse(
    readFileSync(join(repoRoot, 'plugins-muse', id, '.muse-plugin', 'plugin.json'), 'utf-8'),
  ) as Manifest;
}

function canonicalEntries(): { event: string; script: string }[] {
  const wiring = JSON.parse(
    readFileSync(join(repoRoot, 'hooks', 'claude', 'settings.json'), 'utf-8'),
  ) as {
    hooks: Record<string, { hooks: { command: string }[] }[]>;
  };
  const out: { event: string; script: string }[] = [];
  for (const [event, groups] of Object.entries(wiring.hooks)) {
    for (const group of groups) {
      for (const h of group.hooks) {
        const first = h.command.trim().split(/\s+/)[0];
        out.push({ event, script: first.split('/').pop() as string });
      }
    }
  }
  return out;
}

// A launcher execs its canonical sibling: exec bash "${BASH_SOURCE[0]%/*}/../<name>.sh" …
function launcherTarget(launcherPath: string): string {
  const text = readFileSync(launcherPath, 'utf-8');
  const m = text.match(/exec bash "\$\{BASH_SOURCE\[0\]%\/\*\}\/\.\.\/([^"]+)\.sh"/);
  if (!m) throw new Error(`launcher ${launcherPath} does not exec a canonical sibling`);
  return m[1];
}

describe('Muse plugin trees (generated from canonical Claude wiring)', () => {
  test('every canonical entry is generated exactly once across the four plugins', () => {
    const generated: string[] = [];
    for (const id of pluginIds) {
      for (const hook of manifest(id).capabilities.hooks) {
        const launcher = join(repoRoot, 'plugins-muse', id, hook.command[1]);
        generated.push(`${hook.event}:${launcherTarget(launcher)}.sh`);
      }
    }
    const canonical = canonicalEntries().map((e) => `${e.event}:${e.script}`);
    expect(generated.sort()).toEqual(canonical.sort());
  });

  test('manifests carry no matcher, unique ids, and unique source paths', () => {
    for (const id of pluginIds) {
      const raw = readFileSync(
        join(repoRoot, 'plugins-muse', id, '.muse-plugin', 'plugin.json'),
        'utf-8',
      );
      expect(raw).not.toContain('"matcher"');
      const hooks = manifest(id).capabilities.hooks;
      expect(new Set(hooks.map((h) => h.id)).size).toBe(hooks.length);
      expect(new Set(hooks.map((h) => h.command[1])).size).toBe(hooks.length);
    }
  });

  test('manifest name matches its directory and timeouts are milliseconds', () => {
    for (const id of pluginIds) {
      expect(manifest(id).name).toBe(id);
    }
    const byId = new Map(manifest('agentkit').capabilities.hooks.map((h) => [h.id, h]));
    expect(byId.get('git-police')?.timeoutMs).toBe(20000);
    expect(byId.get('session-police')?.timeoutMs).toBe(5000);
    expect(byId.get('chime')?.async).toBe(true);
    expect(byId.get('format-police')?.statusMessage).toBeUndefined();
  });

  test('canonical script and lib copies are byte-identical to their sources', () => {
    for (const id of pluginIds) {
      const hooksDir = hooksDirOf(id);
      for (const f of readdirSync(hooksDir).filter((n) => n.endsWith('.sh'))) {
        expect(readFileSync(join(hooksDir, f), 'utf-8')).toBe(
          readFileSync(join(repoRoot, 'hooks', 'claude', f), 'utf-8'),
        );
      }
      for (const f of readdirSync(join(hooksDir, 'lib'))) {
        expect(readFileSync(join(hooksDir, 'lib', f), 'utf-8')).toBe(
          readFileSync(join(repoRoot, 'hooks', 'claude', 'lib', f), 'utf-8'),
        );
      }
    }
  });

  test('launchers and canonical scripts exist and are executable', () => {
    for (const id of pluginIds) {
      for (const hook of manifest(id).capabilities.hooks) {
        const launcher = join(repoRoot, 'plugins-muse', id, hook.command[1]);
        expect(existsSync(launcher)).toBe(true);
        expect(statSync(launcher).mode & 0o111).not.toBe(0);
        const canonical = join(hooksDirOf(id), `${launcherTarget(launcher)}.sh`);
        expect(existsSync(canonical)).toBe(true);
        expect(statSync(canonical).mode & 0o111).not.toBe(0);
      }
    }
  });

  test('portable tools ride along beside the hooks that resolve them', () => {
    for (const t of ['bounded-run', 'plan-gate', 'wait-for', 'wiki-editor', 'wip']) {
      const p = join(repoRoot, 'plugins-muse', 'agentkit', 'tools', t);
      expect(existsSync(p)).toBe(true);
      expect(statSync(p).mode & 0o111).not.toBe(0);
    }
    for (const t of ['review-gate', 'review-profile']) {
      const p = join(repoRoot, 'plugins-muse', 'agentkit-adversarial-review', 'tools', t);
      expect(existsSync(p)).toBe(true);
      expect(statSync(p).mode & 0o111).not.toBe(0);
    }
  });
});
