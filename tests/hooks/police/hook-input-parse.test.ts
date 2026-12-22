import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { CORPUS } from './corpus.ts';
import { dropFixture, type Fixture, makeFixture, repoRoot } from './harness.ts';
import { baseRef, bashes, extractTree, runScript } from './run.ts';

// hook-input.sh answers every accessor from one jq pass now, and the police
// try agentkit_input before `X=$(agentkit_x)`. Both must hand a police the
// bytes, the status and the warnings the per-field jq calls did, including
// what no police output reveals: trailing newlines, a value that is not a
// string, a NUL, a second JSON document, a missing jq.
const FIELDS = 'tool_name command workdir session_id file_path edit_text';

const HEX = `od -An -tx1 | tr -d ' \\n'`;
const RAW = `source "$1/hook-input.sh"; agentkit_slurp_input
for f in ${FIELDS}; do printf '%s %s\\n' "$f" "$({ "agentkit_$f"; printf ':%s' "$?"; } | ${HEX})"; done
printf 'family %s\\n' "$({ agentkit_tool_family; printf ':%s' "$?"; } | ${HEX})"`;
const SUBSTITUTED = `source "$1/hook-input.sh"; agentkit_slurp_input
for f in ${FIELDS}; do v=$("agentkit_$f"); s=$?; printf '%s %s\\n' "$f" "$(printf '%s:%s' "$v" "$s" | ${HEX})"; done
v=$(agentkit_tool_family); s=$?; printf 'family %s\\n' "$(printf '%s:%s' "$v" "$s" | ${HEX})"`;
const INPUT = `source "$1/hook-input.sh"; agentkit_slurp_input
for f in ${FIELDS}; do if agentkit_input "$f"; then v=$AGENTKIT_INPUT; s=0; else v=$("agentkit_$f"); s=$?; fi; printf '%s %s\\n' "$f" "$(printf '%s:%s' "$v" "$s" | ${HEX})"; done
agentkit_input tool_family; s=$?; printf 'family %s\\n' "$(printf '%s:%s' "$AGENTKIT_INPUT" "$s" | ${HEX})"`;

const EXTRA = [
  '{"tool_input":{"command":"a\\n\\n"}}',
  '{"tool_input":{"command":"\\n"}}',
  '{"tool_input":{"command":""}}',
  '{"tool_input":{"command":null},"session_id":null}',
  '{"tool_input":{"command":42}}',
  '{"tool_input":{"command":{"x":1}}}',
  '{"tool_input":{"command":"x","cwd":"/a","workdir":"/b"},"cwd":"/c"}',
  '{"tool_name":"Write","tool_input":{"file_path":"/f","content":"c\\n"}}',
  '{"toolName":"edit_file","toolInput":{"filePath":"/f","newString":"n"},"sessionId":"s"}',
  '{"tool_input":{"command":"tab\\tand \\u00e9 and \\u2028 end"}}',
  '  {"tool_name":"Bash"}  \n',
  '{"tool_input":{"command":"a"}}\n{"tool_input":{"command":"b"}}',
  '{"tool_input":5}',
  '[]',
  '"str"',
  'null',
  '{} trailing',
  '{"tool_input":{"command":"\\ud800"}}',
];

const PAYLOADS = [...CORPUS.filter((c) => c.raw !== undefined).map((c) => c.raw!), ...EXTRA];

let fixture: Fixture;
let oldLib: string;
const newLib = join(repoRoot, 'hooks', 'claude', 'lib');

async function probe(bash: string, script: string, lib: string, input: string, path: string): Promise<string> {
  const env = { PATH: path, HOME: fixture.root, LANG: 'C' };
  const r = await runScript(bash, ['-c', script, 'probe', lib], input, fixture.root, env);
  return `${r.code}\n${r.stdout}${r.stderr.replaceAll(lib, '<LIB>')}`;
}

beforeAll(() => {
  fixture = makeFixture();
  extractTree(baseRef().ref, join(fixture.root, 'old'));
  oldLib = join(fixture.root, 'old', 'hooks', 'claude', 'lib');
}, 120_000);

afterAll(() => {
  if (fixture) dropFixture(fixture);
});

describe('hook-input.sh accessors after one parse', () => {
  for (const [label, jqPath] of [['with jq', () => process.env.PATH ?? ''], ['without jq', () => fixture.noJq]] as const) {
    test(`print and return what the per-field jq calls did, ${label}`, async () => {
      const diffs: string[] = [];
      for (const bash of bashes()) {
        for (const input of PAYLOADS) {
          const path = jqPath();
          const before = await probe(bash, RAW, oldLib, input, path);
          const after = await probe(bash, RAW, newLib, input, path);
          if (before !== after) diffs.push(`raw ${bash} ${JSON.stringify(input)}\n${before}\n---\n${after}`);
          const substituted = await probe(bash, SUBSTITUTED, oldLib, input, path);
          const viaInput = await probe(bash, INPUT, newLib, input, path);
          if (substituted !== viaInput) diffs.push(`agentkit_input ${bash} ${JSON.stringify(input)}\n${substituted}\n---\n${viaInput}`);
        }
      }
      expect(diffs.slice(0, 10)).toEqual([]);
    }, 300_000);
  }
});
