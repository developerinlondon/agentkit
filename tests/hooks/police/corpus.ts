// Inputs every Bash police and police-batch.sh are run over, old tree against
// new. Each police has at least one input it refuses and one it lets through;
// the rest probe what the builtin rewrite could get wrong: case, quoting,
// heredocs, chains, leading dashes, bytes beyond ASCII, odd payloads.

export interface Case {
  name: string;
  command?: string;
  // The whole stdin, for payloads that are not a plain Bash call.
  raw?: string;
  configured?: boolean;
  repo?: 'tastes' | 'stale';
  env?: Record<string, string>;
}

const KELVIN = '\u212A';

const GIT: Case[] = [
  { name: 'harmless git -C', command: 'git -C {repo} rev-parse HEAD' },
  { name: 'git status', command: 'git status' },
  { name: 'force push', command: 'git push --force origin feat' },
  { name: 'force push, mixed case', command: 'GIT PUSH -F origin feat' },
  { name: 'push to main', command: 'git push origin main' },
  { name: 'push option naming main', command: 'git push -o merge_request.target=main origin feat' },
  { name: 'push in a chain', command: 'make test && git push origin main; echo done | cat' },
  { name: 'push to a mirror', command: 'git push mirror main' },
  { name: 'stale push allowed inline', command: 'AGENTKIT_ALLOW_STALE_PUSH=1 git push origin feat' },
  { name: 'no-verify', command: 'git commit -m "wip" --no-verify' },
  { name: 'commit on main', command: 'git commit -m "fix: thing"' },
  { name: 'attribution trailer', command: 'git commit -m "fix\n\nCo-Authored-By: Bot <bot@example.com>"' },
  {
    name: 'attribution in a heredoc',
    command: "git commit -F - <<'EOF'\nfix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nEOF",
  },
  { name: 'heredoc, unquoted tag', command: 'cat <<EOF\ngit push --force\nEOF' },
  { name: 'annotated tag', command: 'git tag -a v1.2.1 -m "release"' },
  { name: 'branch after cd', command: 'cd {repo} && git checkout -b feat/x' },
  { name: 'switch -c, mixed case', command: 'git SWITCH -c Feat' },
  { name: 'wip cap inline', command: 'AGENTKIT_BRANCH_WIP_MAX=3 git checkout -b two' },
  { name: 'wip cap typo', command: 'AGENTKIT_BRANCH_WIP_MAX=bogus git checkout -b three' },
  { name: 'shared branch inline', command: 'AGENTKIT_ALLOW_SHARED_BRANCH=1 git switch -c other' },
  { name: 'pull', command: 'git pull --ff-only' },
  { name: 'checkout a file', command: 'git checkout -- README.md' },
  { name: 'push inside quotes', command: 'echo "git push --force origin main"; ls' },
  { name: 'push inside single quotes', command: "echo 'git push origin main' | wc -l" },
  { name: 'escaped quote', command: 'echo "a \\" git push --force \\" b"' },
  { name: 'word push in a pipe', command: 'ls | grep push' },
  { name: 'leading -n', command: '-n git push origin main' },
  { name: 'leading -e with an escape', command: '-e git \\x70ush --force origin main' },
  { name: 'two -C', command: 'git -C /tmp/a status; git -C {repo} status' },
  { name: 'two cd', command: 'cd /tmp; cd {repo}; git status' },
  { name: 'cd to an echo option', command: 'cd -n && git status' },
  { name: 'cd with tab', command: 'cd\t{repo}\t&& git log -1' },
  { name: 'commit through -C', command: 'git -C {repo} commit -m x' },
  { name: 'commit after two -C', command: 'git -C {elsewhere} log -1; git -C {repo} commit -m x' },
  { name: 'commit after two cd', command: 'cd {elsewhere}; cd {repo}; git commit -m x' },
  { name: 'commit after cd to an echo option', command: 'cd -n && git commit -m x' },
  { name: 'commit elsewhere', command: 'cd {elsewhere} && git commit -m x' },
  { name: 'multi-line', command: 'git add -A\ngit commit -m x\ngit push origin main' },
  { name: 'non-ASCII text', command: 'echo café && git status' },
  { name: 'long s', command: 'git \u017Ftatus' },
  { name: 'non-ASCII push', command: 'git push --force origin caf\u00E9' },
  { name: 'push to ORIGIN', command: 'git push ORIGIN main' },
  { name: 'long s spelling push', command: 'git pu\u017Fh --force origin main' },
  { name: 'echo escapes under xpg_echo', command: 'git \\x70ush --force origin main', env: { BASHOPTS: 'xpg_echo' } },
  { name: 'heredoc tag eating a quote', command: "cat <<EOF' && git push --force origin main && echo '" },
  { name: 'pull beside a gone branch', command: 'git pull --ff-only', repo: 'stale' },
  { name: 'branch beside a gone branch', command: 'git checkout -b next', repo: 'stale' },
  { name: 'status beside a gone branch', command: 'git status', repo: 'stale' },
  { name: 'gh write with attribution', command: 'gh pr comment 3 --body "Generated with [Claude Code]"' },
];

