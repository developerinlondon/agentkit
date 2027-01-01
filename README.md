# agentkit

Reusable AI agent skills, rules, plugins, hooks, and tools for OpenCode, Claude Code, Codex CLI, Grok CLI, and other AI coding agents.

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## What's Included

### Skills (SKILL.md -- works everywhere via skills.sh)

<!-- generated:skills:start — edit skills/*/SKILL.md, then run scripts/sync-docs-facts.ts -->

| Skill                        | Install                          | Description                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **adversarial-review**       | `--with adversarial-review` only | Falsify a proposed plan or implementation with independent traces, concrete failing inputs, claims verification, scope re-derivation, and lifecycle analysis.                                                                                                                                                                                         |
| **agentauthz**               | always                           | Administer an agentauthz host over its MCP tools (authz_describe, authz_check, authz_grant, authz_grants, authz_revoke, authz_policies, authz_audit_query): read the descriptor before touching vocabulary, grant curated policies bounded down, probe-check both directions after every change, verify in the audit trail.                           |
| **architect**                | always                           | Study a system and produce living architecture documentation — explanatory pages with high-quality diagrams.                                                                                                                                                                                                                                          |
| **autonomous-workflow**      | always                           | Proposal-first development workflow with commit hygiene and decision authority rules.                                                                                                                                                                                                                                                                 |
| **clickup-task-lifecycle**   | `--with clickup`                 | DEPRECATED, use neutron-work-lifecycle: Neutron replaces ClickUp, and this skill goes when ClickUp is cancelled.                                                                                                                                                                                                                                      |
| **code-quality**             | always                           | Code quality standards: warnings-as-errors, no underscore prefixes for unused vars, mandatory test coverage.                                                                                                                                                                                                                                          |
| **content-creator**          | `--with marketing`               | Write what a company publishes — posts, emails, long-form, landing copy — in that company's voice, against a brief rather than a topic.                                                                                                                                                                                                               |
| **context-budget**           | always                           | Keep agent session context small to stop token drain and slow replies.                                                                                                                                                                                                                                                                                |
| **designer**                 | always                           | Design and build bespoke, self-contained HTML pages at artifact grade — design docs, product design briefs (PDs), proposals, reports with UI mockups.                                                                                                                                                                                                 |
| **diagram**                  | always                           | Craft high-quality diagrams — hand-drawn Excalidraw sketches, D2 technical figures, or, for Hugo docs sites, YAML specs rendered at build time by the agentkit hugo/diagrams module.                                                                                                                                                                  |
| **documentation**            | always                           | Documentation standards: surface-aware diagrams (build-time specs on Hugo docs sites, Mermaid where other markdown renders, ASCII for terminals and diffs), structured plan format, compact tables for comparisons.                                                                                                                                   |
| **github-issue-lifecycle**   | always                           | Issue-first workflow and lifecycle hygiene for GitHub: every piece of work runs against an issue, Projects v2 status stays current on every touch, PRs reference issues without triggering auto-close, and issues close with a verification note.                                                                                                     |
| **gitlab-issue-lifecycle**   | always                           | Issue-first workflow and lifecycle hygiene for GitLab: every piece of work runs against an issue, work-item statuses stay current on every touch, MRs reference issues without auto-closing, and issues close with a verification note.                                                                                                               |
| **gitops-master**            | always                           | GitOps operations master for ArgoCD + Kargo.                                                                                                                                                                                                                                                                                                          |
| **huly-work-item-lifecycle** | `--with workspace`               | Issue-first workflow and lifecycle hygiene for teams tracking work in Huly: every piece of work runs against an issue, statuses stay current on every touch, branches and PRs reference the issue, and issues close with a verification note.                                                                                                         |
| **humanize**                 | always                           | Rewrite text so it reads like a person wrote it — strip AI writing tells (stock vocabulary, significance inflation, negative parallelism, chatbot filler, em-dash pile-ups, formulaic structure) while preserving every fact, claim, and the author's voice.                                                                                          |
| **issue-raiser**             | always                           | Raises well-structured GitLab issues with root cause analysis, proposed solutions, and correct assignees based on git history.                                                                                                                                                                                                                        |
| **meditate**                 | `--with brain`                   | Audit and evolve the project's brain vault — prune stale or low-value notes, surface unstated principles hiding across entries, and cross-check skills against the vault for missed structural enforcement.                                                                                                                                           |
| **model-routing**            | `--with routing`                 | Use when delegating work to subagents or choosing a model for a task, when a session is burning premium-model tokens or a usage limit on mechanical work, or when setting up a cheaper worker model (a DeepSeek-class model behind an Anthropic-compatible endpoint) with a cost ledger.                                                              |
| **neutron-work-lifecycle**   | `--with neutron`                 | Work-item-first workflow for teams tracking work and agent cost in Neutron: every piece of work runs against a Neutron item through the work_* MCP tools, an estimate is written on the item before an agent is dispatched, statuses stay current, runs are logged, and items close with a verification note.                                         |
| **product-intelligence**     | `--with product`                 | Build an evidence-backed product brief from a website, a repository, or supplied documents.                                                                                                                                                                                                                                                           |
| **product-review**           | `--with product`                 | Review a product the way a user meets it — build it, run it, use it — instead of reading a diff.                                                                                                                                                                                                                                                      |
| **project-planning**         | always                           | Structured project planning: break down a new project idea into plan files covering architecture, file structure, and implementation roadmap.                                                                                                                                                                                                         |
| **publish-page**             | always                           | Publish content as a live web page with a stable URL (AgentKit Pages, self-hosted artifacts).                                                                                                                                                                                                                                                         |
| **reflect**                  | `--with brain`                   | Persist learnings from the current session into the project's brain vault — after mistakes, corrections, or notable codebase discoveries, or when wrapping up.                                                                                                                                                                                        |
| **resource-safe-execution**  | always                           | Apply Linux-only deterministic systemd cgroup limits with bounded-run to resource-intensive developer commands.                                                                                                                                                                                                                                       |
| **ruminate**                 | `--with brain`                   | Mine past Claude Code conversations for corrections, preferences, and knowledge that never reached the brain vault.                                                                                                                                                                                                                                   |
| **taste**                    | always                           | Load and maintain tastes — one small markdown file per convention, committed to the repository it governs or kept in your home directory, telling every harness how this owner wants work done.                                                                                                                                                       |
| **test-driven-development**  | always                           | Enforces strict Test-Driven Development (TDD) workflow: RED-GREEN-REFACTOR cycle.                                                                                                                                                                                                                                                                     |
| **uninstall**                | always                           | Remove AgentKit, or one of its skill kits, without hand-deleting files.                                                                                                                                                                                                                                                                               |
| **video-production**         | always                           | Produce short-form video end to end — reference-image hygiene, model selection and cost gating, motion transfer and lipsync, provider traps, multi-pass assembly, audio stems and voice checks, timeline editing, and size-capped publishing.                                                                                                         |
| **wiki-editor**              | always                           | Who is editing in this session, for repos whose commits must name a person (knowledgebases and wikis edited through a shared agent session).                                                                                                                                                                                                          |
| **wip**                      | always                           | Report what was started and not finished in a repository — unmerged branches, dirty worktrees, open merge requests and what holds them, open issues you filed, and plans whose own gaps section still lists untracked work.                                                                                                                           |
| **workspace-diagrams**       | `--with workspace`               | Where a team's diagrams live and how they stay current when the boards are held in an ExcaliDash dashboard: one board per subject in a named collection, referenced by URL from the tracker rather than copied into it, exported as a snapshot for surfaces that cannot reach the dashboard, and drawn only when a picture carries what prose cannot. |

<!-- generated:skills:end -->

### Rules (auto-loaded by file glob match)

| Rule                     | Glob                                            | Description                                                                |
| ------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------- |
| **consent-protocol**     | `**/*`                                          | Stop after asking a question -- never act and ask in the same turn         |
| **credential-bootstrap** | `gitops/**/*.yaml`                              | OpenBao + ESO credential bootstrap pattern for GitOps apps                 |
| **coding-standards**     | `**/*.{ts,py,go,rs...}`                         | Enforces DRY, modularity, and focused functions proactively                |
| **comment-discipline**   | `**/*.{ts,py,go,rs,sh,yaml,toml,Dockerfile...}` | Default to no comments; only WHY when non-obvious                          |
| **issue-tracking**       | `**/*`                                          | File a tracker issue before non-trivial work; close the loop when it ships |
| **writing-discipline**   | `**/*.{md,mdx,markdown,txt}`                    | No AI writing tells: banned stock phrasing, inflation, em-dash pile-ups    |

### Plugins (OpenCode only -- runtime hooks)

| Plugin                 | Description                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **version-police.ts**  | Blocks writing dependency pins that are a major version behind the live registry (stale training-data pins)                      |
| **format-police.ts**   | Auto-formats files on write using dprint                                                                                         |
| **kubectl-police.ts**  | Blocks kubectl create/apply for Kargo CRDs (unconditionally)                                                                     |
| **git-police.ts**      | Blocks commits to main/master, force push, --no-verify, AI attribution, push to protected branches, discards of uncommitted work |
| **coding-police.ts**   | Enforces DRY code, modular files (<1000 lines), short functions, single responsibility, and capped directory file counts         |
| **comment-police.ts**  | Warns on long comment blocks, tutorial-style file headers, PR/plan/closes-#N references, and high comment-to-code ratios         |
| **pkg-police.ts**      | Enforces the project's declared package manager — blocks the other managers' commands                                            |
| **resource-police.ts** | Requires bounded heavy commands on Linux; blocks delegated and undecidable commands everywhere                                   |
| **taste-police.ts**    | Refuses what your own `enforce: block` tastes match, with that taste's remedy and named override — it ships no rules             |

### Runtime hooks (Claude Code; `git-police` also runs in Codex, as does the opt-in review gate)

| Hook                    | Type                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **git-police.sh**       | PreToolUse               | Blocks force push, --no-verify, Co-authored-by trailers, commits to protected branches, stale pushes (feature branch behind the default branch), and commands that would discard uncommitted work (`reset --hard`, forced checkout/switch, directory-wide checkout/restore, `clean -f`; override `AGENTKIT_ALLOW_DISCARD=1`)                                                                                                                                                                                                                                |
| **issue-police.sh**     | PreToolUse               | Blocks `gh`/`glab` issue creation with no body, an unfilled template, or a `Disposition:` line that is not `in-progress`, `owner-deferred`, `owner-request`, or `blocked-by` with non-empty text — labels like `follow-up` or `tech debt` are refused, not just an absent line. Off per session (`AGENTKIT_SKIP_HOOKS=issue-police`)                                                                                                                                                                                                                        |
| **kubectl-police.sh**   | PreToolUse               | Blocks kubectl create/apply on Kargo CRDs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **format-police.sh**    | PostToolUse              | Auto-formats files after edit/write using dprint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **coding-police.sh**    | PostToolUse              | Enforces DRY code, modular files (<1000 lines), short functions, single responsibility, and capped directory file counts                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **pkg-police.sh**       | PreToolUse               | Enforces the project's declared package manager — blocks the other managers' commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **resource-police.sh**  | PreToolUse               | With `jq`, `awk`, and `cat`, requires `bounded-run` for heavy commands on Linux and blocks delegated or undecidable commands on every platform; warns and fails open when a parser dependency is missing                                                                                                                                                                                                                                                                                                                                                    |
| **prose-police.sh**     | PostToolUse + PreToolUse | Blocks AI writing tells in the ADDED prose of markdown/text writes and in inline `gh`/`glab` `--body`/`--title` text — stock vocabulary, significance inflation, negative parallelism, chatbot filler, em-dash pile-ups. Off per session (`AGENTKIT_SKIP_HOOKS=prose-police`), per repo (`git config agentkit.prosepolice.enabled false`), or globally (`enabled: false` under `prose-police:` in config.yaml)                                                                                                                                              |
| **editor-police.sh**    | PreToolUse               | In repos listed under `editor-police.repos`, refuses a `git commit` until the session has said who is editing (`wiki-editor set`) and the commit carries that person as an `Edited-by` trailer, so knowledgebases edited through one shared session still name the human on every page. Off per session (`AGENTKIT_SKIP_HOOKS=editor-police`)                                                                                                                                                                                                               |
| **chime.sh**            | Notification/Stop        | Audible nudge when Claude needs you: springy boing on permission prompts/questions, soft ping when a turn finishes. Mute: `touch ~/.claude/.chime-off` or `CLAUDE_CHIME=0`                                                                                                                                                                                                                                                                                                                                                                                  |
| **taste-police.sh**     | PreToolUse               | Refuses a command matching one of your own tastes at `enforce: block`, using that taste's `remedy` and its named override. The rules are your files, not this hook: it reads `.agentkit/tastes/` (the repository's own, with each declared source snapshotted under `.agentkit/tastes/external/`) and `~/.agentkit/tastes/`, resolves them project > external > user, and enforces nothing when `taste.enabled` is false. Needs `bun`; without it, it reports UNCHECKED rather than allowing quietly                                                        |
| **mr-police.sh**        | PreToolUse               | Blocks opening a new MR while this session already has an open MR on the repo — stops unmerged MRs from stacking up                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **wait-police.sh**      | Stop                     | Blocks ending the turn while a subagent or background task is still running and no bounded poll is armed. Liveness is read from the session transcript; it names what is live and the `wait-for` poll to arm. Off per session (`AGENTKIT_SKIP_HOOKS=wait-police`), per repo (`git config agentkit.waitpolice.enabled false`), or globally (`enabled: false` under `wait-police:` in config.yaml)                                                                                                                                                            |
| **selfmatch-police.sh** | PreToolUse               | Blocks `pgrep -f`/`pkill -f` with a pattern that matches its own shell: the Bash tool runs `bash -c '<command>'`, so a `while pgrep -f x` loop never ends. A pattern that does not match the command text (`'[x]yz'`) clears it. Off per session (`AGENTKIT_SKIP_HOOKS=selfmatch-police`), per repo (`git config agentkit.selfmatchpolice.enabled false`), or globally (`enabled: false` under `selfmatch-police:` in config.yaml)                                                                                                                          |
| **dispatch-police.sh**  | PreToolUse (Agent\|Task) | Warns when an agent spawn names no work item (`NC-135`, `#12`, `owner/repo#12`) or carries no `Estimate: $X` / `Budget: about $X` line, so the agent creates the item and logs the estimate first. `mode: refuse`, or a `refuse_from` date that has arrived, turns the warning into a refusal. Ships in the `neutron` kit; acts only where a Neutron project is named. Fails open. Same three off switches under the name `dispatch-police`                                                                                                                 |
| **session-police.sh**   | UserPromptSubmit         | Warns when the session transcript passes 40 MB (`warn_mb`), once per 10 MB band, so the agent tells the user to hand off to a fresh session before the client freezes. Reads the file size only. Same three off switches under the name `session-police`                                                                                                                                                                                                                                                                                                    |
| **review-police.sh**    | PreToolUse               | Allows one standalone `gh pr merge`/`glab mr merge` only when evidence covers the forge's exact source and target; direct REST/GraphQL/MCP and compound/wrapped merges are refused. Strict policy comes from the target commit, risk comes from commit-bound paths, and critical records cannot use local consent. NOT security — forge protections are the trust boundary. Ships only with the explicit `adversarial-review` kit (`--with adversarial-review`); which severities block is configurable via `gate.blocking_severities` in the target policy |

