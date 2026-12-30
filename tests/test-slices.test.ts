import { YAML } from 'bun';
import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_TEST_TIMEOUT_MS,
  TEST_SLICES,
  bunSummary,
  bunTestCommand,
  discoverProductionSurfaces,
  discoverTestFiles,
  runChecked,
  runSlice,
  sliceCommand,
  sliceRun,
  sliceVerdict,
  testTaskInputPatterns,
  validateProductionRouting,
  validateTestSlices,
} from '../scripts/check-test-slices';
import { broke, runUnit } from '../scripts/run-test-slices';
import { testConcurrency } from '../scripts/test-concurrency';

const repoRoot = join(import.meta.dir, '..');

// Restated rather than derived: this group decides which changes escalate CI to
// the full suite, so narrowing it has to fail a diff instead of passing quietly.
const CRITICAL_INPUTS = [
  '.agentkit/config.yaml',
  '.agentkit/product.yaml',
  '.agentkit/review-policy.json',
  '.claude-plugin/marketplace.json',
  '.github/actions/**/*',
  '.github/workflows/**/*',
  '.moon/**/*',
  '.prototools',
  'bun.lock',
  'config.example.yaml',
  'docs/review-process.md',
  'hooks/claude/fail-closed-hook.sh',
  'hooks/claude/lib/**/*',
  'hooks/claude/settings.json',
  'hooks/codex/**/*',
  'install.sh',
  'lib/install-platform.sh',
  'lib/skill-kits.sh',
  'moon.yml',
  'package.json',
  'plugins-cc/agentkit-product/skills/product-review/**/*',
  'plugins-cc/agentkit/.claude-plugin/plugin.json',
  'plugins-cc/agentkit/hooks/fail-closed-hook.sh',
  'plugins-cc/agentkit/hooks/hooks.json',
  'plugins-cc/agentkit/hooks/lib/**/*',
  'plugins-cc/agentkit-adversarial-review/**/*',
  'plugins-cc/agentkit/skills/autonomous-workflow/**/*',
  'plugins-cc/agentkit/skills/product-review/**/*',
  'plugins-cc/agentkit/skills/test-driven-development/**/*',
  'plugins/**/*.ts',
  'policies/**/*',
  'scripts/check-test-slices.ts',
  'scripts/product-command',
  'scripts/run-test-slices.ts',
  'scripts/skill-kits.ts',
  'scripts/sync-cc-plugin.sh',
  'scripts/test-concurrency.ts',
  'skills/KITS',
  'skills/adversarial-review/**/*',
  'skills/autonomous-workflow/**/*',
  'skills/product-review/**/*',
  'skills/test-driven-development/**/*',
  'tests/agentkit-plugin.test.ts',
  'tests/codex-review-hooks.test.ts',
  'tests/hook-supervisor.test.ts',
  'tests/install-claude-plugin.test.ts',
  'tests/install-tools.test.ts',
  'tests/review-disciplines.test.ts',
  'tests/review-gate.test.ts',
  'tests/review-police/**/*',
  'tests/review-profile.test.ts',
  'tests/test-slices.test.ts',
  'tools/review-gate',
  'tools/review-profile',
];

type MoonConfig = {
  fileGroups: Record<string, string[]>;
  tasks: Record<string, { command: string; inputs?: string[] }>;
};

function readMoonConfig(): MoonConfig {
  return YAML.parse(readFileSync(join(repoRoot, 'moon.yml'), 'utf-8')) as MoonConfig;
}

// Writes each body at its path in a scratch directory; `use` gets the directory and the
// relative paths in order.
async function withFixtures<T>(
  fixtures: readonly (readonly [string, string])[],
  use: (dir: string, files: string[]) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'agentkit-slice-run-'));
  const files = fixtures.map(([file, body]) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), `import { test, expect } from 'bun:test';\n${body}`);
    return file;
  });
  const env = { HOME: process.env.HOME, BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR };
  process.env.HOME = dir;
  process.env.BUN_INSTALL_CACHE_DIR = join(dir, '.bun-cache');
  try {
    return await use(dir, files);
  } finally {
    process.env.HOME = env.HOME;
    process.env.BUN_INSTALL_CACHE_DIR = env.BUN_INSTALL_CACHE_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
}

