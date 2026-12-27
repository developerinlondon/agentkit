import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { type Case, CORPUS, payload } from './corpus.ts';
import {
  BATCH,
  bashPolice,
  dropFixture,
  envFor,
  type Fixture,
  freshHome,
  makeFixture,
  repoRoot,
} from './harness.ts';
import { baseRef, bashes, extractTree, pool, type Result, runScript, utf8Locale } from './run.ts';

// Each police runs over the corpus from the tree this change started from and
// from the working tree; stdout, stderr and exit code must match byte for byte,
// and police-batch.sh must answer what the separate runs combine to. A change
// meant to alter what a police says names that police and case here, with the
// reason; every other case stays compared.
const ACCEPTED_DIFFS: Record<string, string> = Object.fromEntries(
  (
    [
      [
        'a push is judged by where it goes, not by the branch checked out',
        ['git-police.sh on push option naming main', 'git-police.sh on stale push allowed inline'],
      ],
      [
        'a heredoc read by no shell is data',
        ['git-police.sh on heredoc, unquoted tag'],
      ],
      [
        'a commit is judged where its own segment runs',
        ['git-police.sh on commit after two cd'],
      ],
      [
        'a directory that cannot be read is UNCHECKED, not judged elsewhere',
        ['git-police.sh on commit after cd to an echo option', 'git-police.sh on wiki commit', 'git-police.sh on other commit'],
      ],
      [
        'bash would run no push for this spelling',
        ['git-police.sh on long s spelling push', 'git-police.sh on echo escapes under xpg_echo'],
      ],
      [
        'a forge CLI that fails is reported UNCHECKED instead of exiting 1 in silence',
        ['mr-police.sh on glab mr with assignee', 'mr-police.sh on gh pr create', 'mr-police.sh on prose in a PR body'],
      ],
      [
        "bash's warning names the line the payload is read on, which moved",
        ['mr-police.sh on NUL in the command'],
      ],
    ] as [string, string[]][]
  ).flatMap(([reason, cases]) => cases.map((c) => [c, reason])),
);

interface Scenario {
  name: string;
  locale: Record<string, string>;
  noJq: boolean;
  firstBashOnly: boolean;
}

const SCENARIOS: Scenario[] = [
  { name: 'utf-8', locale: { LANG: utf8Locale() }, noJq: false, firstBashOnly: false },
  { name: 'C', locale: { LC_ALL: 'C' }, noJq: false, firstBashOnly: true },
  { name: 'no jq', locale: { LANG: utf8Locale() }, noJq: true, firstBashOnly: true },
];

const POLICE = bashPolice();
const BASHES = bashes();
const NEW_HOOKS = join(repoRoot, 'hooks', 'claude');
const DENY_RE = /"permissionDecision"\s*:\s*"(deny|ask)"/;
const BLOCK_RE = /"decision"\s*:\s*"(block|deny)"/;

let fixture: Fixture;
let oldHooks: string;
let baseNote: string;

interface Job {
  c: Case;
  scenario: Scenario;
  bash: string;
}

interface Outcome extends Job {
  old: Result[];
  fresh: Result[];
  batch: Result;
}

function blocks(r: Result): boolean {
  return r.code === 2 || (r.code === 0 && (DENY_RE.test(r.stdout) || BLOCK_RE.test(r.stdout)));
}

function normalise(r: Result, hooks: string, home: string): Result {
  const clean = (s: string) => s.replaceAll(hooks, '<HOOKS>').replaceAll(home, '<HOME>');
  return { code: r.code, stdout: clean(r.stdout), stderr: clean(r.stderr) };
}

function setting(job: Job): { cwd: string; input: string; path: string; configured: boolean } {
  const cwd = job.c.repo === 'tastes' ? fixture.tasteRepo : job.c.repo === 'stale' ? fixture.staleRepo : fixture.plainRepo;
  const path = `${fixture.stubs}:${job.scenario.noJq ? fixture.noJq : (process.env.PATH ?? '')}`;
  return { cwd, input: payload(job.c, cwd, fixture.featureRepo), path, configured: job.c.configured === true };
}

function runEnv(job: Job, home: string): Record<string, string> {
  const env = envFor({ home, path: setting(job).path, locale: job.scenario.locale, tasteScripts: fixture.tasteScripts });
  return { ...env, ...job.c.env };
}