`git-police` reads pushes and commits from the command text too. It does not follow a script file, a
`bash` script piped in, an alias, a branch or path held in a variable, or a script built by another
program; a directory it cannot know is reported UNCHECKED. `echo git push origin main` is refused.
The stale-branch check before a push and the rules at branch creation still use one directory for the
whole command. A switch to another branch counts only when it is a plain `git checkout` or
`git switch` joined by `&&` and not directly after `||`. A switch to `main` is remembered even after
`;`, so `git checkout main; git log; git checkout feat/x; git commit` is refused. A later move that
cannot be followed (`-`, `-f`, a variable, a subshell) clears that memory and the branch checked out
is judged, so from a feature branch `git checkout main && git checkout "$B" && git commit` passes
even when `$B` holds `main`. A script fed a heredoc behind `if`,
`while`, `{`, `flock` or `sponge` is not judged. After a visit to `main`,
`git checkout feat || git checkout -b feat && git commit` is refused. `git checkout <ref> --
<file>` naming one untracked file overwrites it without refusal.

The discard rule of `git-police` reads the command text and looks at the tree as it is before the
command runs. It does not see git run inside `bash -c`, `eval`, `ssh` or `submodule foreach`, through
an alias or `trap`, or behind a wrapper it does not know; paths that `xargs` supplies; brace
expansion; `clean.requireForce=false`; `git rm -f`, `checkout-index` or `read-tree`; or a `g\it`
spelling. Apart from `stash`, `add`, `commit` and unstaging, it does not
model what earlier steps of the same command change. It refuses `checkout --theirs -- <dir>` during a
conflict, and a discard after a commit joined by `;` or a new line. Where none of `timeout`,
`gtimeout` and `perl` is found, the bash hooks put no time limit on their git reads and forge
calls.

