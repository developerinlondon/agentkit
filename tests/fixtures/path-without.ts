import { existsSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { delimiter, join } from 'node:path';

// A PATH holding everything the real one offers except the named commands, to
// run a hook as on a machine that lacks them.
export function pathWithout(names: string[], into: string): string {
  mkdirSync(into, { recursive: true });
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir || !existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const link = join(into, name);
      if (!names.includes(name) && !existsSync(link)) {
        try {
          symlinkSync(join(dir, name), link);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
      }
    }
  }
  return into;
}