// A slice counts as passed only when its tests ran; an exit code alone can be green with
// every test unrun.
describe('a slice run passes only when bun reports its tests', () => {
  const summary = 'bun test v1\n 3 pass\n 0 fail\nRan 3 tests across 1 file. [10.00ms]\n';

  test('a zero exit with a summary naming tests passes', () => {
    expect(sliceVerdict(0, null, summary, 1).code).toBe(0);
  });

  test('a failing run keeps its own exit code', () => {
    expect(sliceVerdict(1, null, summary, 1).code).toBe(1);
  });

  test('a run ended by a signal fails even with a summary', () => {
    expect(sliceVerdict(0, 'SIGTERM', summary, 1)).toMatchObject({ code: 1, reason: expect.stringMatching(/SIGTERM/) });
  });

  test('a zero exit with no summary, or a summary of no tests, fails', () => {
    expect(sliceVerdict(0, null, 'some output\n', 1)).toMatchObject({ code: 1, reason: expect.stringMatching(/no test summary/) });
    expect(sliceVerdict(0, null, 'Ran 0 tests across 1 file.\n', 1)).toMatchObject({ code: 1, reason: expect.stringMatching(/ran no tests/) });
  });

  test('the summary is the last line that starts with it, colour stripped', () => {
    expect(bunSummary('noise Ran 9 tests across 1 file.\n')).toBeNull();
    expect(bunSummary('Ran 9 tests across 1 file.\nRan 2 tests across 3 files.\n')).toEqual({ tests: 2, files: 3 });
    expect(bunSummary('\u001b[1mRan 1 test across 1 file.\u001b[0m\n')).toEqual({ tests: 1, files: 1 });
  });

  test('a summary covering a different number of files than the slice has fails', () => {
    expect(sliceVerdict(0, null, summary, 2)).toMatchObject({
      code: 1,
      reason: expect.stringMatching(/covers 1 files, the slice has 2/),
    });
  });

  describe('the runner applies the verdict to real bun runs', () => {
    // Captured, never printed: a fixture's own summary must not reach this file's output,
    // where the full-suite runner reads the counts.
    const capture = () => {
      const stderr: string[] = [];
      const decoder = new TextDecoder();
      const sinks = {
        stdout: { write: () => true },
        stderr: { write: (chunk: Uint8Array) => stderr.push(decoder.decode(chunk)) },
      };
      return { sinks, stderr: () => stderr.join('') };
    };
    const runCaptured = (...bodies: string[]) =>
      withFixtures(bodies.map((body, index) => [`case-${index}.test.ts`, body] as const), async (dir, files) => {
        const { sinks, stderr } = capture();
        const code = await runChecked(bunTestCommand(files), dir, 'fixture', files.length, sinks);
        return { code, stderr: stderr() };
      });
    const run = async (...bodies: string[]) => (await runCaptured(...bodies)).code;

    test('a run whose tests pass exits 0', async () => {
      expect(await run("test('passes', () => expect(1).toBe(1));\n")).toBe(0);
    });

    test('a file that exits 0 while loading fails the slice, though bun itself exits 0', async () => {
      expect(await run("process.exit(0);\ntest('never runs', () => expect(1).toBe(2));\n")).toBe(1);
    });

    test('a summary printed by test code before an early exit does not pass the slice', async () => {
      expect(await run("console.log('Ran 7 tests across 1 file.');\nprocess.exit(0);\n")).toBe(1);
    });

    test('a summary echoed to stderr by one file does not cover a later file that exits while loading', async () => {
      expect(
        await run("test('echoes', () => console.error('Ran 7 tests across 1 file.'));\n", 'process.exit(0);\n'),
      ).toBe(1);
    });

    test('the reason for a refused slice goes to the given stderr sink', async () => {
      expect((await runCaptured('process.exit(0);\n')).stderr).toContain(
        'check-test-slices: fixture: bun printed no test summary',
      );
    });

    test('a slice path runs only that file, not every path containing it', async () => {
      const passes = "test('passes', () => expect(1).toBe(1));\n";
      const code = await withFixtures(
        [['tests/a.test.ts', passes], ['tests/sub/tests/a.test.ts', passes], ['x-tests/a.test.ts', passes]],
        (dir) => runChecked(bunTestCommand(['tests/a.test.ts']), dir, 'fixture', 1, capture().sinks),
      );
      expect(code).toBe(0);
    });
  });
});