Codex runs `git-police` before every shell command, and the fail-closed `review-police` route when
the review kit is selected, both through its `PreToolUse` hook interface. The installer preserves
unrelated entries in `$CODEX_HOME/hooks.json` (falling back to `~/.codex/hooks.json`) or
`<project>/.codex/hooks.json`. **Codex does not run a new or changed hook until you trust it:** start
`codex` and open `/hooks` after installing. `codex exec` skips an untrusted hook without saying so;
the interactive TUI should show a "Hooks need review" dialog at startup (read from the 0.180.0 binary
and upstream source, not observed). The installer never writes trust state. It names any hook of
yours that an install or uninstall moves, since trust is tied to position. A project install writes
this machine's absolute path into `.codex/hooks.json`, so do not commit that file. A malformed
`hooks.json` is left untouched with a warning that `git-police` is not active. Hook merging requires `jq`; without it `git-police` is left unwired with a
warning, and an install with the review kit stops. `git-police` judges the directory the command
will run in, which Codex reports even when it differs from the session's. Text typed into a shell
that is already running (`write_stdin`) reaches no hook. `git-police` is placed ahead of the review
gate, so switching the gate never moves it; an install that already had the gate moves the gate once,
and the installer says to trust it again.

The exec policies below also apply, and they are stricter than the hook: `git-police.rules` refuses
`git reset --hard` and `git clean -f`/`-fd` on a clean tree or after a stash in the same command, and
`git push origin main` in a repository listed under `allowed-repos`.

### Policies (Codex CLI -- exec policy)

| Policy                      | Description                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **git-police.rules**        | Blocks force push, --no-verify, direct push to protected branches                                            |
| **kubectl-police.rules**    | Blocks kubectl create/apply on Kargo CRDs                                                                    |
| **coding-police.rules**     | Coding standards guidance + prompts on heredoc/tee writes that may produce oversized files                   |
| **pkg-police.rules**        | Enforces bun as package manager — static policy, so it cannot honor the configured manager                   |
| **delegation-police.rules** | Blocks direct mutating container, service-manager, privilege, and remote prefixes; allows direct diagnostics |
| **resource-police.rules**   | On Linux, blocks direct heavy commands that do not start with the bounded runner                             |

