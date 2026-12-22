import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { repoRoot } from './harness.ts';

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

// Every bash the owner or CI could run a police under: the macOS system 3.2
// and whatever bash PATH offers, when it is a different binary.
export function bashes(): string[] {
  const found = new Set<string>();
  for (const candidate of ['/bin/bash', Bun.which('bash') ?? '']) {
    if (candidate && existsSync(candidate)) found.add(realpathSync(candidate));
  }
  return [...found];
}

export function utf8Locale(): string {
  return process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8';
}

export function runScript(
  bash: string,
  args: string[],
  input: string,
  cwd: string,
  env: Record<string, string>,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(bash, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({
        code: code ?? (signal ? 128 : -1),
        stdout: Buffer.concat(out).toString('latin1'),
        stderr: Buffer.concat(err).toString('latin1'),
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(Buffer.from(input, 'utf-8'));
  });
}

export async function pool<T>(jobs: (() => Promise<T>)[], width: number): Promise<T[]> {
  const results: T[] = new Array(jobs.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await jobs[index]!();
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
  return results;
}

export function extractTree(ref: string, into: string): void {
  mkdirSync(into, { recursive: true });
  const archive = spawnSync('git', ['archive', '--format=tar', ref, 'hooks/claude'], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (archive.status !== 0) throw new Error(`git archive ${ref}: ${archive.stderr}`);
  const untar = spawnSync('tar', ['-x', '-C', into], { input: archive.stdout });
  if (untar.status !== 0) throw new Error(`tar: ${untar.stderr}`);
}

export function baseRef(): { ref: string; note: string } {
  const pick = (args: string[]): string => {
    const res = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8' });
    return res.status === 0 ? res.stdout.trim() : '';
  };
  const moonBase = process.env.MOON_BASE ?? '';
  if (moonBase && pick(['rev-parse', '--verify', '--quiet', `${moonBase}^{commit}`])) {
    return { ref: moonBase, note: `MOON_BASE ${moonBase}` };
  }
  const mergeBase = pick(['merge-base', 'HEAD', 'origin/main']);
  if (mergeBase) return { ref: mergeBase, note: `merge-base with origin/main ${mergeBase}` };
  return { ref: 'HEAD', note: 'HEAD: no origin/main to compare against' };
}
