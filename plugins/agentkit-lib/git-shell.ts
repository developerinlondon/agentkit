// Reads a shell command into the git calls it makes: the same split, directory
// tracking and wrapper list as hooks/claude/lib/shell-tokens.sh and
// git-segments.sh. Imported by git-police.ts; not a plugin itself.
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

type Item = { words: string[] } | { op: string } | { text: string[]; away: boolean };

// dir is null once it cannot be known. stash is what an &&-joined step has
// saved: 0 nothing, 1 tracked, 2 untracked as well. Like addAll, committed and
// safe (a branch switched to) it lasts along an && chain.
export type Scope = {
  dir: string | null;
  stash: number;
  top: string;
  addAll: string;
  committed: string[];
  safe?: { top: string; name: string };
};
// What earlier steps did to a repository, whatever joined them. broke: a branch
// moved where the chain cannot follow it.
export type Repo = {
  unstaged: Set<string>;
  added: [top: string, path: string][];
  sticky?: { top: string; name: string; walk: number };
  switched: boolean;
  broke: boolean;
};
export type Git = {
  scope: Scope;
  repo: Repo;
  dir: string | null;
  args: string[];
  // `-c submodule.recurse`, when the command sets it.
  recurse?: boolean;
  // git is the segment's first word, outside any subshell or substitution.
  plain?: boolean;
  // A || may skip this segment.
  afterOr?: boolean;
  // Which script this is: the command itself, or one handed to another shell.
  walk?: number;
  warn: (why: string) => void;
};
// "run" git leads its segment, directly or behind a known wrapper; "script" the
// same inside a script handed to a shell; "loose" it follows another word;
// "text" it is in a heredoc body.
export type Kind = 'run' | 'script' | 'loose' | 'text';
export type Visit = (kind: Kind, sub: string, git: Git) => void;

