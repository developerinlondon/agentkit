import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path/posix';

// Each worker can spawn a shell pipeline or a Bun child with its own threads.
const tasksPerWorker = 16;

function readLimit(path: string): string | undefined {
  if (process.platform !== 'linux') return undefined;
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    // A controller may be unavailable or hidden in a container.
    return undefined;
  }
}

// Bun can report every CPU on the host even inside a bounded systemd unit.
// Both the unit and its parent slices can impose independent ceilings.
export function testConcurrency(host = availableParallelism(), read = readLimit): number {
  let width = host;
  const allowed = read('/proc/self/status')?.match(/^Cpus_allowed_list:\s*([\d,-]+)$/m)?.[1];
  if (allowed) {
    const cores = allowed.split(',').reduce((count, range) => {
      const [first, last = first] = range.split('-').map(Number);
      return count + last - first + 1;
    }, 0);
    if (cores > 0) width = Math.min(width, cores);
  }

  const group = read('/proc/self/cgroup')?.match(/^0::(\/.*)$/m)?.[1];
  if (!group) return width;
  let path = resolve('/', group);
  for (;;) {
    const dir = join('/sys/fs/cgroup', path);
    const cpu = read(join(dir, 'cpu.max'))?.match(/^(\d+)\s+(\d+)$/);
    if (cpu && Number(cpu[2]) > 0) width = Math.min(width, Number(cpu[1]) / Number(cpu[2]));

    const max = Number(read(join(dir, 'pids.max')));
    if (Number.isFinite(max)) {
      const current = Number(read(join(dir, 'pids.current')));
      if (Number.isFinite(current)) width = Math.min(width, (max - current) / tasksPerWorker);
    }
    if (path === '/') break;
    path = dirname(path);
  }
  return Math.max(1, Math.floor(width));
}