Codex exec policy evaluates literal argv prefixes. It does not recursively parse shell payloads,
skip arbitrary options before a subcommand, or model `service NAME ACTION` with an arbitrary service
name. `delegation-police.rules` covers the direct forms the policy language can represent; Claude
and OpenCode `resource-police` remain the recursive command-analysis paths.

### Instructions (global agent prompts wired into Claude / Codex / OpenCode)

| Instruction                     | Description                                                                                                                                                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **anti-glaze.md**               | Tone and reasoning layer: precise, direct, no sycophancy, explicit confidence levels                                                                                                                                                                                        |
| **coding-discipline.md**        | 11-rule behavioral contract for code work (think first, simplicity, surgical changes, fail loud, …)                                                                                                                                                                         |
| **collaboration-visibility.md** | Progress updates, checkpoint summaries, and compact ASCII diagrams for multi-step work                                                                                                                                                                                      |
| **resource-safety.md**          | Mandatory bounded execution and live-connectivity preservation rules                                                                                                                                                                                                        |
| **review-discipline.md**        | Advisory review mode: one non-authoring reviewer pass for substantive changes, merge on approval. Opt-in via `--with advisory-review` — an instruction costs prompt weight on every session, and a harness that already mandates a reviewer pass would carry the rule twice |
| **wait-discipline.md**          | Never wait on a notification alone: poll the artefact with a deadline, act when the deadline passes, and tell the owner which deadline you are waiting to                                                                                                                   |
| **evidence-gated-review.md**    | Evidence records + merge-gate doctrine (ships only with the explicit `adversarial-review` kit)                                                                                                                                                                              |

### Claude Code plugins (marketplace)

Hooks, skills, and tools ship as Claude Code plugins (ADR #45 — the generic units — MCP tools,
skills, hook scripts — are the source of truth; plugins are convenience wrappers). Add the
marketplace once, then install. The **agentkit** plugin is the recommended Claude bundle: a single
`claude plugin install agentkit` gives you the enforcement hooks, the skills, the Linux-only
bounded runner, and **both** MCP toolchains (assay + infra-tools). The review gate and its
tools ship separately in **agentkit-adversarial-review** — explicit opt-in, never bundled.
Resource execution additionally requires a
configured systemd user manager and the host-provisioned `agent-work.slice`. The
granular **assay** and **infra-tools** plugins remain for à-la-carte installs.

```bash
claude plugin marketplace add developerinlondon/agentkit

# Recommended: everything in one step — hooks + skills + assay + infra-tools MCP
claude plugin install agentkit

# Or à-la-carte — just one toolchain
claude plugin install assay
claude plugin install infra-tools

# Opt-in skill kits ship as their own plugins
claude plugin install agentkit-product

# The review machinery (adversarial-review + merge gate) is explicit opt-in
claude plugin install agentkit-adversarial-review
```