// Reads that run no repository program.
export function gitOut(dir: string, args: string[]): string | null {
  const result = spawnSync('git', ['-C', dir, '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
    timeout: 5000,
    encoding: 'utf-8',
    env: { ...process.env, LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return result.status === 0 ? result.stdout : null;
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// What the shell expands ~ to; homedir() is fixed when the process starts.
const shellHome = () => process.env.HOME || homedir();

function resolveDir(base: string | null, path: string): string | null {
  let expanded = path;
  const variable = /^\$(\{PWD\}|PWD|\{HOME\}|HOME)(?=\/|$)/.exec(path);
  if (variable) {
    const value = variable[1]!.includes('PWD') ? base : shellHome();
    if (value === null) return null;
    expanded = value + path.slice(variable[0].length);
  }
  if (!expanded || /[$`]/.test(expanded) || /^~[^/]/.test(expanded)) return null;
  expanded = expanded.replace(/^~(?=\/|$)/, shellHome());
  if (!isAbsolute(expanded) && base === null) return null;
  const full = isAbsolute(expanded) ? expanded : join(base!, expanded);
  return isDirectory(full) ? full : null;
}

const SHELL_READER = /(^|[;&|(){} \t/`])(bash|sh|zsh|dash|ksh|ssh|su|xargs|source|eval)([ \t;&|<>)]|$)/;
const SCRIPT_RUN = /(^|[;&|(])[ \t]*[^ \t;&|<>"'=]*\.(sh|bash|zsh)([ \t;&|<>)]|$)/;
const SCRIPT_TARGET = /(?:>|(?:^|[ \t;&|])tee(?:[ \t]+-a)?)[ \t]*["']?([^ \t;&|<>"']*\.(?:sh|bash|zsh))(?:[ \t;&|<>)"']|$)/;

const isScript = (word: string) => /\.(sh|bash|zsh)$/.test(word);

// An opening line as unquoted words, command by command, with the words that
// follow a `>`. It starts inside `quote`; a $( within double quotes is fresh.
function openingWords(line: string, quote: string, up: number): { commands: string[][]; redirected: string[] } {
  const commands: string[][] = [];
  const redirected: string[] = [];
  const outer: { words: string[]; word: string | null; to: '' | '>' | '<'; quote: string; parens: number }[] = [];
  let words: string[] = quote ? ['?'] : [];
  let word: string | null = quote ? '' : null;
  let parens = 0;
  let to: '' | '>' | '<' = '';
  const end = () => {
    if (word === null) return;
    if (to === '>') redirected.push(word);
    else if (to === '') words.push(word);
    word = null;
    to = '';
  };
  const done = () => {
    end();
    commands.push(words);
    words = [];
    to = '';
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote !== "'" && c === '$' && line[i + 1] === '(') {
      outer.push({ words, word, to, quote, parens });
      words = [];
      word = null;
      to = '';
      quote = '';
      parens = 0;
      i++;
    } else if (!quote && c === ')' && parens === 0 && (outer.length > 0 || up > 0)) {
      done();
      const back = outer.pop();
      if (back) ({ words, word, to, quote, parens } = back);
      else {
        up--;
        words = ['?'];
        quote = '"';
      }
      // An unquoted substitution may print nothing, and then is no word.
      if (quote) word ??= '';
    } else if (quote) {
      if (c === quote) quote = '';
      else word = (word ?? '') + (c === '\\' && quote === '"' ? (line[++i] ?? '') : c);
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === '\\') word = (word ?? '') + (line[++i] ?? '');
    else if (!' \t;&|()<>'.includes(c)) word = (word ?? '') + c;
    else {
      end();
      if (c === '(') parens++;
      else if (c === ')' && parens > 0) parens--;
      if (c === '>' || c === '<') to = c;
      else if (';&|()'.includes(c) && !(c === '|' && line[i - 1] === '>')) done();
    }
  }
  done();
  for (const o of outer) commands.push(o.words);
  return { commands, redirected };
}

// Where the command starts, past assignments, keywords and wrappers.
function commandAt(words: string[]): number {
  let k = 0;
  for (; k < words.length; k++) {
    const word = words[k]!;
    if (/^[A-Za-z_]\w*=/.test(word) || /^(then|do|else|!|\.)$/.test(word)) continue;
    if (!/^(sudo|env|time|nice|timeout|nohup|setsid|stdbuf|ionice|command|exec|xargs)$/.test(word)) break;
    while (k + 1 < words.length && /^-|^[0-9.]+[smhd]?$/.test(words[k + 1]!)) {
      if (/^-[ugC]$/.test(words[++k]!)) k++;
    }
  }
  return k;
}

// The scripts an opening line writes, by file name, and whether it feeds one.
function readOpening(line: string, quote: string, up: number): { run: boolean; files: string[] } {
  const { commands, redirected } = openingWords(line, quote, up);
  const written = [...redirected];
  let run = false;
  for (const words of commands) {
    const at = commandAt(words);
    const head = words[at];
    if (head === undefined) continue;
    run ||= isScript(head);
    const rest = words.slice(at + 1);
    if (/(^|\/)tee$/.test(head) || words.includes('/dev/stdin')) written.push(...rest);
    else if (/(^|\/)dd$/.test(head)) written.push(...rest.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
  }
  // The plain pattern stays beside the reader: either one is enough.
  const plain = SCRIPT_TARGET.exec(line)?.[1];
  if (plain !== undefined) written.push(plain);
  return { run, files: written.filter(isScript).map((w) => w.slice(w.lastIndexOf('/') + 1)) };
}

// The git-naming parts of a heredoc body. only: the body is written to a script
// nothing here runs, so a directory named inside a quoted string is unknown.
function bodyText(lines: string[], only: boolean): Item[] {
  return lines
    .filter((line) => !/^[ \t]*#/.test(line))
    .flatMap((line) => {
      const away = only && /["']([^"']*[ \t;&|(])?cd[ \t]/.test(line);
      return line.split(/[;&|()`]+/).map((part) => ({ text: part.split(/[ \t]+/).filter(Boolean), away }));
    });
}

// Reads the heredoc bodies that open on the line ending at `newline`. Returns
// where they end, or null when an end line never comes.
function heredocBodies(command: string, newline: number, tags: string[]): { end: number; lines: string[] } | null {
  const lines: string[] = [];
  let at = newline;
  for (const tag of tags) {
    let found = false;
    while (!found && at < command.length) {
      const next = command.indexOf('\n', at + 1);
      const line = command.slice(at + 1, next < 0 ? command.length : next);
      at = next < 0 ? command.length : next;
      found = line.replace(/^\t+/, '') === tag;
      if (!found) lines.push(line);
    }
    if (!found) return null;
  }
  return { end: at, lines };
}

// Segments and what joins them: quoting honoured, nothing expanded. "(q" and
// ")q" mark a substitution inside double quotes. A heredoc body is data unless
// a shell reads it or it is written to a script.
function tokenize(command: string, warn: (why: string) => void): Item[] {
  const items: Item[] = [];
  const heredocs: string[] = [];
  // Open substitutions and parens, so the right one ends a quoted substitution.
  const open: ('quoted' | 'tick' | 'paren')[] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = '';
  let ansi = false;
  // The quote the current physical line started inside.
  let lineQuote = '';
  let lineUp = 0;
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
  const separator = (c: string, next: string): boolean => {
    const top = open.at(-1);
    let back = false;
    if (top !== undefined) {
      if (c === '(') open.push('paren');
      else if (c === ')' && top !== 'tick') back = open.pop() === 'quoted';
      else if (c === '`' && top === 'tick') back = open.pop() !== undefined;
    }
    if (back) {
      flush(')q');
      quote = '"';
      put('');
      return false;
    }
    const double = (c === '&' || c === '|') && next === c;
    flush(double ? c + c : c);
    return double;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    const next = command[i + 1] ?? '';
    if (command[i - 1] === '\n') {
      lineQuote = quote;
      lineUp = open.filter((o) => o === 'quoted').length;
    }
    if (quote) {
      if (c === quote) {
        quote = '';
        ansi = false;
      } else if (ansi && c === '\\') {
        i++;
        put(next);
      } else if (quote === '"' && (c === '`' || (c === '$' && next === '('))) {
        flush('(q');
        quote = '';
        open.push(c === '`' ? 'tick' : 'quoted');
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
      const opening = command.slice(command.lastIndexOf('\n', i - 1) + 1, i);
      const bodies = heredocBodies(command, i, heredocs.splice(0));
      // With no line ending it this was no heredoc: read on as commands.
      if (bodies === null) continue;
      i = bodies.end;
      const { run, files } = readOpening(opening, lineQuote, lineUp);
      const shell = run || SHELL_READER.test(opening) || SCRIPT_RUN.test(opening);
      if (shell || files.length > 0) {
        const rest = command.slice(i + 1).replace(/["'\\]/g, '');
        items.push(...bodyText(bodies.lines, !shell && !files.some((file) => rest.includes(file))));
      }
    } else if (c === "'" || c === '"') {
      ansi = c === "'" && command[i - 1] === '$';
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
      if (separator(c, next)) i++;
    } else put(c);
  }
  endWord();
  if (quote) warn('a quote is not closed');
  else items.push({ words });
  return items;
}

const PREFIX_WORD = /^([A-Za-z_]\w*=.*|then|do|else|if|elif|while|until|!)$/s;

// The commands that run their arguments as a command, one list for every rule,
// each with the options that take a separate value.
const WRAPPERS: Record<string, RegExp> = {
  sudo: /^(-[ugChprtUT]|--user|--group)$/,
  env: /^(-[uS]|--unset)$/,
  time: /^$/,
  nice: /^-n$/,
  timeout: /^(-[ks]|--signal|--kill-after)$/,
  nohup: /^$/,
  setsid: /^$/,
  stdbuf: /^-[ioe]$/,
  ionice: /^-[cnp]$/,
  command: /^$/,
  builtin: /^$/,
  exec: /^$/,
  coproc: /^$/,
  xargs: /^-[InPLdEas]$/,
  flock: /^-[wE]$/,
  'agentkit-run': /^--profile$/,
  'bounded-run': /^--profile$/,
};

type Script = { text: string; dir: string | null };
type Walk = {
  scope: Scope;
  repo: Repo;
  warn: (why: string) => void;
  visit: Visit;
  queue: Script[];
  at: number;
  depth: number;
  plain: boolean;
  afterOr: boolean;
};

const isGit = (word: string) => /(^|\/)git$/i.test(word);
const baseName = (word: string) => word.slice(word.lastIndexOf('/') + 1);

function withoutRedirects(raw: string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (/^([0-9]?>>?|<|&>>?|>\|)$/.test(raw[i]!)) i++;
    else if (!/^([0-9]?>|<|&>)/.test(raw[i]!)) words.push(raw[i]!);
  }
  return words;
}

// Past a wrapper's options and operands. Sets the scope's directory where the
// wrapper changes it.
function skipWrapper(walk: Walk, wrapper: string, words: string[], from: number): number {
  let at = from;
  while (words[at]?.startsWith('-')) {
    const word = words[at]!;
    const value = words[++at] ?? '';
    if (word === '--') break;
    const chdir = (wrapper === 'env' && word === '-C') || (wrapper === 'sudo' && word === '-D') || word === '--chdir';
    if (chdir) {
      walk.scope.dir = resolveDir(walk.scope.dir, value);
      at++;
    } else if (word.startsWith('--chdir=')) {
      walk.scope.dir = resolveDir(walk.scope.dir, word.slice(8));
    } else if (WRAPPERS[wrapper]!.test(word)) at++;
  }
  // timeout takes a duration and flock a lock file before the command.
  if (wrapper === 'timeout' || wrapper === 'flock') at++;
  if (wrapper === 'flock' && words[at] === '-c') {
    walk.queue.push({ text: words[at + 1] ?? '', dir: walk.scope.dir });
    at += 2;
  }
  return at;
}

// Queues the script a shell is given with -c.
function queueShell(walk: Walk, args: string[]): void {
  const at = args.findIndex((a) => a === '--command' || /^-[^-]*c/.test(a));
  if (at < 0) return;
  const script = args[at + 1] === '--' ? args[at + 2] : args[at + 1];
  if (script !== undefined) walk.queue.push({ text: script, dir: walk.scope.dir });
}

// Queues what ssh runs on the other host, whose directories are unknown here.
function queueSsh(walk: Walk, args: string[]): void {
  let at = 0;
  while (args[at]?.startsWith('-')) at++;
  if (args.length > at + 1) walk.queue.push({ text: args.slice(at + 1).join(' '), dir: null });
}

// The git subcommands that run another command for us.
function queueGitRuns(walk: Walk, dir: string | null, sub: string, args: string[]): void {
  if ((sub === 'submodule' && args[0] === 'foreach') || (sub === 'bisect' && args[0] === 'run')) {
    let at = 1;
    while (args[at]?.startsWith('-')) at++;
    if (args.length > at) walk.queue.push({ text: args.slice(at).join(' '), dir });
  } else if (sub === 'rebase') {
    args.forEach((arg, i) => {
      if (arg === '-x' || arg === '--exec') walk.queue.push({ text: args[i + 1] ?? '', dir });
      else if (arg.startsWith('--exec=')) walk.queue.push({ text: arg.slice(7), dir });
    });
  }
}

function readGit(walk: Walk, kind: Kind, args: string[], from: string | null): void {
  let dir = from;
  let recurse: boolean | undefined;
  let at = 0;
  for (; at < args.length && args[at]!.startsWith('-'); at++) {
    const arg = args[at]!;
    if (arg === '-C') dir = resolveDir(dir, args[++at] ?? '');
    else if (arg === '-c') {
      const set = /^submodule\.recurse(?:=(true|false))?$/.exec(args[++at] ?? '');
      if (set) recurse = set[1] !== 'false';
    } else if (['--namespace', '--config-env'].includes(arg)) at++;
    else if (arg === '--git-dir' || arg === '--work-tree') {
      dir = null;
      at++;
    } else if (/^--(git-dir|work-tree)=/.test(arg)) dir = null;
  }
  if (at >= args.length) return;
  const sub = args[at]!;
  const rest = args.slice(at + 1);
  const { scope, repo, warn, plain, afterOr, at: script } = walk;
  walk.visit(kind, sub, { scope, repo, warn, dir, recurse, args: rest, plain, afterOr, walk: script });
  queueGitRuns(walk, dir, sub, rest);
}

// Judges every git among the words, since one before the real one may also be
// spelt git.
function findGit(walk: Walk, kind: 'loose' | 'text', words: string[], from: string | null): void {
  words.forEach((word, i) => {
    if (isGit(word)) readGit(walk, kind, words.slice(i + 1), from);
  });
}

function readCommand(walk: Walk, head: string, args: string[], envDir: boolean): void {
  const { scope } = walk;
  const from = envDir ? null : scope.dir;
  if (head === 'cd' || head === 'pushd') {
    while (['-L', '-P', '-e', '--'].includes(args[0]!)) args.shift();
    scope.dir = resolveDir(scope.dir, args[0] ?? shellHome());
  } else if (head === 'popd') scope.dir = null;
  else if (isGit(head)) readGit(walk, walk.at > 0 ? 'script' : 'run', args, from);
  else if (/^(bash|sh|zsh|dash|ksh|su|\/.*\/(bash|sh|zsh))$/.test(head)) queueShell(walk, args);
  else if (head === 'eval') {
    if (args.length > 0) walk.queue.push({ text: args.join(' '), dir: scope.dir });
  } else if (baseName(head) === 'ssh') queueSsh(walk, args);
  else findGit(walk, 'loose', [head, ...args], from);
}

// One segment: past wrappers and assignments, then the command itself.
function readSegment(walk: Walk, raw: string[]): void {
  const words = withoutRedirects(raw);
  const here = walk.scope.dir;
  let at = 0;
  let envDir = false;
  while (at < words.length) {
    const word = words[at]!;
    if (PREFIX_WORD.test(word)) {
      envDir ||= /^GIT_(DIR|WORK_TREE)=/.test(word) && word !== 'GIT_DIR=.git';
      at++;
    } else if (Object.hasOwn(WRAPPERS, baseName(word))) at = skipWrapper(walk, baseName(word), words, at + 1);
    else break;
  }
  const [head, ...args] = words.slice(at);
  walk.plain = at === 0 && walk.depth === 0;
  if (head !== undefined) readCommand(walk, head, args, envDir);
  if (raw.length > 0) walk.afterOr = false;
  // A wrapper changes directory for its own command only; cd stays.
  if (!['cd', 'pushd', 'popd'].includes(head ?? '')) walk.scope.dir = here;
}

// What a substitution prints, for the two whose answer is the current directory.
function substitution(words: string[], dir: string | null): string | null {
  if (dir === null) return null;
  const text = words.join(' ');
  if (text === 'pwd') return dir;
  return text === 'git rev-parse --show-toplevel' ? (gitOut(dir, ['rev-parse', '--show-toplevel'])?.trim() ?? null) : null;
}

function walkScript(walk: Walk, script: Script): void {
  walk.scope = { dir: script.dir, stash: 0, top: '', addAll: '', committed: [] };
  walk.depth = 0;
  walk.afterOr = false;
  walk.repo.broke = false;
  const frames: { words: string[]; scope: Scope; afterOr: boolean }[] = [];
  let words: string[] = [];
  let glue = false;
  let tick = false;
  const run = () => {
    readSegment(walk, words);
    words = [];
  };
  const push = () => {
    frames.push({ words, scope: { ...walk.scope }, afterOr: walk.afterOr });
    words = [];
    walk.depth = frames.length;
  };
  const pop = () => {
    const value = substitution(words, walk.scope.dir);
    run();
    const frame = frames.pop();
    if (!frame) return;
    ({ words } = frame);
    walk.scope = frame.scope;
    walk.afterOr = frame.afterOr;
    walk.depth = frames.length;
    // A branch moved inside stays moved, whatever the outer chain believed.
    if (walk.repo.broke) walk.scope.safe = undefined;
    // The word the substitution stood in ends in the $ that marked it.
    const last = words.at(-1);
    if (value !== null && last?.endsWith('$')) words[words.length - 1] = last.slice(0, -1) + value;
  };
  for (const item of tokenize(script.text, walk.warn)) {
    if ('text' in item) findGit(walk, 'text', item.text, item.away ? null : walk.scope.dir);
    else if ('words' in item) {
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
      Object.assign(walk.scope, { stash: 0, addAll: '', committed: [], safe: undefined });
      walk.repo.broke = false;
      if (item.op === '||') walk.afterOr = true;
    }
  }
  run();
}

// Walks the command segment by segment, following `cd` and `git -C`. Returns why
// something could not be judged, or ''.
export function walkGit(command: string, cwd: string, visit: Visit): string {
  let note = '';
  const walk: Walk = {
    scope: { dir: cwd, stash: 0, top: '', addAll: '', committed: [] },
    repo: { unstaged: new Set(), added: [], switched: false, broke: false },
    warn: (why) => void (note = why),
    visit,
    queue: [{ text: command, dir: cwd }],
    at: 0,
    depth: 0,
    plain: false,
    afterOr: false,
  };
  // The queue grows as scripts handed to another shell are met.
  for (let at = 0; at < walk.queue.length; at++) {
    walk.at = at;
    walkScript(walk, walk.queue[at]!);
  }
  return note;
}
