import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Overridable so the harness can be mutation-tested against a copy of itself:
// it refuses to rewrite the script it is currently executing.
const MUTATE = process.env.AGENTKIT_MUTATE ?? join(import.meta.dir, '..', '..', 'scripts', 'mutate');

let root: string;
let target: string;
let scratchRoot: string;

const SOURCE = ['export const LIMIT = 10;', 'export const NAME = "agentkit";', ''].join('\n');

function mutate(args: string[], testCommand: string): ReturnType<typeof spawnSync> {
  return spawnSync('bash', [MUTATE, '--file', target, ...args, '--test', testCommand], {
    encoding: 'utf-8',
    cwd: root,
    // The scratch dir is made under TMPDIR; a private one keeps a test that
    // sweeps agentkit-mutate.* from tampering with another test file's run.
    env: { ...process.env, TMPDIR: scratchRoot },
  });
}

// A stand-in for a suite: prints bun's markers, and goes red when LIMIT moves.
function suite(redWhen: string): string {
  return [
    `if grep -q '${redWhen}' '${target}'; then`,
    "  printf '\\n 2 pass\\n 1 fail\\nRan 3 tests across 1 file.\\n'",
    'else',
    "  printf '\\n 3 pass\\n 0 fail\\nRan 3 tests across 1 file.\\n'",
    'fi',
  ].join('\n');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agentkit-mutate-'));
  scratchRoot = join(root, 'scratch');
  mkdirSync(scratchRoot);
  target = join(root, 'source.ts');
  writeFileSync(target, SOURCE);
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe('verdicts', () => {
  test('a mutation the tests notice is CAUGHT, and exits 0', () => {
    const result = mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], suite('LIMIT = 99'));

    expect(result.stderr).toContain('CAUGHT');
    expect(result.stderr).toContain('2 pass / 1 fail');
    expect(result.status).toBe(0);
  });

  test('a mutation no test notices is SURVIVED, and exits 1', () => {
    const result = mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], suite('NEVER_MATCHES'));

    expect(result.stderr).toContain('SURVIVED');
    expect(result.stderr).toContain('no test failed');
    expect(result.status).toBe(1);
  });

  test('a suite that prints no marker yields no verdict rather than a pass', () => {
    const result = mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], 'exit 0');

    expect(result.stderr).toContain('no pass/fail marker');
    expect(result.status).toBe(3);
  });

  // bun drops the tests of a file that throws while it is collected, prints
  // "N errors" and exits 1, while the pass and fail lines read green.
  test('a mutation that makes a test file throw at load is CAUGHT', () => {
    writeFileSync(
      join(root, 'load.test.ts'),
      [
        "import { describe, expect, test } from 'bun:test';",
        "import { LIMIT } from './source.ts';",
        "describe('needs LIMIT', () => {",
        "  if (LIMIT !== 10) throw new Error('LIMIT moved');",
        "  test('inside', () => expect(LIMIT).toBe(10));",
        '});',
        "test('outside', () => expect(1).toBe(1));",
        '',
      ].join('\n'),
    );
    const bun = `'${process.execPath}' test --no-install ./load.test.ts`;

    const result = mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], bun);

    expect(result.stdout).toMatch(/^\s*1 errors?\s*$/m);
    expect(result.stderr).toContain('CAUGHT');
    expect(result.stderr).toContain('1 pass / 0 fail / 1 load errors');
    expect(result.status).toBe(0);
  });

  test('a test that prints an errors line is not a load error', () => {
    const result = mutate(
      ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
      "printf ' 3 errors\\n 3 pass\\n 0 fail\\n 4 expect() calls\\n 2 errors\\nRan 3 tests across 1 file.\\n'",
    );

    expect(result.stderr).toContain('SURVIVED');
    expect(result.status).toBe(1);
  });

  test('a pass and fail pair a test prints is not a summary', () => {
    const result = mutate(
      ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
      "printf ' 0 pass\\n 1 fail\\n 5 pass\\n 0 fail\\nRan 5 tests across 1 file.\\n'",
    );

    expect(result.stderr).toContain('SURVIVED — 5 pass / 0 fail');
    expect(result.status).toBe(1);
  });

  test('load errors from every summary are added up', () => {
    const file = ' 1 pass\\n 0 fail\\n 1 error\\nRan 1 test across 1 file.\\n';
    const result = mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], `printf '${file}${file}'`);

    expect(result.stderr).toContain('CAUGHT — 2 pass / 0 fail / 2 load errors');
    expect(result.status).toBe(0);
  });

  // A runner that drives several files prints a summary per file.
  for (const [name, earlier] of [
    ['load error', ' 1 pass\\n 0 fail\\n 1 error\\nRan 1 test across 1 file.'],
    ['failure', ' 1 pass\\n 2 fail\\nRan 3 tests across 1 file.'],
  ]) {
    test(`a clean later summary does not hide an earlier file's ${name}`, () => {
      const result = mutate(
        ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
        `printf '${earlier}\\n 3 pass\\n 0 fail\\nRan 3 tests across 1 file.\\n'`,
      );

      expect(result.stderr).toContain('CAUGHT — 4 pass');
      expect(result.status).toBe(0);
    });
  }

  test('a pattern that never matched is a harness fault, not a survival', () => {
    const result = mutate(['--replace', 'NOT_PRESENT', '--with', 'x'], suite('LIMIT = 99'));

    expect(result.stderr).toContain('the pattern never matched');
    expect(result.status).toBe(3);
    expect(readFileSync(target, 'utf-8')).toBe(SOURCE);
  });
});