// One HOME for the whole sequence, as in a session: a police that records
// state (mr-police's registry) records it before the next one runs.
async function sequence(job: Job, hooks: string): Promise<Result[]> {
  const s = setting(job);
  const home = freshHome(fixture, s.configured);
  const out: Result[] = [];
  for (const name of POLICE) {
    const r = await runScript(job.bash, [join(hooks, name)], s.input, s.cwd, runEnv(job, home));
    out.push(normalise(r, hooks, home));
  }
  return out;
}

async function batch(job: Job, police = POLICE, env: Record<string, string> = {}): Promise<Result> {
  const s = setting(job);
  const home = freshHome(fixture, s.configured);
  const r = await runScript(job.bash, [join(NEW_HOOKS, BATCH), ...police], s.input, s.cwd, {
    ...runEnv(job, home),
    ...env,
  });
  return normalise(r, NEW_HOOKS, home);
}

// A host whose TMPDIR cannot be written must not turn a refusal into an allow.
async function scratchless(): Promise<string[]> {
  const jobs = CORPUS.map((c) => async () => {
    const job: Job = { c, scenario: SCENARIOS[0]!, bash: BASHES[0]! };
    const usual = await batch(job);
    const without = await batch(job, POLICE, { TMPDIR: join(fixture.root, 'no-such-dir') });
    if (usual.code === without.code && usual.stdout === without.stdout && blocks(usual) === blocks(without)) {
      return null;
    }
    return `${label(job)}: with scratch ${show(usual)}; without ${show(without)}`;
  });
  return (await pool(jobs, Math.max(2, availableParallelism()))).filter((d): d is string => d !== null);
}

// With all eleven, git-police's own UNCHECKED advice is always there to
// deliver, so pairs reach the paths it would hide: every police failing at
// once, or a refusal from the second of two.
const SUBSETS = [
  ['issue-police.sh', 'kubectl-police.sh'],
  ['git-police.sh', 'issue-police.sh'],
  ['taste-police.sh', 'selfmatch-police.sh'],
];

interface Merged {
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext: string };
}

function merge(outputs: string[]): Merged {
  const objects = outputs.map((raw) => {
    try {
      const v = JSON.parse(raw);
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return { systemMessage: raw };
    }
  });
  const strings = (pick: (o: any) => unknown) =>
    objects.map(pick).filter((v): v is string => typeof v === 'string');
  const system = strings((o) => o.systemMessage);
  const context = strings((o) => (typeof o.hookSpecificOutput === 'object' ? o.hookSpecificOutput?.additionalContext : undefined));
  const events = strings((o) => (typeof o.hookSpecificOutput === 'object' ? o.hookSpecificOutput?.hookEventName : undefined));
  const out: Merged = {};
  if (system.length > 0) out.systemMessage = system.join('\n');
  if (context.length > 0) out.hookSpecificOutput = { hookEventName: events[0] ?? 'PreToolUse', additionalContext: context.join('\n') };
  return out;
}

// What police-batch.sh documents it returns for these separate results.
function combine(results: Result[]): { verbatim: Result } | { merged: Merged; stderr: string } {
  const blocker = results.find(blocks);
  if (blocker) return { verbatim: blocker };
  const found = results.filter((r) => r.code !== 0 || r.stdout !== '' || r.stderr !== '');
  if (found.length === 0) return { verbatim: { code: 0, stdout: '', stderr: '' } };
  if (found.length === 1) return { verbatim: found[0]! };
  const stderr = found.map((r) => r.stderr).join('');
  const json = found.filter((r) => r.code === 0 && r.stdout !== '').map((r) => r.stdout);
  const firstFailure = found.find((r) => r.code !== 0)?.code ?? 0;
  if (json.length === 0) return { verbatim: { code: firstFailure, stdout: '', stderr } };
  if (json.length === 1) return { verbatim: { code: 0, stdout: json[0]!, stderr } };
  return { merged: merge(json), stderr };
}

function label(job: Job): string {
  return `${job.c.name} [${job.scenario.name}, ${job.bash}]`;
}

function show(r: Result): string {
  return JSON.stringify(r);
}

function oldVersusNew(o: Outcome): string[] {
  const diffs: string[] = [];
  POLICE.forEach((name, i) => {
    if (ACCEPTED_DIFFS[`${name} on ${o.c.name}`]) return;
    if (show(o.old[i]!) !== show(o.fresh[i]!)) {
      diffs.push(`${name} on ${label(o)}\n  old: ${show(o.old[i]!)}\n  new: ${show(o.fresh[i]!)}`);
    }
  });
  return diffs;
}