const OTHERS: Case[] = [
  { name: 'issue with no disposition', command: 'gh issue create --title x --body "no reason given"' },
  { name: 'issue with a disposition', command: 'gh issue create --title x --body "Disposition: in-progress — golden run"' },
  { name: 'issue, mixed case', command: 'GH ISSUE CREATE --title x --body y' },
  { name: 'glab issue', command: 'glab issue create -t x -d "Disposition: owner-request — the owner asked"' },
  {
    name: 'two advisories at once',
    command: 'AGENTKIT_BRANCH_WIP_MAX=bogus git checkout -b three && gh issue create --title x --body "Disposition: in-progress — golden run"',
  },
  {
    name: 'refusal beside an advisory',
    command: 'AGENTKIT_BRANCH_WIP_MAX=bogus git checkout -b four && gh issue create --title x --body "no reason given"',
  },
  { name: 'issue via REST', command: 'gh api -X POST repos/o/r/issues -f title=x -f body=y' },
  { name: 'kubectl stage', command: 'kubectl apply -f stage.yaml' },
  { name: 'kubectl read', command: 'kubectl get pods -A' },
  { name: 'kubectl, mixed case', command: 'KUBECTL CREATE -f Promotion.yaml' },
  { name: 'Kelvin-sign kubectl', command: `${KELVIN}ubectl apply -f stage.yaml` },
  { name: 'npm in a bun repo', command: 'npm install left-pad' },
  { name: 'bun add', command: 'bun add left-pad' },
  { name: 'npm, upper case', command: 'NPM INSTALL left-pad' },
  { name: 'npm allowed inline', command: 'AGENTKIT_ALLOW_PKG=1 npm ci' },
  { name: 'yarn in a chain', command: 'cd {repo} && yarn add x && npm test' },
  { name: 'pages write', command: 'curl -X PUT https://pages.example/api/pages/foo --data @a.html' },
  { name: 'pages read', command: 'curl -s https://pages.example/api/pages/foo' },
  { name: 'bare svg', command: 'bun skills/publish-page/publish.ts page.html --allow-bare-svg' },
  {
    name: 'bare svg allowed inline',
    command: 'AGENTKIT_ALLOW_BARE_SVG=1 bun skills/publish-page/publish.ts page.html --allow-bare-svg',
  },
  { name: 'cargo build', command: 'cargo build --release', configured: true },
  { name: 'cargo version', command: 'cargo --version', configured: true },
  { name: 'docker build', command: 'docker build -t x .', configured: true },
  { name: 'delegated allowed inline', command: 'AGENTKIT_ALLOW_DELEGATED=1 docker build -t x .', configured: true },
  { name: 'pgrep -f', command: 'pgrep -f slot.sh' },
  { name: 'pgrep -f where it self-matches', command: 'pgrep -f slot.sh', env: { AGENTKIT_UNAME: 'Linux' } },
  { name: 'pgrep plain', command: 'pgrep slot' },
  { name: 'glab mr without assignee', command: 'glab mr create --title x --description d' },
  { name: 'glab mr with assignee', command: 'glab mr create --title x --assignee @me --description d' },
  { name: 'pull via REST', command: 'gh api -X POST repos/o/r/pulls -f title=x -f head=a -f base=main' },
  { name: 'gh pr create', command: 'gh pr create --title "Fix x" --body "Closes #1"' },
  { name: 'prose in a PR body', command: 'gh pr create --title x --body "We delve into a rich tapestry."' },
  { name: 'prose in a comment', command: 'gh issue comment 1 --body "The test fails on macOS."' },
  { name: 'release tag at .0', command: 'git tag v1.3.0', repo: 'tastes' },
  { name: 'release tag patch', command: 'git tag v1.3.1', repo: 'tastes' },
  { name: 'wiki commit', command: 'git -C /srv/myorg/docs/wiki commit -m x', configured: true },
  { name: 'other commit', command: 'git -C /srv/other/app commit -m x', configured: true },
];

const PAYLOADS: Case[] = [
  { name: 'empty stdin', raw: '' },
  { name: 'not JSON', raw: 'not json' },
  { name: 'two documents', raw: '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}{"x":1}' },
  {
    name: 'two documents, two commands',
    raw: '{"tool_name":"Bash","tool_input":{"command":"git status"}}{"tool_name":"Bash","tool_input":{"command":"git push --force origin x"}}',
  },
  {
    name: 'Grok payload',
    raw: '{"toolName":"run_terminal_command","toolInput":{"command":"git push --force origin x"},"sessionId":"g"}',
  },
  { name: 'NUL in the command', raw: '{"tool_name":"Bash","tool_input":{"command":"git status\\u0000; git push --force"}}' },
  { name: 'command is an array', raw: '{"tool_name":"Bash","tool_input":{"command":["git","push","--force"]}}' },
  { name: 'trailing newlines', raw: '{"tool_name":"Bash","tool_input":{"command":"git push origin main\\n\\n"}}' },
  { name: 'no cwd', raw: '{"tool_name":"Bash","tool_input":{"command":"git status"}}' },
  { name: 'tool_input cwd', raw: '{"tool_name":"Bash","tool_input":{"command":"git status","cwd":"{repo}"},"cwd":"/"}' },
  {
    name: 'Write tool',
    raw: '{"tool_name":"Write","tool_input":{"file_path":"/tmp/x.md","content":"We delve into a rich tapestry."}}',
  },
  {
    name: 'Edit tool',
    raw: '{"tool_name":"Edit","tool_input":{"file_path":"/tmp/x.md","old_string":"a","new_string":"a tapestry"}}',
  },
];

export const CORPUS: Case[] = [...GIT, ...OTHERS, ...PAYLOADS];

// {elsewhere} is a repository on a feature branch, so a commit there is
// allowed where the same commit in {repo}, on main, is refused.
export function payload(c: Case, repo: string, elsewhere = repo): string {
  const fill = (text: string) => text.replaceAll('{repo}', repo).replaceAll('{elsewhere}', elsewhere);
  if (c.raw !== undefined) return fill(c.raw);
  return JSON.stringify({
    session_id: 'golden',
    transcript_path: '/tmp/golden.jsonl',
    cwd: repo,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: fill(c.command!), description: 'golden' },
  });
}
