import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const repoRoot = dirname(dirname(import.meta.dir));
const skill = readFileSync(join(repoRoot, 'skills', 'model-routing', 'SKILL.md'), 'utf-8');
const flat = skill.replace(/\s+/g, ' ');

// The identifiers that must never ship are held as "<length>:<sha256 of the lowercased text>" so
// this file does not itself contain them. Every window of each listed length is hashed.
const DENIED = [
  '10:793b4b012f07db4a702f6146e1aca208e48ecdb6025743ee957422b88b28da3e',
  '10:00af0508aadbe2d7c41ad9100dbf2e4d9cb62bc3dbf8ed43a251d08f31b97666',
  '9:a6fb33a431265354732b18370642730c1ebf44c8595eb84c13d24af6735457b9',
  '9:f595c3459daf7e5453d8da3923ab8ea853a6486f7db2f814c70abd0805f6619b',
  '7:0ca73985d36e8c5081c611a182484f3bc7cdcf1a76658a924af3d573bdafb331',
  '13:c3f4b4fad4b62b9d3f67900f3ba8ac70325da613f691f7d610e41761e2537dd6',
  '6:c851dee82d7925654e82d6b1e3b45e226d3b3ba3ff864be729bb0914e066c896',
  '9:1648663e4cb859711e361bf73210c92a4265acaf029830548c19cc7df5ce36cf',
];
const PROBE = ['21:72ba438213943acb61f5075380ec174051f272cf5af678748e1456f11df479c7'];

function leaks(text: string, denied: string[]): string[] {
  const lowered = text.toLowerCase();
  const wanted = new Set(denied.map((entry) => entry.split(':')[1]));
  const lengths = [...new Set(denied.map((entry) => Number(entry.split(':')[0])))];
  const found: string[] = [];
  for (const length of lengths) {
    for (let i = 0; i + length <= lowered.length; i++) {
      const hash = createHash('sha256').update(lowered.slice(i, i + length)).digest('hex');
      if (wanted.has(hash)) found.push(`${length}:${hash.slice(0, 8)}@${i}`);
    }
  }
  return found;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]
  );
}

const shipped = [
  ...filesUnder(join(repoRoot, 'skills', 'model-routing')),
  ...filesUnder(join(repoRoot, 'tests', 'model-routing')),
  join(repoRoot, 'tools', 'cheap-worker'),
];

