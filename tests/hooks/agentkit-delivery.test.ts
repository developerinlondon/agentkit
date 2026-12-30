import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const tool = join(import.meta.dir, '../../tools/agentkit-delivery');
const steps = ['claimed', 'implemented', 'tested', 'deployed', 'verified', 'review', 'custom']
  .map((kind) => ({ kind }));
const at = (time: string) => `2026-12-30T${time}Z`;
const advance = (index: number, time: string) => ({
  op: 'advance', index, round: 1, at: at(time), evidence: 'PRIVATE-EVIDENCE',
});
const configure = { ...advance(0, '12:00:10'), op: 'configure' };

function show(history: ReturnType<typeof advance>[]) {
  return {
    item: {
      id: 'item_123', key: 'AK-4', created_at: at('12:00:00'),
      review_flow: { round: 1, template: { steps }, history },
    },
  };
}

function run(input: unknown, ...args: string[]) {
  const result = spawnSync(tool, args, { input: JSON.stringify(input), encoding: 'utf8' });
  expect(result.error).toBeUndefined();
  expect(result.stdout + result.stderr).not.toContain('PRIVATE-EVIDENCE');
  return result;
}

test('one compact PEG payload measures observed advances without inferring a claim from configure', () => {
  const result = run(show([
    configure, advance(1, '12:02:00'), advance(2, '12:02:30'),
    advance(3, '12:02:50'), advance(4, '12:03:00'),
  ]));
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(result.stdout)).toEqual({
    action: 'progress', id: 'item_123', summary: 'Delivery timing',
    note: 'AK-4 created→implemented 120s | implemented→tested 30s | tested→deployed 20s | deployed→verified 10s | created→verified 180s',
  });
});

test('link only current-round milestones and floor elapsed intervals independently of the total', () => {
  const result = run(show([
    { ...advance(2, '12:00:01'), round: 0 },
    configure, advance(1, '12:02:00.100'), advance(4, '12:03:00'),
    advance(5, '12:04:00'), advance(6, '12:05:00'),
  ]), '--requested-at', at('11:59:59.900'));
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).note).toBe(
    'AK-4 requested→implemented 120s | implemented→verified 59s | requested→verified 180s',
  );
});

test('a missing jq reports the dependency before trying to parse the item', () => {
  const result = spawnSync('/bin/bash', [tool], {
    env: { PATH: '/nonexistent' }, input: '{}', encoding: 'utf8',
  });
  expect(result.status).toBe(127);
  expect(result.stderr).toContain('jq is required');
  expect(result.stdout).toBe('');
});

test('refuse incomplete or invalid records without emitting a progress payload', () => {
  const valid = show([advance(1, '12:02:00'), advance(4, '12:03:00')]);
  const cases: [unknown, ...string[]][] = [
    [{}],
    [show([configure, advance(5, '12:04:00')])],
    [show([advance(1, '12:02:00'), advance(4, 'invalid')])],
    [show([advance(1, '12:02:00'), advance(4, '12:01:59')])],
    [{ item: { ...valid.item, created_at: 'invalid' } }],
    [valid, '--requested-at', 'invalid'],
  ];
  for (const [input, ...args] of cases) {
    const result = run(input, ...args);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
  }
});
