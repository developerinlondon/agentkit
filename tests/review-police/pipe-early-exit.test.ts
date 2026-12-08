import { describe, expect } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GITHUB_MERGE_WITH_REPO } from './commands';
import { HOOK, HOOK_DIR, TESTS_DIR } from './constants';
import { installFixture } from './fixture';
import { runHook, test } from './probe';

installFixture();

const REPO_ROOT = join(TESTS_DIR, '..');
const PLUGINS_DIR = join(REPO_ROOT, 'plugins-cc');

describe('review-police: a token match must survive grep -q exiting early', () => {
  // `printf ... | grep -q` under pipefail: grep exits on the first matching
  // line, the writer's next write gets SIGPIPE, and pipefail reports the
  // pipeline failed although the token was present. `has pr && has merge`
  // then read false and the gate skipped a real merge as not-a-merge. A
  // command with a megabyte of trailing tokens keeps the writer writing long
  // after grep has left, so the race cannot be missed.
  test('a merge command with a very long tail is still recognised and gated', () => {
    const tail = ' x'.repeat(400_000);
    const out = runHook(`${GITHUB_MERGE_WITH_REPO}${tail}`);
    expect(out).toContain('"deny"');
    expect(out).toContain('BLOCKED: no review record for the branch this merge would land');
  });
});

describe('review-police: token matching needs no temp file', () => {
  // A here-string above the pipe size goes through a temp file on bash 5, and
  // always on bash 3.2. When that file cannot be written the redirect fails,
  // the match reads false, and the merge is waved through. A zero file-size
  // limit makes every temp file fail, whatever $TMPDIR says.
  test('a merge command above the pipe size is still gated when no file can be written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentkit-nofile-'));
    const wrapper = join(dir, 'run.sh');
    writeFileSync(wrapper, `#!/usr/bin/env bash\ntrap '' XFSZ\nulimit -f 0\nexec bash ${JSON.stringify(HOOK)}\n`);
    try {
      const out = runHook(`${GITHUB_MERGE_WITH_REPO}${' x'.repeat(100_000)}`, { hookPath: wrapper });
      expect(out).toContain('BLOCKED: no review record for the branch this merge would land');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('hooks do not feed an early-exiting consumer through a pipe', () => {
  // A producer piped into `grep -q`, `head -1` or `head -n1` is killed by
  // SIGPIPE once the consumer leaves, and `set -o pipefail` reports that as a
  // failed pipeline. A gate that reads the failure as "no match" fails open.
  // The producer does not matter, so the match is on the consumer. Lines that
  // end in a pipe are joined with the next one first.
  const EARLY_EXIT =
    /(?<!\|)\|\s*(grep\b[^|;&]*(\s-[a-zA-Z]*q|--quiet|--silent)|head\s+(-1|-n\s*1)\b)/;
  const SAFE_HEAD = /\|\|\s*true\b/;
  // path suffix:line text fragment -> why that pipe cannot fail open
  const ALLOWED: Record<string, string> = {};

  const scanned = [
    HOOK_DIR,
    ...readdirSync(PLUGINS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(PLUGINS_DIR, entry.name, 'hooks')),
  ]
    .flatMap((dir) =>
      existsSync(dir)
        ? readdirSync(dir, { recursive: true, encoding: 'utf-8' })
          .filter((file) => file.endsWith('.sh'))
          .map((file) => join(dir, file))
        : []
    )
    .concat([join(REPO_ROOT, 'lib', 'skill-kits.sh'), join(REPO_ROOT, 'install.sh')]);

  function joinedLines(path: string): { text: string; where: string }[] {
    const lines = readFileSync(path, 'utf-8').split('\n');
    const out: { text: string; where: string }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const start = i + 1;
      let text = lines[i];
      while (/\|\\?\s*$/.test(text) && i + 1 < lines.length) {
        i++;
        text = `${text.replace(/\\$/, '')} ${lines[i].trim()}`;
      }
      out.push({ text, where: `${path.slice(REPO_ROOT.length + 1)}:${start}` });
    }
    return out;
  }

  const offenders = scanned
    .flatMap(joinedLines)
    .filter(({ text }) => EARLY_EXIT.test(text) && !SAFE_HEAD.test(text))
    .filter(({ where, text }) => !Object.keys(ALLOWED).some((key) => `${where} ${text}`.includes(key)))
    .map(({ where }) => where);

  test('the scan covers the hook sources and the plugin copies', () => {
    expect(scanned.some((path) => path.includes(join('hooks', 'claude', 'mr-police.sh')))).toBe(true);
    expect(scanned.some((path) => path.includes('plugins-cc'))).toBe(true);
  });

  test('every early-exit consumer reads a here-string or tolerates the writer dying', () => {
    expect(offenders).toEqual([]);
  });
});