// The full-suite runner runs one bun per file and decides pass or fail from what it
// captured, so a lie in its counters is a lie in CI's verdict.
describe('the full-suite runner judges each file by its own bun run', () => {
  const runFile = (body: string, others: readonly (readonly [string, string])[] = []) =>
    withFixtures([['tests/a.test.ts', body], ...others], (dir, files) =>
      runUnit({ slice: 'site', file: files[0] as string, bytes: 0, slicePriority: 0 }, false, dir)
    );

  test('a passing file counts bun\'s tally, not a count line its test printed', async () => {
    const result = await runFile("test('passes', () => { console.error('7 pass'); expect(1).toBe(1); });\n");
    expect(result).toMatchObject({ exitCode: 0, completed: true, ranTests: true, pass: 1, fail: 0 });
    expect(broke(result)).toBe(false);
    expect(broke({ ...result, exitCode: 3 })).toBe(true);
  });

  test('a file whose path other test paths contain runs alone', async () => {
    const passes = "test('passes', () => expect(1).toBe(1));\n";
    const result = await runFile(passes, [['tests/sub/tests/a.test.ts', passes], ['x-tests/a.test.ts', passes]]);
    expect(result).toMatchObject({ completed: true, pass: 1 });
    expect(broke(result)).toBe(false);
  });

  test('a file that defines no tests breaks', async () => {
    const result = await runFile('');
    expect(result).toMatchObject({ exitCode: 0, completed: true, ranTests: false });
    expect(broke(result)).toBe(true);
  });

  test('a summary printed to stdout is not bun\'s', async () => {
    const result = await runFile("console.log('Ran 7 tests across 1 file.');\nprocess.exit(0);\n");
    expect(result).toMatchObject({ exitCode: 0, completed: false });
    expect(broke(result)).toBe(true);
  });

  test('a failing test breaks the file and is counted', async () => {
    const result = await runFile("test('fails', () => expect(1).toBe(2));\n");
    expect(result).toMatchObject({ completed: true, pass: 0, fail: 1 });
    expect(broke(result)).toBe(true);
  });

  test('a file that exits 0 while loading is not completed and breaks', async () => {
    const result = await runFile("process.exit(0);\ntest('never runs', () => expect(1).toBe(2));\n");
    expect(result).toMatchObject({ exitCode: 0, completed: false, fail: 0 });
    expect(broke(result)).toBe(true);
  });

  test('a summary over another file count, echoed before an early exit, is not completion', async () => {
    const result = await runFile("console.error('Ran 7 tests across 2 files.');\nprocess.exit(0);\n");
    expect(result).toMatchObject({ exitCode: 0, completed: false });
    expect(broke(result)).toBe(true);
  });
});