function batchVersusSeparate(o: Outcome, police = 'all'): string | null {
  const want = combine(o.fresh);
  if ('verbatim' in want) {
    return show(want.verbatim) === show(o.batch) ? null : `${label(o)} ${police}\n  want: ${show(want.verbatim)}\n  got:  ${show(o.batch)}`;
  }
  let got: unknown;
  try {
    got = JSON.parse(o.batch.stdout);
  } catch {
    got = o.batch.stdout;
  }
  const same = o.batch.code === 0 && o.batch.stderr === want.stderr && JSON.stringify(got) === JSON.stringify(want.merged);
  return same ? null : `${label(o)} ${police}\n  want merged: ${JSON.stringify(want.merged)} ${JSON.stringify(want.stderr)}\n  got: ${show(o.batch)}`;
}

let outcomes: Outcome[] = [];
let subsetDiffs: string[] = [];
let scratchlessDiffs: string[] = [];

async function subsets(): Promise<string[]> {
  const jobs: (() => Promise<string | null>)[] = [];
  for (const c of CORPUS) {
    for (const police of SUBSETS) {
      const job: Job = { c, scenario: SCENARIOS[0]!, bash: BASHES[0]! };
      jobs.push(async () => {
        const all = await sequence(job, NEW_HOOKS);
        const separate = police.map((name) => all[POLICE.indexOf(name)]!);
        const together = await batch(job, police);
        return batchVersusSeparate({ ...job, old: separate, fresh: separate, batch: together }, police.join('+'));
      });
    }
  }
  return (await pool(jobs, Math.max(2, availableParallelism()))).filter((d): d is string => d !== null);
}

beforeAll(async () => {
  fixture = makeFixture();
  const base = baseRef();
  baseNote = base.note;
  oldHooks = join(fixture.root, 'old', 'hooks', 'claude');
  extractTree(base.ref, join(fixture.root, 'old'));
  const jobs: Job[] = [];
  for (const c of CORPUS) {
    for (const scenario of SCENARIOS) {
      for (const bash of scenario.firstBashOnly ? BASHES.slice(0, 1) : BASHES) jobs.push({ c, scenario, bash });
    }
  }
  outcomes = await pool(
    jobs.map((job) => async () => ({
      ...job,
      old: await sequence(job, oldHooks),
      fresh: await sequence(job, NEW_HOOKS),
      batch: await batch(job),
    })),
    Math.max(2, availableParallelism()),
  );
  subsetDiffs = await subsets();
  scratchlessDiffs = await scratchless();
}, 900_000);

afterAll(() => {
  if (fixture) dropFixture(fixture);
});

describe('Bash police golden corpus', () => {
  test('police-batch.sh sits beside the police it runs, as every install copies it', () => {
    expect(POLICE.length).toBeGreaterThanOrEqual(11);
    expect(POLICE).not.toContain(BATCH);
  });

  test('every police answers the corpus as it did before this change', () => {
    if (baseNote.startsWith('HEAD')) console.warn(`police-golden: ${baseNote}; old and new are the same tree`);
    const diffs = outcomes.flatMap(oldVersusNew);
    expect(diffs.slice(0, 15)).toEqual([]);
  });

  test('police-batch.sh answers what the police answer one by one', () => {
    const diffs = outcomes.map(batchVersusSeparate).filter((d): d is string => d !== null);
    expect(diffs.slice(0, 15)).toEqual([]);
  });

  test('police-batch.sh combines a pair of police by the same rule', () => {
    expect(subsetDiffs.slice(0, 15)).toEqual([]);
  });

  test('police-batch.sh decides the same when it cannot create a scratch file', () => {
    expect(scratchlessDiffs.slice(0, 15)).toEqual([]);
  });

  test('the corpus makes every police both refuse and allow', () => {
    const first = outcomes.filter((o) => o.scenario === SCENARIOS[0] && o.bash === BASHES[0]);
    const missing: string[] = [];
    POLICE.forEach((name, i) => {
      if (!first.some((o) => blocks(o.fresh[i]!))) missing.push(`${name} never refuses`);
      if (!first.some((o) => !blocks(o.fresh[i]!))) missing.push(`${name} never allows`);
    });
    expect(missing).toEqual([]);
  });

  test('the corpus reaches the combining rule, not just the verbatim paths', () => {
    expect(outcomes.some((o) => 'merged' in combine(o.fresh))).toBe(true);
  });
});