describe('model-routing skill', () => {
  test('declares its name and a use-when description', () => {
    expect(skill).toMatch(/^---\nname: model-routing\ndescription: >-\n {2}Use when /);
  });

  test('assigns work to the three tiers', () => {
    for (const heading of ['### Cheap worker', '### Sonnet', '### Opus']) {
      expect(skill).toContain(heading);
    }
  });

  test('requires a cheap-worker task to be specified, mechanical, checkable and safe to send', () => {
    expect(flat).toContain('Fully specified.');
    expect(flat).toContain('Mechanical.');
    expect(flat).toContain('Verifiable by a deterministic check.');
    expect(flat).toContain('Safe to send out.');
    expect(flat).toContain('may be sent to the worker\'s provider');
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
    'merges to a protected branch or touches production',
  ])('keeps Opus for: %s', (example) => {
    expect(flat).toContain(example);
  });

  test('names the escalation triggers', () => {
    expect(flat).toContain('the worker reports a block');
    expect(flat).toContain('the deterministic check fails twice');
    expect(flat).toContain('the task turns out to need judgment');
    expect(flat).toContain('## Escalate, do not retry at the same tier');
  });

  test('states the four quality gates', () => {
    expect(flat).toContain('A deterministic check passes, and you ran it.');
    expect(flat).toContain('A stronger model reviews every non-trivial diff before merge.');
    expect(flat).toContain('Workers never merge to a protected branch and never touch production.');
    expect(flat).toContain('The brief is the whole spec.');
  });

  test('gives one review rule: Sonnet on feature branches, Opus for protected branches and production', () => {
    expect(flat).toContain('Sonnet may review work on a feature branch');
    expect(flat).toContain('Opus reviews anything that merges to a protected branch or touches production');
  });

  test('never treats a diff that edits tests or assertions as trivial', () => {
    expect(flat).toContain('Any diff that touches tests or assertions is never trivial.');
    expect(flat).toContain('The dispatcher runs the test suite, CI or type check itself');
  });

  test('names server-side branch protection as the real guard and narrows the tool examples', () => {
    expect(flat).toContain('server-side branch protection and required checks are the real guard');
    expect(flat).toContain('`Bash(git push origin feat/*),Read,Edit`, not `Bash(git:*)`');
    expect(skill).not.toMatch(/'Bash\(git:\*\)/);
  });

  test('tells the briefer to list tools and run one command per call', () => {
    expect(flat).toContain('Allowed tools, listed explicitly and narrowly');
    expect(flat).toContain('One command per Bash call.');
  });

  test('tells dispatchers to pass env through --env, not as a command prefix, and not for secrets', () => {
    expect(flat).toContain('Environment through `--env`, never as a prefix.');
    expect(flat).toContain('`KEY=VAL tool ...` does not match an allowed-tools pattern');
    expect(flat).toContain('cheap-worker run --env KEY=VAL');
    expect(flat).toContain('proxy variables (`HTTPS_PROXY` and kin, in either case)');
    expect(flat).toContain('TLS-trust variables');
    expect(flat).toContain('`--env` is not for secrets');
    expect(flat).toContain('visible in `ps`');
  });

  test('states what the tool does with the key and its known limits', () => {
    expect(flat).toContain('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1');
    expect(flat).toContain('2.1.339');
    expect(flat).toContain('The worker still inherits the rest of the dispatcher\'s environment');
    expect(flat).toContain('own spend cap');
    expect(flat).toContain('`apiKeyHelper`');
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
    expect(flat).not.toMatch(/abliterat|uncensor|jailbreak|refusal|declin/i);
  });

  test('tells the dispatcher a worker gets the same rules, no fewer, and needs guard hooks', () => {
    expect(flat).toContain('same house rules as the main agent, no fewer');
    expect(flat).toContain('Cheap must not mean unruly');
    expect(flat).toContain('`@`-import of every file in your agentkit rules directory');
    expect(flat).toContain('CHEAP_WORKER_MACHINE_RULES');
    expect(flat).toContain('refuses to start when the worker\'s config directory has no `PreToolUse` hooks');
    expect(flat).toContain('CHEAP_WORKER_ALLOW_NO_HOOKS=1');
  });

  test('measures with the ledger, savings and ccusage rather than estimates', () => {
    expect(flat).toContain('cheap-worker savings');
    expect(flat).toContain('ledger.jsonl');
    expect(flat).toContain('ccusage');
    expect(flat).toContain('never estimates');
    expect(flat).toContain('`failed_worker_usd` on its own');
    expect(flat).toContain('cheap-worker prune 14');
    expect(flat).toContain('Claude Sonnet 5.5 list prices');
  });

  test('every command the skill names exists as a tool', () => {
    const toolPath = join(repoRoot, 'tools', 'cheap-worker');
    expect(statSync(toolPath).mode & 0o111).not.toBe(0);
    const body = readFileSync(toolPath, 'utf-8');
    for (const sub of ['run', 'savings', 'claude', 'init', 'prune']) {
      expect(body).toContain(`${sub}) cmd_`);
    }
  });

  test('the plugin mirror carries the skill and the tool in the routing kit plugin', () => {
    const plugin = join(repoRoot, 'plugins-cc', 'agentkit-routing');
    expect(readFileSync(join(plugin, 'skills', 'model-routing', 'SKILL.md'), 'utf-8')).toBe(skill);
    expect(readFileSync(join(plugin, 'tools', 'cheap-worker'), 'utf-8')).toBe(
      readFileSync(join(repoRoot, 'tools', 'cheap-worker'), 'utf-8'),
    );
    expect(existsSync(join(repoRoot, 'plugins-cc', 'agentkit', 'tools', 'cheap-worker'))).toBe(false);
  });
});

describe('private identifiers stay out of the shipped files', () => {
  test('the scanner finds a planted identifier, in any case, inside longer text', () => {
    expect(leaks('x CANARY-identifier-XYZ y', PROBE).length).toBe(1);
    expect(leaks('nothing to see', PROBE)).toEqual([]);
  });

  test.each(shipped.map((path) => [path.slice(repoRoot.length + 1), path]))(
    'no denied identifier appears in %s',
    (_name, path) => {
      expect(leaks(readFileSync(path, 'utf-8'), DENIED)).toEqual([]);
    },
  );
});
