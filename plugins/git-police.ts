import type { PluginInput } from '@opencode-ai/plugin';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';

const PROTECTED_BRANCHES = ['main', 'master'];

function getAgentkitConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(xdg, 'agentkit', 'config.yaml');
}

function loadAllowedRepos(): string[] {
  try {
    const content = readFileSync(getAgentkitConfigPath(), 'utf-8');
    const lines = content.split('\n');
    let inGitPolice = false;
    const sectionLines: string[] = [];
    for (const line of lines) {
      if (/^git-police:/.test(line)) {
        inGitPolice = true;
        continue;
      }
      if (inGitPolice) {
        if (/^\S/.test(line)) break;
        sectionLines.push(line);
      }
    }
    const section = sectionLines.join('\n');
    const bpMatch = section.match(
      /branch-protection:\s*\n\s*allowed-repos:\s*\n((?:\s*-\s*.+\n?)*)/,
    );
    if (!bpMatch) return [];
    return [...bpMatch[1].matchAll(/^\s*-\s+(.+)$/gm)].map((m) => m[1].trim());
  } catch {
    return [];
  }
}

function getRepoName(cwd: string): string | null {
  const result = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd,
    timeout: 5000,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.status !== 0 || !result.stdout) return null;
  const match = result.stdout.trim().match(/[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  return match ? match[1] : null;
}

function isAllowedRepo(cwd: string): boolean {
  const allowedRepos = loadAllowedRepos();
  if (allowedRepos.length === 0) return false;
  const repo = getRepoName(cwd);
  if (!repo) return false;
  return allowedRepos.some((allowed) => repo.includes(allowed));
}

// A trailer is the name followed by `:` (or `=`, the --trailer form), so a
// message that merely talks about the trailer passes.
const ATTRIBUTION_RE =
  /co-authored-by\s*[:=]|generated with \[claude code\]|🤖 generated|claude\.ai\/code|claude\.com\/claude-code|noreply@anthropic\.com/i;

// Every -F/--file of a message-carrying command. A file that does not exist yet
// is written by the same command, so its text is already in the command.
function messageFilesCarryAttribution(command: string, cwd: string): boolean {
  const FLAG = /\s(?:-[aqsvneziop]*F|--file|--body-file|--notes-file)(?:\s*=\s*|\s*)("[^"]*"|'[^']*'|[^\s;&|]+)/g;
  // Each message-carrying command, up to its first unquoted separator, so a
  // `grep -F "$x"` chained after it is not mistaken for a message file.
  const SEGMENT =
    /(?:git[^;&|]*\s(?:commit|tag|notes)|gh\s+(?:pr|issue|release))(\s(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^;&|\n"'])*)/g;
  const args = [...command.matchAll(SEGMENT)].flatMap((seg) => [...seg[1].matchAll(FLAG)]);
  for (const m of args) {
    const named = m[1].replace(/^["'](.*)["']$/, '$1');
    if (!named || named === '-') continue;
    if (/[$`]/.test(named)) {
      throw new Error(
        `BLOCKED: git-police cannot read the message file named by '${named}': the shell\n` +
          `expands it after this check runs. Pass the literal path (-F /path/to/message)\n` +
          `so the message can be checked for AI attribution.`,
      );
    }
    const expanded = named.replace(/^~/, homedir());
    const file = isAbsolute(expanded) ? expanded : join(cwd, expanded);
    try {
      if (ATTRIBUTION_RE.test(readFileSync(file, 'utf-8'))) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function stripQuotedContent(command: string): string {
  return command
    .replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\1\b/g, '')
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'[^']*'/g, "''");
}

function getCurrentBranch(cwd: string): string | null {
  const result = spawnSync('git', ['branch', '--show-current'], {
    cwd,
    timeout: 5000,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.status !== 0 || !result.stdout) return null;
  return result.stdout.trim();
}

function isGitCommitCommand(command: string): boolean {
  // Match `git commit` as a subcommand, not the literal substring "commit"
  // inside config keys like `git config commit.gpgsign`.
  return /\bgit(\s+(-[A-Za-z]\S*|--[A-Za-z][A-Za-z0-9-]*(=\S+)?)(\s+[^-\s]\S*)?)*\s+commit\b/i.test(
    command,
  );
}

function isForgeWriteCommand(command: string): boolean {
  // Commands that publish authored content to the forge — MR/PR/issue
  // bodies, comments, release notes. Same no-AI-attribution rule as commit
  // messages: everything published under the user's name is theirs.
  return /\bglab\s+(mr|issue)\s+(create|update|edit|note|comment)\b|\bgh\s+(pr|issue|release)\s+(create|edit|comment|merge|review)\b|\b(glab|gh)\s+api\b.*\s((-X|--method)[\s=]*(POST|PUT|PATCH)\b|(-f|-F|--field|--raw-field|--input)\b)/i.test(
    command,
  );
}

// The remote a push targets: the first non-flag token after `push` ('' for
// the implicit upstream). Branch protection guards the canonical repo
// (origin); pushes naming a different remote are mirror syncs of refs that
// already went through review there.
function pushRemote(command: string): string {
  const after = command.match(/\bpush\b([\s\S]*)/i)?.[1] ?? '';
  const t = after.trim().split(/\s+/).filter(Boolean);
  for (let j = 0; j < t.length; j++) {
    const tok = t[j];
    if (['-o', '--push-option', '--repo', '--receive-pack', '--exec'].includes(tok)) {
      j++;
      continue;
    }
    if (tok === '--recurse-submodules' && /^(check|on-demand|only|no)$/.test(t[j + 1] ?? '')) {
      j++;
      continue;
    }
    if (/^[0-9&]*[<>]+&?$/.test(tok)) {
      j++;
      continue;
    }
    if (/^[0-9]*[<>]/.test(tok) || tok.startsWith('-')) continue;
    return tok;
  }
  return '';
}

// Push-option values are masked and chained commands judged one by one, so a
// branch named only in `-o merge_request.target=main` or in a later command
// is not mistaken for the push target. A lone `&` is not a separator.
function isGitPushToProtected(command: string): boolean {
  const masked = command
    .replace(/(^|\s)(-o|--push-option)(=|\s+)[^\s;&|()]+/g, '$1$2 _')
    .replace(/(^|\s)-o[^\s;&|()=-][^\s;&|()]*/g, '$1-o_');
  for (const line of masked.split(/&&|[;|\n]/)) {
    if (!/\bgit\b.*\bpush\b/i.test(line)) continue;
    const remote = pushRemote(line);
    if (remote && remote !== 'origin') continue;
    for (const branch of PROTECTED_BRANCHES) {
      if (new RegExp(`\\bpush\\b.*\\b${branch}\\b`, 'i').test(line)) return true;
    }
  }
  return false;
}

function isForcePush(command: string): boolean {
  return /\bgit\b.*\bpush\b.*(-f|--force|--force-with-lease)\b/i.test(command);
}

function isGitCheckoutProtected(command: string): boolean {
  if (!/\bgit\b.*\b(checkout|switch)\b/i.test(command)) return false;
  if (/\b-b\b/.test(command)) return false;

  for (const branch of PROTECTED_BRANCHES) {
    if (new RegExp(`\\b(checkout|switch)\\b\\s+${branch}\\b`, 'i').test(command)) return true;
  }
  return false;
}


function isStaleProtectedBranch(cwd: string, branch: string): { stale: boolean; behind: number } {
  // Fetch latest refs
  spawnSync('git', ['fetch', 'origin', branch, '--quiet'], {
    cwd,
    timeout: 10000,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const localResult = spawnSync('git', ['rev-parse', branch], {
    cwd, timeout: 5000, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  const remoteResult = spawnSync('git', ['rev-parse', `origin/${branch}`], {
    cwd, timeout: 5000, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (localResult.status !== 0 || remoteResult.status !== 0) return { stale: false, behind: 0 };
  const localSha = localResult.stdout.trim();
  const remoteSha = remoteResult.stdout.trim();
  if (localSha === remoteSha) return { stale: false, behind: 0 };
  const countResult = spawnSync('git', ['rev-list', '--count', `${branch}..origin/${branch}`], {
    cwd, timeout: 5000, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  const behind = parseInt(countResult.stdout?.trim() || '0', 10);
  return { stale: behind > 0, behind };
}

function isNewBranchCommand(command: string): boolean {
  return /\bgit\b.*(checkout\s+-b|switch\s+-c)\b/i.test(command);
}

type Item = { words: string[] } | { op: string };

// Segments and what joins them, split the way hooks/claude/lib/shell-tokens.sh
// does it: quoting honoured, nothing expanded, heredoc bodies dropped. "(q" and
// ")q" mark a substitution inside double quotes.
function tokenize(command: string): Item[] {
  const items: Item[] = [];
  const heredocs: string[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = '';
  let reopen = false;
  const put = (c: string) => void (word = (word ?? '') + c);
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const flush = (op: string) => {
    endWord();
    items.push({ words }, { op });
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    const next = command[i + 1] ?? '';
    if (quote) {
      if (c === quote) quote = '';
      else if (quote === '"' && (c === '`' || (c === '$' && next === '('))) {
        flush('(q');
        quote = '';
        reopen = true;
        if (c === '$') i++;
      } else if (quote === '"' && c === '\\') {
        i++;
        if (next !== '\n') put(next);
      } else put(c);
      continue;
    }
    if (c === '#' && word === null) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
    } else if (c === '<' && next === '<') {
      endWord();
      if (command[i + 2] === '<') {
        i += 2;
        continue;
      }
      const tag = /^-?[ \t]*([^ \t\n;|&)]*)/.exec(command.slice(i + 2))!;
      heredocs.push(tag[1]!.replace(/['"\\]/g, ''));
      i += 1 + tag[0].length;
    } else if (c === '\n' && heredocs.length > 0) {
      flush('\n');
      for (const tag of heredocs.splice(0)) {
        while (i < command.length) {
          const end = command.indexOf('\n', i + 1);
          const line = command.slice(i + 1, end < 0 ? command.length : end);
          i = end < 0 ? command.length : end;
          if (line.replace(/^\t+/, '') === tag) break;
        }
      }
    } else if (c === "'" || c === '"') {
      quote = c;
      put('');
    } else if (c === '\\') {
      i++;
      if (next !== '\n') put(next);
    } else if (c === ' ' || c === '\t') {
      endWord();
    } else if (
      ((c === '{' || c === '}') && (word !== null || (c === '{' && !/[ \t\n]/.test(next)))) ||
      (c === '&' && (command[i - 1] === '>' || command[i - 1] === '<' || next === '>')) ||
      (c === '|' && command[i - 1] === '>')
    ) {
      put(c);
    } else if (';|&(){}`\n'.includes(c)) {
      if (reopen && (c === '`' || c === ')')) {
        flush(')q');
        quote = '"';
        reopen = false;
        put('');
      } else if ((c === '&' || c === '|') && next === c) {
        i++;
        flush(c + c);
      } else flush(c);
    } else put(c);
  }
  endWord();
  if (!quote) items.push({ words });
  return items;
}

// dir is null once it cannot be known. stash is what an &&-joined `git stash`
// has saved: 0 nothing, 1 tracked, 2 untracked as well.
type Scope = { dir: string | null; stash: number; top: string };
type Git = { scope: Scope; dir: string | null; args: string[]; warn: (why: string) => void };

function gitOut(dir: string, args: string[]): string | null {
  const result = spawnSync('git', ['-C', dir, ...args], {
    timeout: 5000,
    encoding: 'utf-8',
    env: { ...process.env, LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return result.status === 0 ? result.stdout : null;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function resolveDir(base: string | null, path: string): string | null {
  if (!path || /[$`*?[]/.test(path) || /^~[^/]/.test(path)) return null;
  const expanded = path.replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(expanded) && base === null) return null;
  const full = isAbsolute(expanded) ? expanded : join(base!, expanded);
  return isDirectory(full) ? full : null;
}

// Options before `--`, with bundled short flags split apart. A letter in
// `valued` takes the rest of its word, or the next word, as its value.
function readArgs(args: string[], valued: string, longValued: string[]) {
  const flags: [string, string][] = [];
  const before: string[] = [];
  const after: string[] = [];
  let dashdash = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (dashdash) after.push(arg);
    else if (arg === '--') dashdash = true;
    else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq < 0 ? arg : arg.slice(0, eq);
      const value = eq >= 0 ? arg.slice(eq + 1) : longValued.includes(name) ? (args[++i] ?? '') : '';
      flags.push([name, value]);
    } else if (arg.length > 1 && arg.startsWith('-')) {
      for (let j = 1; j < arg.length; j++) {
        if (valued.includes(arg[j]!)) {
          flags.push([`-${arg[j]}`, arg.slice(j + 1) || (args[++i] ?? '')]);
          break;
        }
        flags.push([`-${arg[j]}`, '']);
      }
    } else before.push(arg);
  }
  const has = (...names: string[]) => flags.some(([name]) => names.includes(name));
  return { flags, before, after, has };
}

function refuseDiscard(top: string, lost: string[]): void {
  if (lost.length === 0) return;
  const more = lost.length > 10 ? `\n  ... and ${lost.length - 10} more` : '';
  throw new Error(
    `BLOCKED: this command would discard uncommitted work in ${top}. ` +
      `${lost.length} path(s) would be lost:\n  ${lost.slice(0, 10).join('\n  ')}${more}\n\n` +
      `Another agent may own those edits, so look before overriding. To keep them: ` +
      `git stash push -u -m "<why>" && <your command>. Intentional discard: prefix the ` +
      `command with AGENTKIT_ALLOW_DISCARD=1.`,
  );
}

function topOf({ dir, warn }: Git): string | null {
  if (dir === null) {
    warn('its directory is a variable or does not exist yet');
    return null;
  }
  return gitOut(dir, ['rev-parse', '--show-toplevel'])?.trim() ?? null;
}

// "unstaged" counts worktree changes only; "all" counts the index too.
function judgeTracked(git: Git, mode: 'all' | 'unstaged', specs: string[] = []): void {
  const top = topOf(git);
  if (top === null || (git.scope.stash >= 1 && git.scope.top === top)) return;
  const status = ['--no-optional-locks', '-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=no'];
  const out = gitOut(git.dir!, [...status, '--', ...specs]);
  if (out === null) return git.warn(`git status failed in ${top}`);
  const lines = out.split('\n').filter((l) => l && (mode === 'all' || l[1] !== ' '));
  refuseDiscard(top, lines.map((l) => l.slice(3)));
}

// Directories, globs and magic pathspecs; a file named on its own is a
// deliberate revert.
function judgePaths(git: Git, mode: 'all' | 'unstaged', specs: string[]): void {
  const broad = specs.filter((spec) => {
    if (/[$`]/.test(spec)) {
      git.warn(`the path ${spec} is only known to the shell`);
      return false;
    }
    if (spec === '.' || spec === '..' || spec.endsWith('/') || /[*?[]/.test(spec) || spec.startsWith(':')) return true;
    if (isAbsolute(spec)) return isDirectory(spec);
    return git.dir !== null && isDirectory(join(git.dir, spec));
  });
  if (broad.length > 0) judgeTracked(git, mode, broad);
}

function judgeReset(git: Git): void {
  const end = git.args.indexOf('--');
  if (git.args.slice(0, end < 0 ? undefined : end).includes('--hard')) judgeTracked(git, 'all');
}

function judgeCheckout(git: Git): void {
  const { before, after, has } = readArgs(git.args, 'bB', ['--orphan']);
  if (has('-p', '--patch')) return;
  if (has('--pathspec-from-file')) return git.warn('its paths come from a file');
  const force = has('-f', '--force');
  if (after.length > 0) judgePaths(git, before.length > 0 ? 'all' : 'unstaged', after);
  else if (before.length > 0) checkoutArgs(git, force, before);
  else if (force) judgeTracked(git, 'all');
}

// Without --, git takes a leading commit as the source and the rest as paths.
function checkoutArgs(git: Git, force: boolean, args: string[]): void {
  const [first, ...rest] = args;
  const isRef =
    first === '-' || (git.dir !== null && gitOut(git.dir, ['rev-parse', '--verify', '--quiet', `${first}^{commit}`]) !== null);
  if (!isRef) judgePaths(git, 'unstaged', args);
  else if (rest.length > 0) judgePaths(git, 'all', rest);
  else if (force) judgeTracked(git, 'all');
}

function judgeSwitch(git: Git): void {
  if (readArgs(git.args, 'cC', []).has('-f', '--force', '--discard-changes')) judgeTracked(git, 'all');
}

function judgeRestore(git: Git): void {
  const { before, after, has } = readArgs(git.args, 's', ['--source']);
  if (has('-p', '--patch')) return;
  if (has('--pathspec-from-file')) return git.warn('its paths come from a file');
  const index = has('-S', '--staged');
  if (index && !has('-W', '--worktree')) return;
  const specs = [...before, ...after];
  if (specs.length > 0) judgePaths(git, index || has('-s', '--source') ? 'all' : 'unstaged', specs);
}

function judgeClean(git: Git): void {
  const { flags, before, after, has } = readArgs(git.args, 'e', ['--exclude']);
  if (has('-n', '--dry-run', '-X', '-i', '--interactive')) return;
  const force = flags.filter(([name]) => name === '-f' || name === '--force').length;
  const top = force > 0 ? topOf(git) : null;
  if (top === null || (git.scope.stash >= 2 && git.scope.top === top)) return;
  const specs = [...before, ...after];
  const unknown = specs.find((spec) => /[$`]/.test(spec));
  if (unknown !== undefined) return git.warn(`the path ${unknown} is only known to the shell`);
  const excludes = flags.filter(([name]) => name === '-e' || name === '--exclude').map(([, v]) => `--exclude=${v}`);
  const scope = [...(has('-d') ? ['-d'] : []), ...(force > 1 ? ['-f', '-f'] : []), ...excludes];
  // No -x: the dry run then lists only what is not ignored.
  const out = gitOut(git.dir!, ['-c', 'core.quotePath=false', 'clean', '-n', ...scope, '--', ...specs]);
  if (out === null) return git.warn(`git clean -n failed in ${top}`);
  refuseDiscard(top, out.split('\n').filter((l) => l.startsWith('Would remove ')).map((l) => l.slice(13)));
}

// Records a stash that takes the whole tree; one limited to paths or to part
// of the changes protects nothing here.
function noteStash({ scope, dir, args }: Git): void {
  const verb = args[0] === 'push' || args[0] === 'save' ? args[0] : '';
  const { before, after, has } = readArgs(args.slice(verb ? 1 : 0), 'm', ['--message']);
  if (has('-p', '-S', '--patch', '--staged', '--pathspec-from-file')) return;
  if (verb !== 'save' && before.length + after.length > 0) return;
  const top = dir === null ? undefined : gitOut(dir, ['rev-parse', '--show-toplevel'])?.trim();
  if (!top) return;
  const level = has('-u', '-a', '--include-untracked', '--all') ? 2 : 1;
  scope.stash = scope.top === top ? Math.max(scope.stash, level) : level;
  scope.top = top;
}

const DISCARD_JUDGES: Record<string, (git: Git) => void> = {
  stash: noteStash,
  reset: judgeReset,
  checkout: judgeCheckout,
  switch: judgeSwitch,
  restore: judgeRestore,
  clean: judgeClean,
};

const PREFIX_WORD = /^([A-Za-z_]\w*=.*|env|command|builtin|exec|time|nohup|sudo|then|do|else|if|elif|while|until|!)$/s;

// One segment: follow `cd`, and judge a git subcommand in its directory.
function judgeSegment(raw: string[], scope: Scope, warn: (why: string) => void): void {
  const words: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (/^([0-9]?>>?|<|&>>?|>\|)$/.test(raw[i]!)) i++;
    else if (!/^([0-9]?>|<|&>)/.test(raw[i]!)) words.push(raw[i]!);
  }
  let at = 0;
  let envDir = false;
  while (at < words.length && PREFIX_WORD.test(words[at]!)) {
    envDir ||= /^GIT_(DIR|WORK_TREE)=/.test(words[at]!);
    at++;
  }
  const [head, ...args] = words.slice(at);
  if (head === 'cd') {
    while (['-L', '-P', '-e', '--'].includes(args[0]!)) args.shift();
    scope.dir = args[0] === '-' ? null : resolveDir(scope.dir, args[0] ?? homedir());
  } else if (head === 'pushd' || head === 'popd') {
    scope.dir = null;
  } else if (head === 'git' || head?.endsWith('/git')) {
    judgeGit(args, scope, envDir ? null : scope.dir, warn);
  }
}

function judgeGit(args: string[], scope: Scope, from: string | null, warn: (why: string) => void): void {
  let dir = from;
  let at = 0;
  for (; at < args.length && args[at]!.startsWith('-'); at++) {
    const arg = args[at]!;
    if (arg === '-C') dir = resolveDir(dir, args[++at] ?? '');
    else if (['-c', '--namespace', '--config-env'].includes(arg)) at++;
    else if (arg === '--git-dir' || arg === '--work-tree') {
      dir = null;
      at++;
    } else if (/^--(git-dir|work-tree)=/.test(arg)) dir = null;
  }
  DISCARD_JUDGES[args[at] ?? '']?.({ scope, dir, args: args.slice(at + 1), warn });
}

// Refuses a git command that would throw away uncommitted work. A directory or
// path that cannot be known from the text is never refused: that would be a
// verdict about some other repository.
function guardDiscards(command: string, cwd: string): void {
  let note = '';
  const warn = (why: string) => void (note = why);
  let scope: Scope = { dir: cwd, stash: 0, top: '' };
  const frames: { words: string[]; scope: Scope }[] = [];
  let words: string[] = [];
  let glue = false;
  let tick = false;
  const run = () => {
    judgeSegment(words, scope, warn);
    words = [];
  };
  const push = () => {
    frames.push({ words, scope: { ...scope } });
    words = [];
  };
  const pop = () => {
    run();
    const frame = frames.pop();
    if (frame) ({ words, scope } = frame);
  };
  for (const item of tokenize(command)) {
    if ('words' in item) {
      // The rest of a quoted word resumes after its substitution.
      if (glue && item.words.length > 0) words.push((words.pop() ?? '') + item.words.shift());
      glue = false;
      words.push(...item.words);
    } else if (item.op === '(' || item.op === '(q') {
      if (item.op === '(q') words.push(`${words.pop() ?? ''}$`);
      push();
    } else if (item.op === ')' || item.op === ')q') {
      pop();
      glue = item.op === ')q';
    } else if (item.op === '`') {
      tick = !tick;
      if (tick) {
        words.push('$');
        push();
      } else pop();
    } else if (item.op === '&&') {
      run();
    } else if (words.length > 0 || !['\n', '{', '}'].includes(item.op)) {
      // A line break or brace with no words before it joins nothing.
      run();
      scope.stash = 0;
    }
  }
  run();
  if (note) {
    console.warn(
      `UNCHECKED: git-police could not tell what this command would discard (${note}), so it allowed it. ` +
        `Run git status in the target repository first, or name it with a literal path: git -C /absolute/path ...`,
    );
  }
}

function discardOverridden(command: string): boolean {
  return process.env.AGENTKIT_ALLOW_DISCARD === '1' || /(^|[\s;&|])AGENTKIT_ALLOW_DISCARD=1/.test(command);
}

export default async function gitPolice(ctx: PluginInput) {
  return {
    'tool.execute.before': async (
      input: { tool: string; sessionID: string; callID: string },
      output: { args: Record<string, unknown> },
    ): Promise<void> => {
      const toolName = input.tool?.toLowerCase();
      if (toolName !== 'bash') return;
      const command = output.args.command as string | undefined;
      if (!command) return;

      const stripped = stripQuotedContent(command);

      // Text rules come first: allowed-repos lifts branch protection only, so
      // it must not be able to skip attribution, --no-verify or force push.
      if (
        (isGitCommitCommand(stripped) || /\bgit\b[^;&|]*\s(tag|notes)\s/i.test(stripped) || isForgeWriteCommand(stripped)) &&
        (ATTRIBUTION_RE.test(command) || messageFilesCarryAttribution(command, ctx.directory))
      ) {
        throw new Error(
          `BLOCKED: AI attribution is forbidden — in commit messages and in\n` +
            `MR/PR/issue descriptions or comments alike. Do not add Co-authored-by,\n` +
            `Signed-off-by, '🤖 Generated with [Claude Code]', claude.ai/code or\n` +
            `claude.com/claude-code links, noreply@anthropic.com co-authors, or any\n` +
            `other AI agent attribution. The author is whoever owns the git config.\n` +
            `Remove the attribution and retry.`,
        );
      }

      if (/\bgit\b.*--no-verify\b/i.test(stripped)) {
        throw new Error(
          `BLOCKED: --no-verify is forbidden.\n` +
            `Skipping pre-commit hooks bypasses quality gates (linting, tests, formatting).\n` +
            `Fix the issue that's causing the hook to fail instead.`,
        );
      }

      if (isForcePush(stripped)) {
        throw new Error(
          `BLOCKED: Force push is forbidden.\n` +
            `Force pushing rewrites history and can destroy work.\n` +
            `If you truly need this, ask the user for explicit approval first.`,
        );
      }

      // Above the allowed-repos exemption, which lifts branch protection only.
      if (!discardOverridden(command) && /git/.test(command) && /reset|checkout|switch|restore|clean/.test(command)) {
        const workdir = output.args.workdir as string | undefined;
        guardDiscards(command, workdir ? resolve(ctx.directory, workdir) : ctx.directory);
      }

      if (isAllowedRepo(ctx.directory)) return;

      if (isGitPushToProtected(stripped)) {
        throw new Error(
          `BLOCKED: Pushing directly to a protected branch (${PROTECTED_BRANCHES.join('/')}) is forbidden.\n` +
            `Create a feature branch and raise a PR instead.`,
        );
      }

      if (/\bgit\b.*\bpush\b/i.test(stripped) && !isGitPushToProtected(stripped)) {
        const branch = getCurrentBranch(ctx.directory);
        if (branch && PROTECTED_BRANCHES.includes(branch)) {
          throw new Error(
            `BLOCKED: You are on '${branch}'. Pushing from a protected branch is forbidden.\n` +
              `Create a feature branch first:\n` +
              `  git checkout -b feat/your-feature-name\n` +
              `Then push from there and raise a PR.`,
          );
        }
      }

      if (isGitCheckoutProtected(stripped)) {
        return;
      }

      if (isGitCommitCommand(stripped)) {
        const branch = getCurrentBranch(ctx.directory);
        if (branch && PROTECTED_BRANCHES.includes(branch)) {
          throw new Error(
            `BLOCKED: Committing directly to '${branch}' is forbidden.\n` +
              `You are on the ${branch} branch. Create a feature branch first:\n` +
              `  git checkout -b feat/your-feature-name\n` +
              `Then commit your changes there and raise a PR.`,
          );
        }
      }

      // 7. Stale branch protection
      if (isNewBranchCommand(stripped)) {
        const branch = getCurrentBranch(ctx.directory);
        if (branch && PROTECTED_BRANCHES.includes(branch)) {
          const { stale, behind } = isStaleProtectedBranch(ctx.directory, branch);
          if (stale) {
            throw new Error(
              `BLOCKED: Your local '${branch}' is ${behind} commit(s) behind origin/${branch}.\n` +
                `Run 'git pull origin ${branch}' first to avoid creating a branch from stale code.\n` +
                `This prevents merge conflicts and wasted rebases.`,
            );
          }
        }
      }
    },
  };
}
