import type { PluginInput } from '@opencode-ai/plugin';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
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

const PUSH_VALUE_FLAGS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

interface PushSegment {
  remote: string;
  dests: string[];
}

// One entry per `git ... push` segment (split on ; && || | & newline). The
// remote is the first positional after `push` ('' for the implicit upstream)
// and the rest are refspecs reduced to the branch they update. Push options
// and --repo/--receive-pack/--exec take a value that is not a remote.
// Branch protection guards the canonical repo (origin); pushes naming a
// different remote are mirror syncs of refs that already went through review.
function pushSegments(command: string): PushSegment[] {
  const segments: PushSegment[] = [];
  for (const seg of command.split(/[;&|\n]/)) {
    const t = seg.trim().split(/\s+/);
    const gi = t.findIndex((tok) => /(^|\/)git$/.test(tok));
    if (gi < 0) continue;
    let pi = -1;
    for (let j = gi + 1; j < t.length; j++) {
      if (t[j] === 'push') {
        pi = j;
        break;
      }
      if (!t[j].startsWith('-')) break;
      const next = t[j + 1];
      if (next !== undefined && !next.startsWith('-') && next !== 'push') j++;
    }
    if (pi < 0) continue;

    let remote: string | undefined;
    const dests: string[] = [];
    let endOpts = false;
    for (let k = pi + 1; k < t.length; k++) {
      const tok = t[k];
      if (!endOpts && tok === '--') {
        endOpts = true;
        continue;
      }
      if (!endOpts && tok.startsWith('-')) {
        if (PUSH_VALUE_FLAGS.has(tok)) k++;
        continue;
      }
      if (remote === undefined) {
        remote = tok;
        continue;
      }
      let d = tok.replace(/^\+/, '');
      if (d.includes(':')) d = d.slice(d.indexOf(':') + 1);
      dests.push(d.replace(/^refs\/heads\//, '').toLowerCase());
    }
    segments.push({ remote: remote ?? '', dests });
  }
  return segments;
}

function pushesToOrigin(segments: PushSegment[]): PushSegment[] {
  return segments.filter((s) => s.remote === '' || s.remote === 'origin');
}

function isGitPushToProtected(command: string): boolean {
  const protectedNames = PROTECTED_BRANCHES.map((b) => b.toLowerCase());
  return pushesToOrigin(pushSegments(command)).some((s) => s.dests.some((d) => protectedNames.includes(d)));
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

      if (isAllowedRepo(ctx.directory)) return;

      if (isGitPushToProtected(stripped)) {
        throw new Error(
          `BLOCKED: Pushing directly to a protected branch (${PROTECTED_BRANCHES.join('/')}) is forbidden.\n` +
            `Create a feature branch and raise a PR instead.`,
        );
      }

      if (pushesToOrigin(pushSegments(stripped)).length > 0) {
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