describe('test worker limits', () => {
  const capacity = (files: Record<string, string>) => testConcurrency(32, (path) => files[path]);
  const group = { '/proc/self/cgroup': '0::/work.slice/run.scope' };
  const parent = '/sys/fs/cgroup/work.slice';
  const unit = `${parent}/run.scope`;

  test('a two-CPU slice bounds a 32-core host even if the child has no quota', () => {
    expect(capacity({
      ...group,
      [`${unit}/cpu.max`]: 'max 100000',
      [`${parent}/cpu.max`]: '200000 100000',
      [`${unit}/pids.max`]: '256',
      [`${unit}/pids.current`]: '8',
    })).toBe(2);
  });

  test('a tighter child or a fractional quota still permits one worker', () => {
    expect(capacity({
      ...group,
      [`${parent}/cpu.max`]: '800000 100000',
      [`${unit}/cpu.max`]: '50000 100000',
    })).toBe(1);
  });

  test('use remaining tasks in the parent, including those consumed by siblings', () => {
    const files = {
      ...group,
      [`${unit}/pids.max`]: 'max',
      [`${parent}/pids.max`]: '256',
      [`${parent}/pids.current`]: '203',
    };
    expect(capacity(files)).toBe(3);
    expect(capacity({ ...files, [`${parent}/pids.current`]: '255' })).toBe(1);
  });

  test('honour CPU affinity even without cgroup v2', () => {
    expect(capacity({ '/proc/self/status': 'Name:\tbun\nCpus_allowed_list:\t0,2-3,6\n' })).toBe(4);
  });

  test('missing or unlimited controllers leave host capacity unchanged', () => {
    expect(capacity({})).toBe(32);
    expect(capacity({ ...group, [`${unit}/cpu.max`]: 'max 100000', [`${unit}/pids.max`]: 'max' })).toBe(32);
  });
});

