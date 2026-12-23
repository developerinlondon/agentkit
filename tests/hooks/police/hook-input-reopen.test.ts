import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const lib = join(import.meta.dir, '..', '..', '..', 'hooks', 'claude', 'lib', 'hook-input.sh');

describe('a payload whose stdin cannot be opened a second time', () => {
  // A pipe with its mode bits cleared can still be read, but not opened again.
  test.skipIf(process.platform !== 'linux')('is read from the descriptor the hook holds', () => {
    const script = `chmod 000 /dev/stdin; source "$1"; _agentkit_read_stdin cat || AGENTKIT_RAW_INPUT=$(cat); printf %s "$AGENTKIT_RAW_INPUT"`;
    const result = spawnSync('bash', ['-c', `printf payload | bash -c '${script}' bash "$1"`, 'sh', lib], {
      encoding: 'utf-8',
    });
    expect(result.stdout).toBe('payload');
    expect(result.stderr).toBe('');
  });
});