| Plugin                          | Provides                                                                                                                                                                                                                                                                                                              | Source                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **agentkit**                    | Claude bundle: enforcement police hooks, skills, Linux-only `tools/bounded-run`, and both MCP toolchains. Hooks and review tools need `jq`, `git`, `awk`, and `cat`; MCPs need `bun` and `assay`. Linux bounded execution additionally needs cgroup v2, a systemd user manager, and a provisioned `agent-work.slice`. | local `plugins-cc/agentkit/`                                                                  |
| **agentkit-product**            | The `product` skill kit: product-intelligence and product-review. Generated from `skills/KITS` — one plugin per declared kit, `agentkit` being the core one.                                                                                                                                                          | local `plugins-cc/agentkit-product/`                                                          |
| **agentkit-adversarial-review** | The explicit `adversarial-review` kit: adversarial-review skill, the review-police merge gate (fail-closed), and the `review-gate`/`review-profile` tools. Heavyweight review ceremony — install only when you want merges gated.                                                                                     | local `plugins-cc/agentkit-adversarial-review/`                                               |
| **assay**                       | Gated Lua infra toolkit (`assay_run` + `assay_context`) — Kubernetes, ArgoCD, Vault, Prometheus, GitLab, AWS, … through one read-only/approval-gated tool. Requires the `assay` binary on PATH.                                                                                                                       | vendored from [developerinlondon/assay](https://github.com/developerinlondon/assay) `plugin/` |
| **infra-tools**                 | Read-only helm / tofu / git tools (`helm_template`/`helm_list`/`helm_get_values`, `tofu_plan`/`tofu_show`/`tofu_state_list`, `git_log`/`git_diff`/`git_status`/`git_clone_ro`) as a typed MCP server — render charts, preview plans, read git history. Never applies or mutates. Requires `bun` on PATH.              | local `plugins-cc/infra-tools/`                                                               |

**Not in the plugin: the always-on rules and instructions.** Claude Code plugins cannot inject
always-on global context, so the glob-loaded `rules/` and the `instructions/*.md` global prompts
(anti-glaze, coding-discipline, collaboration-visibility, resource-safety) are **out of scope for the plugin** and
are still wired into `~/.claude/CLAUDE.md`, Codex, and OpenCode by `install.sh`. Their
**enforcement**, however, _is_ bundled: the police hooks (`git-police`, `mr-police`,
`format-police`, `coding-police`, `kubectl-police`, `pkg-police`, `resource-police`) run as
PreToolUse / PostToolUse
hooks inside the `agentkit` plugin. These hooks are defense-in-depth command detection; the runner,
aggregate slice, and host service limits are the resource and connectivity boundaries.

## Installation

### Option 1: skills.sh CLI (skills only, all agents)

```bash
npx skills add developerinlondon/agentkit
```

This installs SKILL.md files for your AI agent (Claude Code, OpenCode, Cursor, etc.).

### Option 2: Install globally (all projects)

One line — clones to `~/.agentkit-src` (override: `AGENTKIT_SRC`) and runs the
global install; re-running updates in place:

```bash
curl -fsSL https://raw.githubusercontent.com/developerinlondon/agentkit/main/bootstrap.sh | bash
# with options:  … | bash -s -- --with product
# one URL per kit: …/main/kits/brain | bash   (bootstrap with that kit preselected)
```

**It installs the newest release tag, not `main`.** The bootstrap script itself is
read from `main` — it is one file and a truncated download is a syntax error
rather than a partial install — but the kit it installs is the latest `vX.Y.Z`.
It prints which release it resolved.

`AGENTKIT_REF` overrides that:

```bash
AGENTKIT_REF=main    …   # bleeding edge, unreleased
AGENTKIT_REF=v0.4.3  …   # pin an older release
```

An origin with no release tag stops the install rather than quietly falling back
to `main`.

Piped stdin is not a terminal, so the optional-kit question is skipped —
the curl path installs core only unless you pass `--with <kit>`.

Or clone first and read before running:

```bash
git clone git@github.com:developerinlondon/agentkit.git
./agentkit/install.sh --global
```

**One shared content tree, client adapters by symlink.** Portable units land once under
`~/.agentkit/{skills,rules,instructions,hooks,tools}`. Each client then gets **per-name**
symlinks into that root (never a second full copy):

| Client      | Adapter                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------ |
| OpenCode    | `~/.agents/skills\|rules\|instructions` → `~/.agentkit/…`                                        |
| Claude Code | `~/.claude/skills\|hooks\|tools` → `~/.agentkit/…` (settings still point at `~/.claude/hooks`)   |
| Grok CLI    | `~/.grok/skills\|rules` → `~/.agentkit/…`; instructions also as `~/.grok/rules/*.md` (always-on) |
| Codex CLI   | policies, prompts, hooks, validator, and profile resolver under `$CODEX_HOME` or `~/.codex/`     |

Per-name links mean non-agentkit siblings stay put — OMC skills under `~/.claude/skills/`,
Grok builtins under `~/.grok/skills/`, etc. OpenCode plugins still install as real files under
`~/.config/opencode/plugins/` (runtime TS, not portable units). Tools also land on
`~/.local/bin/`. Instructions are wired into Codex (`developer_instructions`), Claude Code
(`~/.claude/CLAUDE.md` markered blocks), OpenCode (`instructions[]`), and Grok
(`~/.grok/rules/`) idempotently.

Override the shared root with `AGENTKIT_HOME=/path` if needed.

**Skill kits.** `skills/KITS` declares the kits and their membership; a skill with no
entry is in `core`, which always installs. Adding a kit is a manifest entry — the installer,
the plugin generator, and the tests all read it rather than hard-coding names.

```bash
./agentkit/install.sh --global                  # core only (or whatever you chose last time)
./agentkit/install.sh --global --with brain     # + memory vault and tastes
./agentkit/install.sh --global --with product   # + product-intelligence, product-review
./agentkit/install.sh --global --all            # every declared kit
```

A **global** install run bare on a terminal with nothing remembered yet asks about each
optional kit rather than quietly settling for `core`: answer `y` to add one, and anything
else — including a bare enter — declines it. The question goes to `/dev/tty`, so a captured
transcript never swallows it.

Everything else stays unattended, because an unanswered question stops an install rather than
declining for you. The wizard is suppressed when stdin or stdout is not a terminal, when `CI`
is set to anything non-empty (runners hand out ptys, so a terminal is no evidence of a person),
when `--no-prompt` or `AGENTKIT_SKIP_PROMPT` is given, when any kit flag is passed, and when
a selection is already remembered. A detached process whose `/dev/tty` cannot be opened is the
same story: it installs `core`, says so on stderr, and never asks. Project installs never ask either: they persist nothing, so
the answer could not be kept and every run would ask again — pass `--with` there instead.

A global install records the chosen kits in `~/.agentkit/kits`, so a later bare
`install.sh --global` upgrades the same set with no flags to remember — `--with` adds to that
set rather than replacing it, and `--without <kit>` drops one (`core` cannot be dropped). An
unknown kit left in that file is reported and ignored rather than taken as a selection.
Skills already installed from an unselected kit are kept and refreshed: deselection changes
what is chosen, never what is on disk, so an upgrade never removes a skill you are using.
Project installs take kits per invocation and persist nothing.

Each kit also ships as its own Claude Code plugin, generated from the same manifest by
`scripts/sync-cc-plugin.sh`: `agentkit` for core, `agentkit-<kit>` for the rest (so
`agentkit-product`). In `--claude-plugin` mode the installer installs one plugin per selected
kit, and updates a kit plugin you already have even when this run did not select it.

The installer detects `linux`, `darwin`, or `unknown`; `AGENTKIT_PLATFORM` may override detection
with one of those exact values for controlled packaging and tests. Artifacts carrying an
`agentkit:platform` directive are skipped when unsupported, and stale managed copies are removed.
On non-Linux hosts this omits `bounded-run`, its `agentkit-run` alias, and the Codex heavy-command
policy. Linux-only per-session systemd scoping is also skipped. The portable Codex review hook
remains installed. OpenCode still blocks delegated and undecidable commands. The Claude hook does
so when `jq`, `awk`, and `cat` are available; otherwise it warns and intentionally fails open.

### Option 3: Install into a specific project

```bash
./agentkit/install.sh /path/to/your/project
```

Copies skills, rules, and plugins into the project's `.opencode/` directory.

### Option 4: Manual

Copy what you need:

```bash
cp -r skills/gitops-master/ your-project/.opencode/skills/
cp rules/credential-bootstrap.md your-project/.opencode/rules/
cp plugins/version-police.ts your-project/.opencode/plugins/
```

### Grok CLI

Grok loads agentkit **hooks** via Claude settings compatibility (`~/.claude/settings.json`
when `[compat.claude] hooks = true`, the default). Soft guidance (skills/rules/instructions)
is separate. Full install, soft-vs-hard table, and a deny probe:

**[docs/grok.md](./docs/grok.md)**

Police scripts accept both Claude snake_case and Grok camelCase payloads and dual-emit deny
JSON so either harness can block. Matcher aliases alone are not enough.

### Agent review / merge gate

`review-police` resolves the forge's exact source head and current target, loads policy from that
target commit, and validates a context-bound evidence index. The source branch cannot weaken the
policy judging itself. A reviewed merge must be one standalone `gh pr merge` or `glab mr merge`
command carrying that exact head through `--match-head-commit` or `--sha`. GitLab commands must
also pass `--auto-merge=false` so current `glab` does not defer the action. GitHub target-branch
rules are checked and merge-queue targets are refused because current `gh` implicitly defers them.
Direct REST/GraphQL/MCP and compound or wrapped merges are denied because their landing context
cannot be bound safely. Record schemas, bootstrap behavior, evidence obligations, trust limits,
and consent boundaries:

The same review gate is wired into Claude Code, Grok's Claude-compatible hook path, and current
Codex `PreToolUse` hooks. Codex requires an explicit trust review through `/hooks` after the
definition is installed or changed.

**[docs/review-process.md](./docs/review-process.md)**

### Tools

On Linux, global installs place the bounded runner on `~/.local/bin/` and preserve a mirror in
`~/.claude/tools/`. Portable tools install on every supported host.

| Tool                   | Description                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| **agentkit-check**     | Selects Moon targets for a committed branch using local Git rules                                           |
| **agentkit-delivery**  | Calculates elapsed time between recorded PEG milestones and prepares a progress update                      |
| **bounded-run**        | Linux-only direct-argv workload runner for the bounded `agent-work.slice` service                           |
| **review-gate**        | Portable strict review-policy and evidence-record validator used by `review-police`                         |
| **review-profile**     | Resolves configurable review lanes and verification effort for the current task                             |
| **wait-for**           | Portable bounded poll on one artefact: a ref moving, PR checks concluding, a file matching, a URL answering |
| **fix-ascii-boxes.py** | Fixes ASCII box-drawing alignment in markdown files, handles nested boxes inside-out                        |

`bounded-run` fails closed unless the aggregate slice matches its expected limits (default
20G/24G memory high/max, 800% CPU, 1536 tasks; hosts sized differently pin their values in
root-owned `/etc/agentkit/resource-guard.conf`), cgroup v2 is available, and host headroom
checks pass. Its profiles are fixed and tested together with the host configuration
(`agentkit-run` remains as a compat symlink from the tool's previous name):

| Profile   | Memory high/max | CPU | Tasks | Command timeout |
| --------- | --------------- | --- | ----- | --------------- |
| `canary`  | 1G / 2G         | 2   | 64    | 60s             |
| `default` | 6G / 8G         | 2   | 256   | 10m             |
| `compile` | 8G / 12G        | 4   | 512   | 15m             |
| `browser` | 12G / 16G       | 4   | 1024  | 20m             |

Container engines, direct `systemd-run`, and remote execution are not supported containment
targets because they can delegate work outside the transient cgroup.

On Linux, project-only installs expose the runner as `./.claude/tools/bounded-run`. The Claude
plugin bundles it at `$CLAUDE_PLUGIN_ROOT/tools/bounded-run`, and its hook reports that resolved
path when denying an unbounded command. Global installs expose `bounded-run` through
`~/.local/bin`. On non-Linux, OpenCode keeps delegation analysis active without the runner. The
Claude hook does so when `jq`, `awk`, and `cat` are available and otherwise warns before failing
open.

### Focused checks before push

The examples assume a global install. For a project install, invoke
`./.claude/tools/agentkit-check`. The Claude plugin provides
`$CLAUDE_PLUGIN_ROOT/tools/agentkit-check`.

In a trusted checkout with mise and Moon on PATH, map Git pathspecs to test targets.
Use one whitespace-free pattern and one `project:task` per rule.

```bash
git config --local --add agentkit.check 'tools/bounded-run agentkit:test-resources'
git config --local --add agentkit.check 'hooks/* agentkit:test-hooks'
agentkit-check --base origin/main --wait-seconds 30
```

The check compares HEAD to its merge base with the specified ref (default `origin/main`).
Keep the ref fresh. Each matched target runs once in order on a clean checkout. Unmatched
paths run nothing. Required CI checks still apply. A failed target blocks the same
revision and target list until you commit a fix or run with `--retry` after diagnosis.
Usage errors, runner refusals and unavailable commands (64, 69, 75, 126, 127) leave the
failure marker unchanged.

To opt into automatic checks, use `exec agentkit-check --pre-push --base origin/main`
in an executable Git pre-push hook after the shebang. Preserve existing hooks and
provide each consumer the original stdin. Only pushes of the checked-out commit to
branches are supported. Tags and deletions are ignored. The installer leaves hooks alone.

The check keeps the last 128 target attempts in private Git metadata shared by the
checkout's worktrees. It stores a timestamp, ticket key if known, hashed target, outcome
and whole elapsed seconds including any wait. A repeated failure of the same target
triggers a warning, even across revisions. A pass resets the warning. A busy history
file can skip a record with a warning. After an interrupted write, check for a stale
`agentkit-check.history.lock` directory in the common Git directory. Before clearing
a stale lock, confirm that no worktree is writing history. A repeated target failure
can have different causes. Exit codes 64, 69, 75, 126 and 127 are ambiguous because a
command can return a runner error code. These results count separately and leave the
last known result intact.

Checks pick up one unambiguous uppercase key in the branch name. Set `AGENTKIT_ITEM`
explicitly to override it. Run `AGENTKIT_ITEM=APP-42 agentkit-check --summary` to
filter by ticket. Without the variable the summary covers all retained attempts.

### Delivery timing in PEG

Pipe one PEG `show` result to `agentkit-delivery` (Bash and jq). It emits a JSON
`progress` request for the same item. The agent submits this through its approved
connection after verifying the item ID. The tool itself has no network access.

Use `--requested-at 2026-12-30T09:00:00Z` when the original request time is known.
Otherwise the clock starts at ticket creation. The report uses current-round review
advances and links only observed milestones. Record them promptly. Late updates measure
the delay in recording progress too. Treat check time as a separate, potentially
overlapping measurement. The report cannot identify model time or idle time.

### Measuring build contention on Linux

`agentkit-check` uses the sibling `bounded-run` with the default profile and timing
enabled on Linux. Other hosts run `mise exec -- moon run` directly. For other Linux
commands, pass `--wait-seconds N --timing` before `--`. The wait budget (0–86400 seconds,
default zero) applies per command. Only a confirmed busy slot triggers a wait. The
runner checks host limits again before admission and never replays a started command.

Timing writes one JSON record to stderr and, once the runtime directory is known,
appends it to the user's private runtime log (mode 0600, removed with the runtime
directory). It records completion time, profile, wait from first contention including
rechecks, time from admission through service exit, outcome and exit status. It omits
command arguments and output. Sum the durations locally with jq.

```bash
jq -s '{runs: length, wait_ms: (map(.slot_wait_ms) | add), command_ms: (map(.command_ms) | add)}' "$XDG_RUNTIME_DIR/bounded-run.jsonl"
```

These are totals across measured invocations. Parallel work can overlap. They do
not identify model latency or elapsed request-to-delivery time.

## Configuration

Agentkit uses a YAML config file at `~/.config/agentkit/config.yaml` (respects `XDG_CONFIG_HOME`).
The installer creates a default config from `config.example.yaml` on first run.

```yaml
review:
  profile: balanced

git-police:
  branch-protection:
    allowed-repos:
      - brain
      - my-notes
```

### review

Run `review-profile --repo . --risk trivial|standard|critical` before final verification and add
`--release` or `--user-facing` when applicable. It emits the resolved settings and Boolean lane
decisions as JSON. `AGENTKIT_REVIEW_PROFILE` or `--profile` provides a session/task override.

| Profile    | Primary review      | Specialist review | Product review                    | CI evidence | Local checks |
| ---------- | ------------------- | ----------------- | --------------------------------- | ----------- | ------------ |
| `fast`     | non-trivial changes | never             | releases                          | reuse       | affected     |
| `balanced` | non-trivial changes | critical changes  | critical, release, or user-facing | reuse       | affected     |
| `strict`   | every change        | every change      | every change                      | rerun       | full         |

The default is `balanced`: one exact-head adversarial review for ordinary code work, with extra
lanes only when risk or product exposure justifies them. `fast` does not mean unreviewed ordinary
code; it removes the second specialist lane and narrows product review. `strict` preserves the
maximal workflow.

Tune any preset with these keys under `review:`:

| Setting             | Values                                    | Meaning                                                            |
| ------------------- | ----------------------------------------- | ------------------------------------------------------------------ |
| `primary-review`    | `nontrivial`, `always`                    | When the exact-head diff review runs                               |
| `specialist-review` | `never`, `critical`, `always`             | When a second independent specialist runs                          |
| `product-review`    | `never`, `release`, `triggered`, `always` | `triggered` means critical, release, or user-facing                |
| `ci-evidence`       | `reuse`, `rerun`                          | Reuse passed CI bound to the exact source SHA or repeat it locally |
| `local-checks`      | `affected`, `full`                        | Final local verification scope                                     |
| `evidence-note`     | `critical`, `always`                      | When to post a combined durable evidence note                      |

Configuration precedence is command-line profile, `AGENTKIT_REVIEW_PROFILE`, repository profile,
global profile, then `balanced`. Granular global overrides apply after the preset and repository
overrides apply last. Put repository overrides in `.agentkit/config.yaml`; put machine defaults in
`~/.config/agentkit/config.yaml`.

These settings choose workflow effort only. The exact target commit's
`.agentkit/review-policy.json`, protected CI, and forge approvals remain authoritative and can
require checks, product coverage, analyses, or evidence that a local profile would otherwise omit.
Profile activations and merge-gate duration are recorded without repository paths or commands in
`~/.agentkit/review-audit.log`.

### git-police.branch-protection.allowed-repos

Repos listed here are exempt from branch protection rules (direct commits/pushes to main/master
are allowed). Use the repo name (e.g. `brain`) or `owner/name` (e.g. `myorg/brain`). Partial
matches are supported.

### coding-police

All thresholds are configurable:

| Setting                | Default | Description                                                              |
| ---------------------- | ------- | ------------------------------------------------------------------------ |
| `max-file-lines`       | 1000    | Files exceeding this trigger a split warning                             |
| `max-function-lines`   | 100     | Functions exceeding this trigger a decompose warning                     |
| `min-duplicate-lines`  | 6       | Minimum identical consecutive lines to flag as duplicate                 |
| `max-exports-per-file` | 15      | Exports exceeding this trigger a responsibility warning                  |
| `max-dir-files`        | 15      | Directory file count that blocks creating another flat file (0 disables) |
| `exclude-patterns`     | `[]`    | File path substrings to skip (e.g. `generated/`)                         |

`max-dir-files` only fires when a Write **creates a new** source file in a directory already at
or over the cap — editing an existing file in a crowded directory is always allowed. A directory
with mixed concerns (handlers, helpers, types all flat) should split into domain subfolders once
it hits the cap. A homogeneous one-file-per-item collection (`routes/`, `migrations/`) is a
different shape and legitimately outgrows the cap — add it to `exclude-patterns` instead of
raising the cap globally.

## gitops-master Setup

The gitops-master skill needs to know your cluster environment. Create a `.gitops-config.yaml` in
your project root:

```yaml
ssh_command: "MISE_ENV=test mise run server:ssh"
kargo_namespace: "kargo-my-project-test"
argocd_namespace: "infra"
monitoring_namespace: "monitoring"
app_namespace: "my-app-test"
domain: "example.com"
kargo_project: "my-project"
warehouse_name: "platform-apps"
```

If no config file exists, the skill will attempt auto-discovery from the cluster, or ask you for the
values.

## Plugins

Plugins are OpenCode-specific (they use the `@opencode-ai/plugin` TypeScript API). They hook into
OpenCode's tool execution lifecycle to enforce safety and quality gates.

**version-police**: Stops agents from pinning stale dependency versions recalled from training data.
On every write/edit to a dependency manifest it detects the pins that are newly added or changed,
looks each one up against the live upstream registry, and **blocks** the write when a pin is one or
more **major** versions behind the latest release. Minor/patch lag is warned about (logged,
non-blocking).

Supported manifests and registries:

| Manifest                                    | Registry        |
| ------------------------------------------- | --------------- |
| `package.json`                              | npm registry    |
| `Cargo.toml`                                | crates.io       |
| `pyproject.toml`, `requirements*.txt`       | PyPI            |
| `Dockerfile` (`FROM`), `docker-compose.yml` | Docker Hub      |
| `go.mod`                                    | Go module proxy |

Built for hook speed: only diff-changed pins are checked, each lookup has a ~2.5s timeout and
**fails open** on any network error (registry downtime never blocks a write), and results are cached
on disk (`$XDG_CACHE_HOME/agentkit/version-police.json`) for 24h.

**Overrides** (when a pin is deliberate):

- Inline annotation on the pin line (or the line directly above), for any comment-bearing manifest:
  ```toml
  serde = "0.9" # version-police: allow serde -- locked for MSRV
  ```
  `package.json` is JSON and has no comments, so use the config exceptions list instead.
- Config exceptions list in your agentkit config (applies to every manifest, including
  `package.json`) — package names, `*` globs supported:
  ```yaml
  version-police:
    exceptions:
      - serde
      - "@types/*"
  ```

Disable entirely with `version-police.enabled: false` in your config, or by adding `version-police`
to the `AGENTKIT_SKIP_HOOKS` comma-separated env list.

| Platform | File                        | Hook type           |
| -------- | --------------------------- | ------------------- |
| OpenCode | `plugins/version-police.ts` | tool.execute.before |

**format-police.ts**: Auto-formats files after every write/edit using dprint. Auto-discovers the
dprint binary from PATH or mise.

**kubectl-police.ts**: Intercepts bash commands before execution (`tool.execute.before`) and
unconditionally blocks `kubectl create/apply` for Kargo CRDs (Promotion, Stage, Freight, Warehouse).
These poison the Kargo stage state machine when created via kubectl. Read-only commands
(`kubectl get/describe/logs`) and recovery commands (`kubectl delete`) are always allowed.

**git-police.ts**: Intercepts git commands before execution and blocks:

- Commits directly to main/master -- must use feature branches
- Force push (`--force`, `--force-with-lease`) -- rewrites history
- `--no-verify` flag -- bypasses pre-commit hooks and quality gates
- AI attribution trailers (`Co-authored-by`) in commit messages
- Push directly to protected branches -- must use PRs

Repos listed in `git-police.branch-protection.allowed-repos` in your config are exempt from branch
protection rules. See [Configuration](#configuration).

**coding-police**: Enforces coding standards on every file write/edit. Available on all three
platforms (OpenCode plugin, Claude Code hook, Codex policy). Checks:

- File length -- files over 1000 lines must be split into smaller modules by functionality
- Function length -- functions over 100 lines must be decomposed into focused helpers
- Duplicate code -- repeated blocks of 6+ lines must be extracted into shared functions (DRY)
- Export count -- files with too many exports need single-responsibility refactoring (TS/JS only)

| Platform    | File                                 | Hook type          |
| ----------- | ------------------------------------ | ------------------ |
| OpenCode    | `plugins/coding-police.ts`           | tool.execute.after |
| Claude Code | `hooks/claude/coding-police.sh`      | PostToolUse        |
| Codex CLI   | `policies/codex/coding-police.rules` | exec policy        |

All thresholds are configurable via `coding-police` in your config. See [Configuration](#configuration).

**pkg-police**: Keeps one JavaScript/TypeScript package manager per project. It intercepts bash
commands before execution and blocks the other managers, naming the equivalent command in the one
the project does use. A managed invocation is caught anywhere in the command, so
`npm ls && npm install` is blocked too.

`pnpm` and `yarn` are package managers whatever the subcommand, so every `pnpm`/`yarn` command is
blocked. `npm` and `bun` are blocked per subcommand — every one that writes `package.json`,
`node_modules` or the lockfile (`install`, `ci`, `add`, `remove`/`uninstall`/`rm`, `update`, `link`,
`prune`, `dedupe`, `run`, `test`, `init`, `publish`, `create`, `exec`/`x`, and their aliases) plus
`npx`/`bunx`. Read-only queries are deliberately allowed, because they change nothing: `npm ls`,
`npm view`, `npm outdated`, `npm whoami`, and `bun ./script.ts` (bun is also a runtime). `npm pkg`
and `npm version` are allowed as well — they edit manifest fields with no cross-manager equivalent
to suggest. The list is an allow-list of names, not a proof: a subcommand it does not know about
passes.

By default the enforced manager is inferred from the repository's lockfile, found by walking up
from the working directory to the git root:

| Lockfile                     | Enforced manager |
| ---------------------------- | ---------------- |
| `bun.lock` / `bun.lockb`     | bun              |
| `package-lock.json`          | npm              |
| `pnpm-lock.yaml`             | pnpm             |
| `yarn.lock`                  | yarn             |
| none, or several that differ | nothing blocked  |

Set `pkg-police.manager` in your agentkit config to `bun`, `npm`, `pnpm`, or `yarn` to enforce one
everywhere regardless of the lockfile, `auto` for the lockfile default, or `off` to disable the
unit. Quoting the value is fine (`manager: "bun"`), and a value with trailing junk reads as its
first word. An unrecognized name disables the unit rather than guessing. (The older `enabled: false`
still reads as `off`; `manager` wins when both are present.)

Equivalents are mapped across managers, so a blocked `npx tsc` in a pnpm project asks for
`pnpm dlx tsc`, and a blocked `npm i lodash` in a bun project asks for `bun add`.

| Platform    | File                              | Hook type           |
| ----------- | --------------------------------- | ------------------- |
| OpenCode    | `plugins/pkg-police.ts`           | tool.execute.before |
| Claude Code | `hooks/claude/pkg-police.sh`      | PreToolUse          |
| Codex CLI   | `policies/codex/pkg-police.rules` | exec policy         |

Codex exec policies are static and cannot read config or inspect a lockfile, so the Codex unit
enforces bun unconditionally; only the OpenCode plugin and the Claude Code hook are configurable.

Override a single command with `AGENTKIT_ALLOW_PKG=1` when the user explicitly approves a
different package manager.

## Rules

Rules are auto-loaded by OpenCode when you edit files matching their glob pattern. Unlike skills
(which must be explicitly loaded), rules are always-on context.

**credential-bootstrap.md**: Activated when editing `gitops/**/*.yaml`. Provides the full OpenBao +
ESO credential bootstrap pattern -- 3 template files (presync-rbac, presync-bootstrap,
externalsecret) that auto-generate and manage secrets for any GitOps app.

**coding-standards.md**: Proactive context for code files. Sets the mental model for the agent _before_ it starts writing. Defines the 1000-line file limit, 100-line function limit, and DRY requirements.

## Contributing

Set up a clone before anything else:

```sh
bun install   # also installs skills/publish-page, which the test suite loads
bun test
```

That single install is the whole setup. It pulls a nested package too, so a
fresh install is around 230 MB across both `node_modules` directories — the root
one stays 75 MB and `skills/publish-page` holds the rest. Without it three suites
fail, and their errors point at the renderer file rather than at this setup
step.

1. Skills follow the [skills.sh](https://skills.sh) / [agentskills.io](https://agentskills.io) standard
2. Each skill lives in `skills/<name>/SKILL.md` with optional `references/` and `scripts/` subdirs
3. Rules live in `rules/<name>.md` with frontmatter `globs` (OpenCode) and, for file-specific
   rules, `paths` (Claude Code) for auto-loading
4. Plugins live in `plugins/<name>.ts` and implement the OpenCode plugin API
5. Tools live in `tools/<name>` and are standalone executable scripts (Python/Bash)