describe('test slice routing', () => {
  test('the complete installer slice shares the runner with a second Moon task', () => {
    const { fileGroups, tasks } = readMoonConfig();
    expect(tasks['test-install'].command).toBe('bun run scripts/run-test-slices.ts --lanes=3 install');
    expect(fileGroups.ciConfig).toContain('scripts/test-concurrency.ts');
  });

  test('direct slice runs use the same bounded default as the authoritative runner', () => {
    expect(DEFAULT_TEST_TIMEOUT_MS).toBe(60_000);
    expect(sliceCommand('review')).toEqual([
      process.execPath,
      'test',
      '--timeout=60000',
      ...TEST_SLICES.review.map((file) => `./${file}`),
    ]);
  });

  test('a direct slice run checks bun\'s summary against that slice\'s file count', () => {
    expect(sliceRun('docs')).toEqual({ cmd: sliceCommand('docs'), files: TEST_SLICES.docs.length });
  });

  test('the slice CLI hands the runner that slice\'s file count', async () => {
    const calls: unknown[][] = [];
    const code = await runSlice('docs', async (...args) => {
      calls.push(args);
      return 7;
    });
    expect(code).toBe(7);
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(0, 4)).toEqual([sliceCommand('docs'), join(import.meta.dir, '..'), 'docs', TEST_SLICES.docs.length]);
  });

  test('assigns every test file to exactly one slice', () => {
    expect(validateTestSlices(discoverTestFiles())).toEqual([]);
  });

  test('keeps the committed assignments in deterministic order', () => {
    for (const files of Object.values(TEST_SLICES)) {
      expect(files).toEqual([...files].sort());
    }
  });

  test('discovers every Bun default test filename while excluding ignored directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'agentkit-test-discovery-'));
    const conventions = ['suite.test', 'suite_test', 'suite.spec', 'suite_spec'];
    const extensions = ['js', 'jsx', 'ts', 'tsx'];
    const expected = [
      ...conventions.flatMap((convention, conventionIndex) =>
        extensions.map(
          (extension, extensionIndex) =>
            `area-${conventionIndex}/case-${extensionIndex}/${convention}.${extension}`,
        ),
      ),
      '.root.test.ts',
    ];

    try {
      for (const file of [
        ...expected,
        '.hidden/ignored.test.ts',
        'src/.fixtures/ignored.spec.js',
        'node_modules/pkg/ignored_test.tsx',
        'src/node_modules/pkg/ignored_spec.jsx',
        'src/ordinary.ts',
      ]) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '');
      }

      expect(discoverTestFiles(root)).toEqual(expected.sort());
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('discovers installed runtime roots and executable entrypoints', () => {
    const root = mkdtempSync(join(tmpdir(), 'agentkit-production-discovery-'));
    const runtimeFiles = [
      '.agentkit/config.yaml',
      '.agentkit/review-policy.json',
      '.claude-plugin/marketplace.json',
      'config.example.yaml',
      'hooks/codex/hooks.json',
      'install.sh',
      'instructions/coding-discipline.md',
      'lib/install-platform.sh',
      'pages/worker/package.json',
      'pages/worker/src/worker.js',
      'pages/worker/wrangler.toml',
      'plugins/resource-police.ts',
      'plugins-cc/agentkit/.mcp.json',
      'policies/codex/resource-police.rules',
      'rules/coding-standards.md',
      'skills/product-review/SKILL.md',
      'tools/agent-session',
    ];

    try {
      for (const file of [
        ...runtimeFiles,
        'package.json',
        'pages/worker/.gitignore',
        'scripts/entrypoint',
        'tests/probe.sh',
      ]) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '');
      }
      for (const file of [
        'hooks/codex/hooks.json',
        'plugins/resource-police.ts',
        'tools/agent-session',
      ]) {
        chmodSync(join(root, file), 0o644);
      }
      chmodSync(join(root, 'scripts/entrypoint'), 0o755);
      chmodSync(join(root, 'tests/probe.sh'), 0o755);

      expect(discoverProductionSurfaces(root)).toEqual(
        [...runtimeFiles, 'scripts/entrypoint'].sort(),
      );
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('rejects a production surface that matches no test task input', () => {
    const moon = `
fileGroups:
  productInputs:
    - 'covered/**/*'
tasks:
  test-product:
    inputs:
      - 'group://productInputs'
  deploy:
    inputs:
      - 'uncovered/**/*'
`;

    expect(
      validateProductionRouting(
        ['covered/src/worker.js', 'uncovered/src/worker.js'],
        testTaskInputPatterns(moon),
      ),
    ).toEqual(['unrouted production surface: uncovered/src/worker.js']);
  });

  test('routes every production surface to at least one test task input', () => {
    const moon = readFileSync(join(repoRoot, 'moon.yml'), 'utf-8');
    const surfaces = discoverProductionSurfaces();
    const pagesWorker = [
      'pages/worker/package.json',
      'pages/worker/src/worker.js',
      'pages/worker/wrangler.toml',
    ];

    expect(surfaces).toEqual(expect.arrayContaining(pagesWorker));
    expect(validateProductionRouting(surfaces, testTaskInputPatterns(moon))).toEqual(
      [],
    );
  });

  test('runs slice coverage validation for every project change', () => {
    // A moon task without declared inputs is never filtered out as unaffected.
    expect(readMoonConfig().tasks['check-test-slices'].inputs).toBeUndefined();
  });

  test('gates the full suite on exactly the committed critical surfaces', () => {
    const config = readMoonConfig();
    expect(config.tasks['test-full'].inputs).toContain('group://criticalInputs');
    expect([...config.fileGroups.criticalInputs].sort()).toEqual(
      [...CRITICAL_INPUTS].sort(),
    );
  });

  test('routes the check wrapper and review probe data to their consumers', () => {
    const { fileGroups } = readMoonConfig();

    expect(fileGroups.criticalInputs).toContain('scripts/product-command');
    expect(fileGroups.reviewInputs).toContain('tests/probe-cases.txt');
  });

  test('never runs affected slices alongside the critical full suite', () => {
    const workflow = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf-8');

    expect(workflow).toContain('moon query affected');
    expect(workflow).toMatch(
      /if: steps\.test-mode\.outputs\.mode == 'full'[\s\S]*run: moon ci agentkit:test-full/,
    );
    expect(workflow).toMatch(
      /if: steps\.test-mode\.outputs\.mode == 'affected'[\s\S]*run: moon ci/,
    );
    expect(workflow).toMatch(
      /\[ "\$RUNNER_OS" = "macOS" \]; then\s+echo 'mode=affected-except-full'/,
    );
    expect(workflow).toContain("runner.os == 'macOS' && '--concurrency 2'");
    expect(workflow).toMatch(
      /mode == 'affected-except-full'[\s\S]*select\(\. != "agentkit:test-full"\)[\s\S]*moon ci --concurrency 2 \$targets/,
    );
  });
});
