import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const skill = readFileSync(join(repoRoot, 'skills', 'model-routing', 'SKILL.md'), 'utf-8');
const flat = skill.replace(/\s+/g, ' ');

describe('model-routing skill', () => {
  test('declares its name and a use-when description', () => {
    expect(skill).toMatch(/^---\nname: model-routing\ndescription: >-\n {2}Use when /);
  });

  test('assigns work to the three tiers', () => {
    for (const heading of ['### Cheap worker', '### Sonnet', '### Opus']) {
      expect(skill).toContain(heading);
    }
  });

  test('requires a cheap-worker task to be specified, mechanical and checkable', () => {
    expect(flat).toContain('Fully specified.');
    expect(flat).toContain('Mechanical.');
    expect(flat).toContain('Verifiable by a deterministic check.');
  });

  test.each([
    'merging main into a branch',
    'fixing a named failing test',
    'waiting on CI',
    're-dating migrations',
    'renames',
    'triage lists',
  ])('lists the cheap-worker example: %s', (example) => {
    expect(flat).toContain(example);
  });

  test.each([
    'architecture and design',
    'security and privacy review',
    'debugging where the cause is not yet known',
    'final review of anything a cheaper tier produced',
  ])('keeps Opus for: %s', (example) => {
    expect(flat).toContain(example);
  });

  test('names the escalation triggers', () => {
    expect(flat).toContain('the worker reports a block');
    expect(flat).toContain('the deterministic check fails twice');
    expect(flat).toContain('the task turns out to need judgment');
  });

  test('states the four quality gates', () => {
    expect(flat).toContain('A deterministic check passes.');
    expect(flat).toContain('A stronger model reviews every non-trivial diff before merge.');
    expect(flat).toContain('Workers never merge to a protected branch and never touch production.');
    expect(flat).toContain('The brief is the whole spec.');
  });

  test('tells the briefer to list tools and run one command per call', () => {
    expect(flat).toContain('Allowed tools, listed explicitly');
    expect(flat).toContain('One command per Bash call.');
  });

  test('measures with the ledger, savings and ccusage rather than estimates', () => {
    expect(flat).toContain('cheap-worker savings');
    expect(flat).toContain('ledger.jsonl');
    expect(flat).toContain('ccusage');
    expect(flat).toContain('never estimates');
  });

  test('picks the worker model per job and keeps the list illustrative', () => {
    expect(flat).toContain('## Choose the model per job');
    expect(flat).toContain('cheap-worker run --model');
    expect(flat).toContain('small, fast "flash" model');
    expect(flat).toContain('larger long-context model');
    expect(flat).toContain('kimi-k3.1-pro');
    expect(flat).toContain('glm-5.3');
    expect(flat).toContain('The ids above are examples');
    expect(flat).toContain('recorded as unpriced');
    expect(flat).toContain('never counted as free');
  });

  test('routes on cost and difficulty only', () => {
    expect(flat).toContain('Route on cost and difficulty only');
    expect(flat).not.toMatch(/abliterat|uncensor|jailbreak|refus/i);
  });

  test('tells the dispatcher a worker gets the same rules, no fewer', () => {
    expect(flat).toContain('same house rules as the main agent, no fewer');
    expect(flat).toContain('Cheap must not mean unruly');
    expect(flat).toContain('`@`-import of every file in your agentkit rules directory');
    expect(flat).toContain('CHEAP_WORKER_MACHINE_RULES');
  });

  test('tells dispatchers to pass env through --env, not as a command prefix', () => {
    expect(flat).toContain('Environment through `--env`, never as a prefix.');
    expect(flat).toContain('`KEY=VAL tool ...` does not match an allowed-tools pattern');
    expect(flat).toContain('cheap-worker run --env KEY=VAL');
  });

  test('every command the skill names exists as a tool', () => {
    const tool = join(repoRoot, 'tools', 'cheap-worker');
    expect(statSync(tool).mode & 0o111).not.toBe(0);
    for (const sub of ['run', 'savings', 'claude', 'init']) {
      expect(readFileSync(tool, 'utf-8')).toContain(`${sub})`);
    }
  });

  test('contains no machine-specific hostnames, paths or secret-store locations', () => {
    const shipped = [
      skill,
      readFileSync(join(repoRoot, 'tools', 'cheap-worker'), 'utf-8'),
    ].join('\n');
    for (const leak of [
      '/home/eda',
      'openscale',
      'OpenScale',
      'secrets/ai',
      '10.10.0.27',
      '.claude-os',
      'claude-os',
      'os-task',
      'developerinlondon',
      'wizardsupreme',
      '11F993',
      '@gmail',
    ]) {
      expect(shipped, leak).not.toContain(leak);
    }
  });

  test('the plugin mirror carries the skill and the tool', () => {
    const plugin = join(repoRoot, 'plugins-cc', 'agentkit');
    expect(readFileSync(join(plugin, 'skills', 'model-routing', 'SKILL.md'), 'utf-8')).toBe(skill);
    expect(existsSync(join(plugin, 'tools', 'cheap-worker'))).toBe(true);
  });
});
