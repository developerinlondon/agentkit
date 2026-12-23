import { describe, expect, test } from 'bun:test';
import { closeSync, openSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync, type StdioOptions } from 'node:child_process';

const lib = join(import.meta.dir, '..', '..', '..', 'hooks', 'claude', 'lib', 'hook-input.sh');
const read = 'source "$1"; agentkit_slurp_input; printf "[%s]" "$AGENTKIT_RAW_INPUT"';

function run(stdin: StdioOptions, prelude = '') {
  return spawnSync('bash', ['-c', prelude + read, 'bash', lib], {
    stdio: stdin,
    encoding: 'utf-8',
    timeout: 10_000,
  });
}

// Node gives a child a socket, written to and closed while the child starts.
function socket(payload: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-c', read, 'bash', lib]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    child.on('error', reject);
    child.on('close', () => resolve({ stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
}

describe('the payload is read whatever stdin is', () => {
  test('a socket, with a payload and empty, says nothing on stderr', async () => {
    for (let round = 0; round < 40; round += 1) {
      const payload = round % 2 === 0 ? 'payload' : '';
      expect(await socket(payload)).toEqual({ stdout: `[${payload}]`, stderr: '' });
    }
  });

  test('a pipe, /dev/null and a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentkit-stdin-'));
    try {
      writeFileSync(join(dir, 'payload'), 'payload');
      const file = openSync(join(dir, 'payload'), 'r');
      const piped = spawnSync('sh', ['-c', 'printf payload | bash -c "$1" bash "$2"', 'sh', read, lib], {
        encoding: 'utf-8',
      });
      expect([piped.stdout, piped.stderr]).toEqual(['[payload]', '']);
      const nothing = run(['ignore', 'pipe', 'pipe']);
      expect([nothing.stdout, nothing.stderr]).toEqual(['[]', '']);
      const fromFile = run([file, 'pipe', 'pipe']);
      closeSync(file);
      expect([fromFile.stdout, fromFile.stderr]).toEqual(['[payload]', '']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a closed descriptor is an empty payload, not a hang', () => {
    const closed = run(['ignore', 'pipe', 'pipe'], 'exec 0<&-; ');
    expect([closed.status, closed.stdout, closed.stderr]).toEqual([0, '[]', '']);
  });

  // A pipe with its mode bits cleared can still be read, but not opened again.
  test.skipIf(process.platform !== 'linux')('a descriptor that cannot be opened again', () => {
    const script = `chmod 000 /dev/stdin; ${read}`;
    const result = spawnSync('sh', ['-c', 'printf payload | bash -c "$1" bash "$2"', 'sh', script, lib], {
      encoding: 'utf-8',
    });
    expect([result.stdout, result.stderr]).toEqual(['[payload]', '']);
  });
});
