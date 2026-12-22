import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { payload } from './corpus.ts';
import { BATCH, bashPolice, dropFixture, envFor, type Fixture, freshHome, makeFixture, repoRoot } from './harness.ts';
import { baseRef, extractTree, runScript } from './run.ts';

// Every Bash call pays for each process the police start, and under gVisor a
// process start costs about 10 ms. police-batch.sh exists to make a harmless
// call cheap, so the count it starts is the contract. Each command PATH offers
// is shadowed by a wrapper that logs its name and execs the real one; work a
// police does in its own bash, a subshell included, leaves no line. The real
// command runs on the real PATH, so a wrapper of its own cannot loop back here.
const BATCH_MAX_EXECS = 4;

const POLICE = bashPolice();
const NEW_HOOKS = join(repoRoot, 'hooks', 'claude');
const HARMLESS = { name: 'harmless', command: 'git status --short' };
// taste-police hands any command aimed at another directory to its evaluator.
const ELSEWHERE = { name: 'elsewhere', command: 'git -C {repo} rev-parse HEAD' };

let fixture: Fixture;
let shims: string;
let oldHooks: string;

function makeShims(into: string): void {
  mkdirSync(into, { recursive: true });
  for (const entry of [fixture.stubs, ...(process.env.PATH ?? '').split(delimiter)]) {
    if (!entry || !existsSync(entry)) continue;
    let names: string[] = [];
    try {
      names = readdirSync(entry);
    } catch {
      continue;
    }
    for (const name of names) {
      const shim = join(into, name);
      if (existsSync(shim) || !/^[A-Za-z0-9._+-]+$/.test(name)) continue;
      writeFileSync(
        shim,
        `#!/bin/sh\nprintf '%s\\n' '${name}' >>"$AGENTKIT_EXEC_LOG"\nPATH="$AGENTKIT_REAL_PATH" exec '${join(entry, name)}' "$@"\n`,
      );
      chmodSync(shim, 0o755);
    }
  }
}

async function execs(hooks: string, args: string[], c = HARMLESS): Promise<string[]> {
  const home = freshHome(fixture, false);
  const log = join(home, 'exec.log');
  writeFileSync(log, '');
  const env = {
    ...envFor({ home, path: shims, locale: { LANG: 'C' }, tasteScripts: fixture.tasteScripts }),
    AGENTKIT_EXEC_LOG: log,
    AGENTKIT_REAL_PATH: `${fixture.stubs}${delimiter}${process.env.PATH ?? ''}`,
  };
  const r = await runScript('/bin/bash', [join(hooks, args[0]!), ...args.slice(1)], payload(c, fixture.plainRepo), fixture.plainRepo, env);
  expect(`${r.code} ${r.stdout} ${r.stderr}`).toBe('0  ');
  return readFileSync(log, 'utf-8').split('\n').filter(Boolean);
}

function tally(names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => `${n}×${c}`).join(' ') || '-';
}

beforeAll(() => {
  fixture = makeFixture();
  shims = join(fixture.root, 'shims');
  makeShims(shims);
  oldHooks = join(fixture.root, 'old', 'hooks', 'claude');
  extractTree(baseRef().ref, join(fixture.root, 'old'));
}, 120_000);

afterAll(() => {
  if (fixture) rmSync(shims, { recursive: true, force: true });
  if (fixture) dropFixture(fixture);
});

describe('processes a harmless Bash call starts', () => {
  test(`police-batch.sh runs every Bash police on at most ${BATCH_MAX_EXECS} commands`, async () => {
    const started = await execs(NEW_HOOKS, [BATCH, ...POLICE]);
    console.log(`police-batch.sh: ${started.length} (${tally(started)})`);
    expect(started.length).toBeLessThanOrEqual(BATCH_MAX_EXECS);
  }, 60_000);

  for (const c of [HARMLESS, ELSEWHERE]) {
    test(`no police starts more commands than it did before this change: ${c.command}`, async () => {
      const rows: string[] = [];
      const grew: string[] = [];
      let before = 0;
      let after = 0;
      for (const name of POLICE) {
        const old = existsSync(join(oldHooks, name)) ? await execs(oldHooks, [name], c) : [];
        const fresh = await execs(NEW_HOOKS, [name], c);
        before += old.length;
        after += fresh.length;
        rows.push(`${name}: ${old.length} -> ${fresh.length} (${tally(fresh)})`);
        if (fresh.length > old.length) grew.push(name);
      }
      const batch = await execs(NEW_HOOKS, [BATCH, ...POLICE], c);
      console.log(`${c.command}\n${rows.join('\n')}\nall ${POLICE.length} separately: ${before} -> ${after}; police-batch.sh: ${batch.length} (${tally(batch)})`);
      expect(grew).toEqual([]);
    }, 120_000);
  }
});