describe('restoration', () => {
  test('the file is byte-identical after a caught mutation', () => {
    mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], suite('LIMIT = 99'));

    expect(readFileSync(target, 'utf-8')).toBe(SOURCE);
  });

  test('the file is byte-identical after a survived mutation', () => {
    mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], suite('NEVER_MATCHES'));

    expect(readFileSync(target, 'utf-8')).toBe(SOURCE);
  });

  test('the file is byte-identical after the test command dies', () => {
    mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], 'kill -9 $$');

    expect(readFileSync(target, 'utf-8')).toBe(SOURCE);
  });

  test('a restore that cannot write the file is a hard error, not a verdict', () => {
    const result = mutate(
      ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
      `chmod 444 '${target}'; printf '\\n 2 pass\\n 1 fail\\nRan 3 tests across 1 file.\\n'`,
    );
    chmodSync(target, 0o644);

    expect(result.stderr).toContain('RESTORE FAILED');
    expect(result.stderr).not.toContain('SURVIVED');
    expect(result.status).toBe(3);
  });

  test('each restore fault names its own cause', () => {
    const unwritable = mutate(
      ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
      `chmod 444 '${target}'; printf '\\n 2 pass\\n 1 fail\\nRan 3 tests across 1 file.\\n'`,
    );
    chmodSync(target, 0o644);

    expect(unwritable.stderr).toContain('could not write');
    expect(unwritable.stderr).not.toContain('does not match its pre-mutation digest');
  });

  test('a restore that writes the wrong bytes is a hard error', () => {
    const result = mutate(
      ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
      `for d in "\${TMPDIR:-/tmp}"/agentkit-mutate.*; do [ -f "$d/source.ts" ] && printf 'TAMPERED\\n' > "$d/source.ts"; done; printf '\\n 2 pass\\n 1 fail\\nRan 3 tests across 1 file.\\n'`,
    );

    expect(result.stderr).toContain('RESTORE FAILED');
    expect(result.status).toBe(3);
  });

  test('a failed restore keeps the backup and names where it is', () => {
    const result = mutate(
      ['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'],
      `chmod 444 '${target}'; printf '\\n 2 pass\\n 1 fail\\nRan 3 tests across 1 file.\\n'`,
    );
    chmodSync(target, 0o644);

    const backup = /backup kept at (\S+)/.exec(result.stderr ?? '');
    expect(backup, result.stderr).not.toBeNull();
    expect(existsSync(backup![1])).toBe(true);
    expect(readFileSync(backup![1], 'utf-8')).toBe(SOURCE);
    rmSync(dirname(backup![1]), { force: true, recursive: true });
  });

  test('an uncommitted neighbouring edit survives, because git is never used to restore', () => {
    const neighbour = join(root, 'neighbour.ts');
    writeFileSync(neighbour, 'uncommitted work\n');

    mutate(['--replace', 'LIMIT = 10', '--with', 'LIMIT = 99'], suite('LIMIT = 99'));

    expect(readFileSync(neighbour, 'utf-8')).toBe('uncommitted work\n');
  });
});

describe('mutation forms', () => {
  test('--replace is literal, so regex metacharacters are not interpreted', () => {
    writeFileSync(target, 'const re = value.a;\n');
    const result = mutate(['--replace', 'e.a', '--with', 'e.b'], suite('e.b'));

    expect(result.status).toBe(0);
    expect(readFileSync(target, 'utf-8')).toBe('const re = value.a;\n');
  });

  test('--sed expressions apply in order', () => {
    const result = mutate(
      ['--sed', 's/LIMIT = 10/LIMIT = 50/', '--sed', 's/LIMIT = 50/LIMIT = 99/'],
      suite('LIMIT = 99'),
    );

    expect(result.stderr).toContain('CAUGHT');
    expect(result.status).toBe(0);
  });

  test('--replace without --with is a usage error', () => {
    const result = mutate(['--replace', 'LIMIT = 10'], suite('LIMIT = 99'));

    expect(result.stderr).toContain('usage: mutate');
    expect(result.status).toBe(2);
  });

  test('no mutation at all is a usage error', () => {
    const result = spawnSync('bash', [MUTATE, '--file', target, '--test', 'true'], {
      encoding: 'utf-8',
    });

    expect(result.stderr).toContain('usage: mutate');
    expect(result.status).toBe(2);
  });

  test('mutating the running script is refused, because bash reads it lazily', () => {
    const result = spawnSync(
      'bash',
      [MUTATE, '--file', MUTATE, '--replace', 'digest', '--with', 'x', '--test', 'true'],
      { encoding: 'utf-8' },
    );

    expect(result.stderr).toContain('refusing to mutate the running script');
    expect(result.status).toBe(2);
  });

  test('a missing file is refused before anything runs', () => {
    const result = spawnSync(
      'bash',
      [MUTATE, '--file', join(root, 'absent.ts'), '--replace', 'a', '--with', 'b', '--test', 'true'],
      { encoding: 'utf-8' },
    );

    expect(result.stderr).toContain('no such file');
    expect(result.status).toBe(2);
  });
});
