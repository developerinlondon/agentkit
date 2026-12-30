# Changelog

Notable changes per release. Newest first. Unreleased work accumulates at the
top and ships with the next tag.

Releasing: bump the PATCH version by default. A minor or major tier requires
the owner's explicit agreement for that specific release, recorded in the
release PR — "publish this" authorizes a release, never the tier. Each release
also tags `hugo/diagrams/v<same version>` on the release commit, so Hugo sites can
pin the diagrams module.

## [Unreleased]

- fix: **`bounded-run` no longer reports success for a command ended by a signal.**
  A workload killed by SIGTERM, SIGINT, SIGHUP or SIGPIPE used to surface as exit 0:
  `timeout` re-raises the signal, and systemd counts those signal deaths as a clean
  finish. The runner now waits on the workload and exits 128+signal (143 for SIGTERM),
  so a stopped build or test run cannot look green. Normal exit codes and the
  time-limit code are unchanged, and input piped into the runner still reaches
  the workload.

## v0.10.1 — 2026-12-30

- Installer tests run up to three files at once. On Linux, each worker pool estimates
  capacity from CPU affinity, cgroup CPU quotas and available process slots.
- `agentkit-check` warns when a target fails repeatedly across revisions. Use
  `--summary` to see recent outcomes and elapsed time by ticket.
- `agentkit-delivery` turns recorded PEG milestones into a progress update.
  Agents can report the time from the original request or ticket creation to verification.

## v0.10.0 — 2026-12-30

This minor release adds a shared pre-push command and new runner options across the
installer and plugin bundles.

- **Run focused Moon checks before pushing.** `agentkit-check` selects targets from local
  Git rules and stops repeated failures on the same revision until an explicit retry.
- **Wait for a bounded-run slot with a deadline.** Optional private timing records
  separate contention from command time. The default still fails fast.
- **Coordinate independent edits and tests.** Shared instructions cover focused checks,
  failure diagnosis and concise handoffs across Codex, Claude Code and Muse.
- **Codex runs git-police before every shell command**, installed by default and independent of the
  review gate. Trust it once under `/hooks`: until then Codex skips it, and `codex exec` does so without saying so. An install that
  already has the review gate has to trust the gate again.
- **The installer keeps the mode of a config file it rewrites**, and leaves a symlinked one linked.
- **Claude Code loads four file-specific rules only when a matching file is touched**, which takes
  about 15 KB out of every session's start. They declared their files with `globs:`, which Claude
  Code ignores; they now carry `paths:` too. `writing-discipline.md` names the kinds of phrase to
  avoid instead of listing them.
- **`git push --all`, `--branches`, `--mirror`, `:` and wildcard refspecs are refused** from any
  branch when they go to origin, since each can update `main`.
- **git-police refuses fewer valid commands.** `git checkout -b <branch> && git commit` passes from
  `main`, a push from `main` is judged by its destination, and a heredoc written to a file that is
  not a script is data. A switch to `main` earlier in the command refuses the commit after it,
  until a later move that cannot be followed; a switch a `||` may skip is not believed.
- **git-police reads more of what runs.** Scripts given to `bash -c`, `sh -c`, `eval`, `ssh`,
  `git submodule foreach` and `git rebase --exec`, commands behind `sudo -u` and other wrappers, and
  what follows nested quoted substitutions. `$PWD` and `$(git rev-parse --show-toplevel)` are read
  as the current directory.
- **The stale-branch check now also sees a bare `git push` followed by a redirect or a pipe.**
- **mr-police asks the forge of the command that creates**, reads quoted paths and values, uses one
  registry key for `--repo` and the origin URL, and gives a forge ten seconds to answer.
- **The discard rule refuses less and misses less.** It no longer counts submodules a command does
  not recurse into, or deletions. It now counts untracked files the target ref would overwrite, a
  staged change that an earlier `reset` or `add` in the same command exposes, `reset --merge`, and a
  stash taken back with `pop`. A commit of everything chained with `&&` passes. See the README for
  what it does not see.
- **git-police stops refusing valid pushes and commits.** A branch whose name contains `main` is
  no longer read as `main`, a `-f` from a later command is no longer a force push, and a commit or
  push is judged in the directory its own segment runs in (UNCHECKED where that cannot be read).
  A `+refspec` is refused as a force push.
- **mr-police no longer exits silently on `gh pr create`.** It asks the forge the command uses,
  counts open GitHub pull requests there, and reports UNCHECKED when a forge cannot answer or the
  hook fails.
- **git-police refuses commands that would discard uncommitted work**: `git reset --hard`, forced
  checkout or switch, `checkout`/`restore` of a directory, glob or `.` with tracked changes under
  it, and `git clean -f` over untracked files. A clean tree, files named one by one and a discard
  chained with `&&` after `git stash` pass. Override with `AGENTKIT_ALLOW_DISCARD=1`. Claude, Muse
  and OpenCode; the `allowed-repos` exemption does not lift it.

## v0.9.12 — 2026-12-25

- **Muse runs one core hook before each tool call.** The launcher groups 12 checks, skips
  shell checks for routine lookups and keeps prose and plan checks for file edits. The
  Neutron dispatch check remains separate. Update the Muse plugin to pick up the change.
- The installer replaces executables by rename. Hook input now works with a closed input
  stream and with restricted access to `/dev/stdin` on macOS.
- Page publishing gives Git and the server separate time limits.

- **`bounded-run` refuses a cargo build whose target folder is on tmpfs**, and its memory refusals
  name the shared memory the work slice holds. Files on tmpfs stay charged to the slice.
  The folder is found as Cargo finds it, config files included; when it cannot be told the
  build runs.

- **`bounded-run` accepts up to 6 slots.** The limit for `SLOTS` in the resource-guard config was 4.

## v0.9.11 — 2026-12-22

- perf(hooks): **a harmless Bash call execs 30 programs across the eleven Bash police instead of
  88, and 4 through the new `police-batch.sh`** (Linux, counted with strace). The police read the payload with one `jq` instead of
  one per field, read stdin without `cat` where the pipe or socket allows, and skip a `grep`, `sed`
  or `awk` when the text provably cannot match it. What every police says is unchanged, which a new
  golden test checks against the previous tree over a corpus of commands. `police-batch.sh` runs any
  set of police in one process for a harness that opts in, such as one under gVisor, where each
  process start costs about 10 ms. The plugin's `hooks.json` still wires each police separately.
- fix(resource-police): **long commands no longer outlast the hook's timeout**, which let them through
  unchecked. On macOS's bash a 200 KB word took 35 s and now takes 2 s, and 7,000 quotes took 30 s
  and now take 0.1 s. A command of 12,000 segments took 12 s and now takes 2 s.
- fix(git-police): **push-to-protected check ignores push-option values and later commands**, so opening a GitLab MR into `main` from a push or a chained `glab mr create` no longer blocks, and `-o` before the remote no longer hides `origin`.
- feat(pages): **the operator's agents publish into the operator's existing account.** Migration
  0010 binds the operator's AgentID tenant to their pre-AgentID account (the one that owns the
  example pages) and lets their agents share. It is idempotent, and does nothing if either side is
  already linked. New accounts still start with agent sharing off.
- fix(install): **skill dependencies survive an install that runs without Bun on `PATH`.** Unattended
  installs (Ansible `become`, `sudo -u <user> -H`, systemd units) now find Bun at `$BUN_INSTALL/bin/bun`
  or `~/.bun/bin/bun`. With no Bun at all, a reinstall keeps the skill's existing `node_modules`
  instead of deleting it, so publish-page and diagram keep working.
- feat(pages): **agents publish to AgentKit Pages as themselves.** `publish.ts` exchanges the
  agent's AgentID key for a short-lived token when `AGENTKIT_PAGES_AGENT` names one, and the
  worker accepts that token for the agent's owner: agents enrolled in the owner's own tenant
  only, only pages the agent published, sharing only once the owner allows it, a per-agent page quota, per-agent and
  per-account write limits, and an audit trail kept 90 days. The owner can hand a page to another
  of their agents from the dashboard. Pages is the AgentID service
  `did:web:agentid.rs:usr_Il35gqa8Ub9DBq8l:a3r447kgdtzp`.
  `publish.ts` no longer follows redirects on its page writes, deletes and share changes, for
  device tokens too: a redirect would carry the token to another host, so it fails instead.
  An agent key whose engine is not `https://auth.agentid.rs` is refused before any exchange.
- feat(rules): **`ui-baseline` rule also points at the `ui-foundation` taste**, and loads for vanilla-JS dashboard and console assets.
- refactor(pages): **the Pages worker typechecks under TypeScript `strict`.** Every function in
  `pages/worker/src` carries JSDoc types against a hand-written `env.d.ts`, and
  `pages/worker/tsconfig.json` turns `strict` on, so CI now rejects an implicit `any` or an
  unchecked null there. No runtime behaviour changes.
- fix: **`bounded-run` closes three gaps in its command-string and wrapper checks.** A busybox applet
  given by path (`busybox /bin/sh -c`) and `hush` are now refused, and a link named `env` that
  points at a forbidden command is refused.
- fix: **`bounded-run` keeps the invoked command name instead of canonicalizing it.** Multicall
  binaries (rustup proxies, mise shims, busybox) dispatch on argv[0], so `~/.cargo/bin/cargo` ran
  as `rustup`. The invoked name and the symlink target are both still checked against the refused
  commands.
- ci: **every TypeScript file under `pages/`, `scripts/`, `skills/publish-page/` and
  `tests/publish-page/` is now typechecked.** Twelve publish-page test files, all of `scripts/` and
  the publish client `publish.ts` sat outside every tsconfig CI runs; they are added, with their type errors fixed, and `scripts/check-ts-coverage.ts` fails CI
  when a tracked `.ts` file there is in no CI tsc project. A change under `skills/` or a plugin's
  skill mirror now reruns the skill byte-identity check in affected mode; it did not before.
- fix(pages): **a deploy that leaves the public examples wrong now fails.** After every worker
  deploy, CI fetches the three examples anonymously and requires 200, and a made-up slug must
  answer 404. `pages/worker/tools/orphans.ts` lists page content left in R2 without an owner
  record; it deletes only slugs named from that list, rechecks each against D1, and needs
  `--confirm`.
- fix(pages): **the three public example pages can no longer be claimed by another account.** They
  had no owner record, so publishing to their slug made any account their owner and replaced them.
  A migration gives them public rows in the operator's account, and publishing to any stored page
  without an owner record is refused, so no rowless content can be claimed again.
- fix(taste): **the tag-sequence git deadline can be widened for tests** with `AGENTKIT_TASTE_GIT_TIMEOUT_MS`; the hook never sets it, so the 3 s cap in use is unchanged. Stub-git tests no longer race the cap on a loaded runner.
- feat(pages): **AgentKit Pages signs in with AgentID.** `account.agentkit.sbs` moves from the
  retiring `auth.assay.rs` to `auth.agentid.rs`. Existing accounts keep their pages, share links,
  invites and device tokens: an AgentID sign-in with the same verified email lands on the same
  account. Sign-in state is now bound to the starting browser, invite grant and revoke share one
  ASCII-case predicate, and the per-account page cap is 1000. A page with no account record is
  now denied instead of served, except three linked pre-account examples. A push to main that
  changes `pages/worker` now deploys it, migrations first, and CI type-checks the worker.
- docs(skills): **`video-production` carries provider traps from real jobs.** Motion transfer and lipsync join the approach guide, plus how to get a source clip into a generator and the Higgsfield and aggregator (SpicyAPI) traps: schema-keyed media roles, `rawUrl` results, HEVC output, trained-character bodies, per-model limits and expiring result URLs.

## v0.9.10 — 2026-12-17

## v0.9.9 — 2026-12-17

- fix(taste): **`git-tag-sequence` reads the tags of the repository the command works in.** It listed the tags of the session's directory, so `git -C <repo> tag` or `cd <repo> && git tag` from another checkout was judged against that checkout's tags and needed the override. It now follows `-C` and `cd` the way the other repository checks do.
- fix(install): **an installed kit leaves only when `--without <kit>` names it.** A kit missing from `~/.agentkit/kits` (lost file, downgrade, unattended run) used to be uninstalled on the next run, tools included. Installed non-explicit kits now stay selected and are re-recorded; explicit kits still need a recorded selection.

## v0.9.8 — 2026-12-17

- fix(install): **installing an older release no longer erases kits it does not know.** The remembered kit set in `~/.agentkit/kits` was rewritten from the kits the installed release declares, so `bootstrap.sh` landing on a tag that predates a kit dropped that kit permanently. Undeclared entries are now carried over unchanged.
- docs: **rule catalogue** page under Reference, generated from `rules/` like the skill catalogue.
- fix(taste): **a blocking taste's refusal is no longer lost when Bun drops the first match posted to the matching thread.** On Bun 1.3.4 a message posted the moment a new thread reports it is up is sometimes never delivered (10 of 21,000 starts on a loaded Mac, one in about 2,000; none when the post waits 20ms), and the thread then never answers. The hook waited the whole 5s start cap and allowed the command as `UNCHECKED`, which failed `tests/taste/target-repo.test.ts` in CI after 5009ms. A match nobody has taken up within 250ms is now posted again, and answers carry the match's id so a second answer to an earlier match cannot be read as the next one's. Under the same load, 13 of 24,000 evaluations wrongly allowed a blocked command before (worst 5004ms) and none of 24,000 after (worst 254ms). Tests drop the first match and delay the thread's answers, and fail against the old behaviour.

## v0.9.7 — 2026-12-17

- fix(ci): **the docs data file is checked against the tree.** CI ran `sync-docs-facts.ts --check` but never `docs/hextra/scripts/facts.ts --check`, which owns `docs/hextra/data/agentkit.json`, so new rules and skills could be missing from the reference tables unnoticed. The check now runs in the docs job, and `rules/` counts as a docs input. Data regenerated.
- feat(rules): **`ui-baseline` rule** points every harness at the `ui-baseline` taste for app UI work, with a required real-browser click-through before UI is called done. `designer` carries the checklist.
- feat(hooks): **`dispatch-police` warns when an agent is spawned without a work item and an
  estimate.** No work item, no dispatch (PD015 section 6): an `Agent` or `Task` spawn must name an
  item (`NC-135`, `#12`, `owner/repo#12`) and carry an `Estimate: $X` or `Budget: about $X` line.
  It warns by default, telling the agent to create or name the item and log `work_estimate` first;
  `mode: refuse`, or a `refuse_from` date that has arrived, makes it a refusal. No refusal date ships:
  the example config sets `mode: warn`. It ships in the opt-in `neutron` kit and acts only where a
  Neutron project is named. Fails open, including on an invalid `ref_pattern`. Off with
  `AGENTKIT_SKIP_HOOKS=dispatch-police`, `enabled: false` under `dispatch-police:`, or
  `git config agentkit.dispatchpolice.enabled false`. New `agentkit_hook_string` helper in
  `hooks/claude/lib/hook-switches.sh` reads free-text config values.
- feat(skills): **`neutron-work-lifecycle`**, in a new opt-in `neutron` kit (`--with neutron`):
  work runs against a Neutron item through the `work_*` tools, the estimate is written before
  dispatch, runs are logged, items close with a verification note. Inert unless
  `agentkit.neutron.project` or the global config names a project.
- chore(skills): **`clickup-task-lifecycle` is deprecated** in favour of `neutron-work-lifecycle`.
  It stays in the opt-in `clickup` kit (it was never in core) until ClickUp is cancelled.

- feat(hooks): **`selfmatch-police` refuses a `pgrep -f` or `pkill -f` that matches its own
  shell.** The Bash tool runs a command as `bash -c '<command text>'`, so that shell's command line
  carries the pattern and a full-command-line match always finds it. Three
  `while pgrep -f "slot.sh 3000"; do sleep 15; done` loops ran for two days after their target
  exited. The refusal names the bracket form (`pgrep -f '[s]lot.sh 3000'`), waiting on the PID, and
  `wait-for --file`. Heredoc bodies, comments and quoted text are tokenised away, so a commit message
  that mentions `pgrep -f` passes. The shell tokenizer `editor-police` used moved to
  `hooks/claude/lib/shell-tokens.sh` so both hooks share it.
- feat(hooks): **`session-police` warns when the session transcript passes 40 MB.** A 55 MB session
  froze its client with the main thread pinned until it was killed. On `UserPromptSubmit` the hook
  reads the transcript's size (never its content) and, once per 10 MB band, tells the agent to warn
  the user and recommend `/compact` or a fresh session. `warn_mb` and `band_mb` under
  `session-police:` in config.yaml, or `AGENTKIT_SESSION_WARN_MB` / `AGENTKIT_SESSION_BAND_MB`.
  The size of the file keeps growing after `/compact`, so a compacted session still gets the next
  band's warning. The warning leads with a fresh-session handoff, since `/compact` does not shrink
  the file.
- fix(hooks): **`review-police` no longer skips a real merge as not-a-merge under load.** Its token
  checks piped `printf` into `grep -q` under `pipefail`; `grep -q` exits on the first match, the
  writer got SIGPIPE, and `has pr && has merge` read false. Every hook now matches with a
  here-string, and a test refuses any `printf|echo ... | grep -q` pipe in `hooks/claude/`.
- fix(hooks): **`mr-police`, `issue-police`, `kubectl-police` and `git-police` no longer fail open on
  a large command.** `x=$(... | head -1)` and `echo | sed | grep -q` under `pipefail` exit 141 once
  the consumer leaves early, and the harness reads a non-zero exit as allow: a REST pull-request
  POST with a heredoc body over 32 KB went through unassigned. The lookups tolerate the SIGPIPE, the
  token matchers in `review-police` no longer need a temp file (an unwritable `$TMPDIR` made `has`
  read false), and the static guard now scans every producer, joined continuation lines, `head -1`
  and the plugin copies.
- fix(hooks): **`selfmatch-police` sees through more wrappers and no longer trips on `^`.** It
  now skips `timeout --signal`, `sudo --user`, `env -u`, `exec -a`, `stdbuf`, `setsid`, `ionice`,
  `chrt`, `doas` and `xargs`, and allows a pattern with a `^` anchor, which grep applies per line but
  pgrep applies to the whole command line. `issue-police` matches required labels as literal names.
- fix(install): **the settings merge keeps other tools' `UserPromptSubmit` hooks.** It already
  appended to `SessionStart` instead of replacing it; `UserPromptSubmit` now gets the same
  treatment, so wiring `session-police` does not unwire a keyword detector or similar.
- feat(routing): **a skill and a tool for sending mechanical work to a cheaper model without
  lowering the bar, in a new opt-in `routing` kit.** `--with routing` installs the `model-routing`
  skill and the `cheap-worker` tool; a default install gets neither, because the worker's endpoint
  is a third party that sees the code in scope. The skill gives the rubric for which tier takes a
  task (cheap worker, Sonnet, Opus), the escalation triggers, four quality gates, how to brief a
  worker, and how to report measured savings. `cheap-worker` runs Claude Code against any
  Anthropic-compatible endpoint with a slim config dir (`claude`), runs one headless job and
  appends a ledger line (`run`), sums the ledger against a labelled reference tier (`savings`),
  writes the worker's `CLAUDE.md` (`init`), and prunes old run output (`prune`). Endpoint, model,
  key and prices come from `CHEAP_WORKER_*` variables or a config file that is parsed, never
  sourced. The key is an environment variable or the output of a command you name. `run --model`
  picks a model per job and prices it from a table, with cache writes priced on their own; a model
  or job with no price or usage data is ledgered as unpriced, never free. `run --env` passes
  variables to the worker without a command prefix, and refuses ones that would redirect it or
  steer its shell. Every launch drops ambient provider credentials, sets
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` so the worker's Bash commands cannot read the key, refreshes
  a managed `CLAUDE.md` block that `@`-imports every agentkit rules file, and `run` refuses a worker
  config with no `PreToolUse` hooks unless told otherwise. `savings` counts saved dollars from
  successful jobs only and reports failed spend on its own.
- fix(taste): **a loaded machine no longer turns a blocking taste's refusal into an allow.** The
  250ms match deadline started before the matching thread had, so on a slow start the match was
  skipped as "did not finish" and the command ran. The deadline now starts only once the thread
  has reported it is up, and the start has its own 5s cap. A taste that still cannot be applied,
  because its pattern outruns the deadline or the thread cannot start, is reported as `UNCHECKED:
  ... The command was allowed`, the wording used for every other unknown. Tests delay the thread's
  start past the deadline and past the cap and fail against the old behaviour.

## v0.9.6 — 2026-12-06

- feat(bounded-run): **a host can run up to four bounded commands at once.** An optional `SLOTS`
  key in root-owned `/etc/agentkit/resource-guard.conf` (an integer from 1 to 4, 1 when absent)
  sets how many may run concurrently. Each command takes the first free slot lock inside its
  transient unit and exits 75 when all are taken, as the single lock did. Slot 1 keeps the old
  `agentkit-run.lock` name, so a runner from before this change still excludes a new one; slots 2
  and up use `agentkit-run.lock.2` to `.N`. A lock that cannot be opened now fails with 69 instead
  of reading as busy. Every command still lands in the same `agent-work.slice`, so the aggregate
  memory and CPU ceiling is unchanged, and the host headroom check still runs per command. A value
  outside 1 to 4 fails closed. Hosts without the key keep exactly one slot. `bash` joins the
  root-owned control binaries the preflight verifies, since it picks the slot inside the unit.
  Upgrade every `bounded-run` copy on a host before adding `SLOTS`: older builds die on it as an
  unknown key.

## v0.9.5 — 2026-11-12

v0.9.4 was tagged but never published: its tag run failed on the fix below, so no GitHub
Release or docs went out. v0.9.5 carries every v0.9.4 entry plus this fix.

- fix(release): **a release commit that also carries the diagrams module tag resolves to the
  release.** Each release tags `hugo/diagrams/vX.Y.Z` on the same commit as `vX.Y.Z`, and
  `git describe --tags` prefers the newer of two annotated tags. On v0.9.4 it named the module
  tag: the install stamp read `hugo/diagrams/v0.9.4`, and the docs build stopped with
  `versions: hugo/diagrams/v0.9.4 is not a version this script understands`. The install stamp,
  the docs version list and the marketing site's version now describe only `v[0-9]*` tags. Tests
  put both tags on one commit, with the module tag newer, and fail against the old resolvers. A
  guard fails any `git describe --tags` in the repo that is not limited to release tags.

## v0.9.4 — 2026-11-12

Tagged, never published. These changes ship in v0.9.5.

- fix(taste): **a judgment with almost no budget left says the budget ran out, not that git
  failed.** The shared 5000ms judgment budget granted whatever was left, so a judgment that
  started with a few milliseconds remaining ran `git diff` under that deadline and was reported
  as `git could not be run … — no output`. Below 1000ms left, the budget now grants nothing and
  the judgment reports the budget-spent notice without starting git or the provider. A git or
  provider step that times out because the budget clamped it below its own cap reports the
  budget as spent too; a timeout at the step's own cap, or a provider error, still names git or
  the provider. A timeout counts as the budget's only when the budget cut the step's deadline
  by at least 100ms; within that, it is timer jitter and the step's own timeout. On the
  merge-request occasion, a git call that gives no answer while finding the target branch is
  reported as itself, budget or git, instead of as `no default branch to compare against`, and
  is not followed by further git calls that would blame the budget for it. The notice no
  longer claims an earlier taste used the time, since one taste can spend it alone. Allow and
  deny are unchanged: an unchecked judgment still allows with an UNCHECKED notice. The
  command-lane judgment tests moved to `tests/taste/judgment-lane.test.ts`, with shared helpers
  in `tests/taste/judgment-fixtures.ts`.
- fix(editor-police): **the gate answers inside its timeout on a stock Mac, and refuses when it
  cannot parse.** A hook that runs past its 10-second timeout lets the command through, and on
  macOS's bash 3.2 and awk 20200816 the gate could. The 1500-statement limit only fired after
  1500 statements had been parsed, each forking a subshell and, in bash 3.2, writing a temp file
  for a here-string; under load that took 8.7 s for a command the limit should refuse at once.
  The awk tokenizer also read the command with `substr` and grew tokens one character at a
  time, both of which measure or copy the whole string on every call in that awk: a 150 KB
  single word took 2.5 s and a 1 MB one more than 60 s. The hook now refuses, before
  tokenizing, a command over 262144 bytes or 12000 statement separators, and refuses past 100
  nested `bash -c` or `eval` commands. It splits segments without a fork or temp file and
  tokenizes in one linear pass: a 250 KB word takes 0.7 s on Apple's awk 20200816. Any command
  that mentions `commit` and crosses a bound is refused wherever it runs, once a repo is
  configured; with none configured the hook exits before any of this. Two ways a commit could
  pass unjudged are closed: a 0x01-0x07 byte in the command, which the tokenizer uses as a
  marker and which restarted its quote state, is now refused, and a tokenizer that dies
  part-way now refuses instead of reading as allow. Timing tests measure against half the
  timeout the harness is actually given.
- fix(tests): **the full suite passes on a Mac with no system Node.js.** The Hugo check-script
  test ran `node` from a temp site outside the repo. Under proto, the shim there finds no pin.
  On hosted macOS a system `node` answered, so the test passed there on an unpinned Node; on a
  machine without one the shim failed with `proto::detect::failed`. The test now resolves `node` inside the repo and hands the script
  that binary alone, through a scratch directory, so no other tool on PATH moves. The figure-fit
  tests compared sizes the browser derives from a ratio (345.6px, 299.67px) with the rounded
  quotient, and one browser's box rounded to 345 instead of 346; they now accept either integer
  next to the quotient, while the column width stays exact, so a height cap that shrank the
  wide figure still fails.
- fix(ci): **a test slice passes only when its tests ran.** `scripts/check-test-slices.ts`
  forwarded bun's exit code, so a test file that called `process.exit(0)` while loading ended
  the run green with its tests unrun. The runner now streams bun's output as before and fails
  a zero exit unless bun's closing summary, read from stderr only, reports at least one test;
  a run ended by a signal fails too. The full-suite runner (`scripts/run-test-slices.ts`) applies
  the same rule per file, so a file that defines no tests now fails there too, and it reads the
  last count line, so a count printed by a test no longer stands in for bun's tally. Both pass
  bun `./`-prefixed paths, which it matches exactly instead of as substring filters, and refuse
  a summary whose "across M files" differs from the files they gave it. One case stays open: a
  test that writes a summary with the right file count to stderr and then exits still passes,
  because bun's output offers nothing to tell that line from bun's own.
- fix(diagram): **every box and group in a Hugo figure has its own tooltip.** Nodes and groups
  carry a `<title>` (label, plus `description` when set), so hovering one no longer shows the
  figure's title;
  where a description exists the script shows its own tip and drops the native one. A viewBox
  may use commas or extra spaces, and one without four numbers, with a number out of range, or
  with zero width or height is refused instead of crashing or mis-centring the icon. An unknown icon reports one error. Logo
  ids are prefixed per drawn icon, so a page never repeats an id, and the enlarged copy rewrites
  every `url(#…)` reference along with the ids. A bare `{{< diagram name >}}` counts as using
  the spec in `/architecture.json`.
- feat(diagram): **a Hugo module that draws docs figures from data at build time.** `hugo/diagrams/`
  is its own Go module, imported as `github.com/developerinlondon/agentkit/hugo/diagrams` (tags
  `hugo/diagrams/vX.Y.Z`). A figure is a YAML spec in a site's `data/diagrams/`, placed with
  `{{< diagram "name" >}}`: flows on an explicit grid (groups, labelled orthogonal edges, notes)
  and sequences (actors, messages, alt/else). The build renders inline SVG in the house style with
  `<title>`/`<desc>`, a generated text version, and `/architecture.json` for agents; it fails on a
  Mermaid code block, invalid specs, and a canvas whose smallest label would show below 8 px in
  the text column. A small script highlights a node's connections on hover, tap or focus and opens any
  figure at 1:1 in a full-viewport dialog. Icon layers: heroicons, plus the skill's CC0
  simple-icons and logos packs (one source, `scripts/sync-hugo-diagram-icons.ts`), plus a
  project's own packs as `@pack/name`. Project design tokens (colours, fonts, radii, light and
  dark) restyle every figure; full-colour vendor logos are never recoloured. The `diagram` skill now
  routes Hugo docs figures to the module and never to Mermaid, and the `documentation` skill no
  longer tells agents to write Mermaid fences on Hugo docs sites. A project icon must be
  well-formed XML; the module parses it and rebuilds it from an allowlist of shape elements and
  attributes, each value checked against its own grammar, so no raw icon text reaches a page.
  Common exports build as they are: a byte-order mark, comments and editor data are dropped, a
  `style` attribute becomes presentation attributes, and the root's presentation attributes carry
  over, chained gradients are resolved at build time, and prefixes bound to the SVG namespace
  are read as SVG; the README's "Preparing icons" gives an svgo config for the rest. Design tokens are checked
  against per-field grammars and font names are quoted by the module. Requires Hugo 0.164 or later. CI installs a pinned Hugo for the module's tests.
- fix(install): **agent CLIs started from an IDE terminal run in the session slice again.** The
  installer wrote the shim PATH block to `~/.bashrc` only, and skipped it when the block was already
  there. A stock `~/.profile` sources `.bashrc` first and then prepends `~/.local/bin`, so a login
  shell found the real `~/.local/bin/claude` ahead of the `agent-session` shim. code-server and VS
  Code terminals are login shells, so every agent started from one ran inside
  `code-server.service`'s cgroup instead of `agent-sessions.slice`. On 2026-09-04 that froze the
  editor three times: unscoped `bun test` runs at 39 to 43 GiB pushed code-server past
  `MemoryHigh=56G`, stalled every process in it and returned Cloudflare 524s. The block is now also
  written to the login profile bash reads (`~/.bash_profile`, else `~/.bash_login`, else
  `~/.profile`), and it strips any existing shim entry and prepends one in POSIX `sh`, so the shim
  is forced to the front instead of skipped as already present. Every install rewrites the block,
  which upgrades an older `.bashrc`-only install in place, and uninstall removes both copies. The
  uninstall test plants a stock `~/.profile` and a real `~/.local/bin/claude` and asserts a `bash -l`
  shell resolves `claude` to the shim; it fails against the v0.9.3 installer.

## v0.9.3 — 2026-09-21

- fix(git-police): **the hook can no longer be walked around, or die into an allow.** Fixing the
  attribution rule in v0.9.1 exposed three ways past it. A `cd $W` or a `git -C "$DIR"` reaches
  the hook unexpanded, so the target directory did not exist, a `tgit … | sed` assignment exited
  128 under `set -e`, and the harness read that non-zero exit as a non-blocking error: every rule
  after that line was skipped for the most common shape of agent command, and the same happened
  from any working directory that is not a repository. A target that is not a directory now falls
  back to the hook's own directory, no `tgit` assignment can abort the hook, and a refusal built on
  that guess says so and names the way through, a literal `git -C /path`. Attribution,
  `--no-verify` and force push are pure text and now run ahead of both the repository-state rules
  and `allowed-repos`, which still lifts every rule that reads repository state but no longer a
  text rule; the
  hatch was an unconditional exit above them, and an allow-listed working directory no longer
  vouches for a target the hook could not resolve. Every file a commit takes its message from is
  read: `-F path`, `-Fpath`, `-qF`, `--file=`, quoted paths with spaces, and each of several. A
  message file named through a variable (`-F "$MSG"`) cannot be read before the shell expands it,
  so it is refused with that reason rather than waved through. The pattern wants the trailer's `:`
  or `=`, so a message that talks about the trailer is allowed. `allowed-repos` works on macOS:
  BSD sed rejected the lazy quantifier in the repo-name extraction, so the name was always empty
  there. And a crash the shell reports no longer reads as approval: an exit trap, installed before the payload
  is read and written without jq, refuses a commit, push or forge write when the hook dies after
  reading it, and reports `UNCHECKED` when the payload could not be read at all. The OpenCode
  plugin gets the same ordering, pattern and message-file read. Eighteen tests spawn the bash hook
  for these and all but the stall test fail against the v0.9.1 hook. `$HOME` is read as `${HOME:-}`: bash
  3.2 skips the exit trap when `set -u` aborts a top-level assignment, so an unset `HOME` was a
  silent exit. Forge writes
  made through the raw API (`glab api`, `gh api`) are judged like `glab mr create`, and so are `gh pr merge --body`, `--body-file`, an annotated
  tag and a note. A PATH without `grep` would have made every rule evaluate false in silence; the
  hook now reports `UNCHECKED` instead.

## v0.9.2 — 2026-09-21

- fix(taste): **a repository's tastes bind the commands that act in it, wherever the session
  sits.** `taste-police` resolved tastes from the hook's working directory alone, so an agent in a
  parent directory reaching a repository with `cd repo && git commit …` or `git -C repo commit …`
  was judged by the parent's tastes — usually none — and the repository's own `.agentkit/tastes/`
  never loaded. Measured on v0.9.0: the same commit refused from inside the repository and allowed,
  silently, from one directory up. It predates the `judgment` kind and held for `command` and
  `git-tag-sequence` too, which made a project taste decoration on any workstation holding several
  repositories. The scoped walk the `judgment` kind already used to find the tree a commit applies
  to now lives in its own module and answers the same question for the hook: project layers are
  resolved for every distinct directory the command reaches, the user layers load once, and each
  taste is evaluated with its own repository as the working directory. A directory change the walk
  cannot read is reported as `UNCHECKED` for the tastes it could not load, and only where a
  repository command runs after it. A command that changes no directory resolves exactly what it
  did before and reads nothing extra from disk. **A repository's taste sees only the part of the
  command acting in that repository**, written as it would read had it been run there, so a taste
  in one checkout can neither refuse another's commit nor be sent its diff. Only a checkout brings
  tastes — resolved to the top of its work tree, followed through symlinks, and never from a
  `node_modules` folder, whose `remedy` prose an agent would otherwise be shown verbatim — and
  only where a `git`, `gh` or `glab` command works on it. A repository's own
  `brain.taste.enabled: false` turns off its lane and no other, and its taste of a name the owner
  also uses replaces theirs for the commands acting there and nowhere else. That part of the
  command is cut out of the text as it was typed rather than spelled again, so a pattern written
  against quoting reads the same from either side, and two visits to one checkout with a visit
  elsewhere between them stay two commands rather than being joined into one nobody typed. A
  literal `--work-tree` is followed like a `-C`, while a `--git-dir` with none beside it is
  `UNCHECKED` rather than a silent allow; the owner's own directory is never read as a project
  root, so dotfiles kept in git stay the user layer; and a refusal names a taste file the way its
  own repository does. The project layers are read from the top
  of a work tree wherever the session stands, so a session in `repo/src` is bound by `repo`'s
  tastes exactly as a parent reaching in is; a session in no checkout reads its own directory, as
  before. Both presence gates look at that top too, or the hook would exit before the evaluator
  it now has something for, and the OpenCode plugin reads `$HOME` like every other lane rather
  than the password entry.

## v0.9.1 — 2026-09-21

- fix(git-police): **the attribution rule fires.** The shell hook's rule against `Co-authored-by`
  trailers, session links and the rest piped a variable that nothing set into grep. Under `set -u`
  only the pipeline's subshell died: grep read nothing, the test was false, and that one rule
  never fired while every other rule in the hook carried on, so commits and merge request
  descriptions carrying attribution went through unchallenged. The rule now reads the payload the
  hook actually slurped. Three tests run the bash hook itself against this rule, which no earlier
  test reached: a heredoc commit carrying a trailer, a forge write carrying a session link, and a
  clean commit. The class is closed as well as the instance: nothing in CI runs shellcheck, so
  `tests/hooks-unbound-vars.test.ts` is the repository's own SC2154 — every hook and hook
  library must assign or default-guard each upper-case variable it
  reads, and the checker is itself tested against both spellings that shipped.

## v0.9.0 — 2026-09-21

- feat(taste): **a taste whose rule is prose can refuse a commit.** Fifteen of the sixteen central
  tastes sit at `advise` or `check` because "done means deployed" or "no stopgaps" is not a regular
  expression, so the same convention is broken again under load and the reviewer spends a round on
  it. A new `judgment` rule kind asks one typed question of a System One model instead: the taste
  supplies a `question` of at most 500 characters, its own body travels as the criteria, and the
  probability that comes back is read against the taste's `threshold` (default `0.75`). `on`
  chooses what is judged — a tokenised `git commit` by default, `gh pr create` or `glab mr create`
  at `merge-request`, the command text alone at `any` — and anything else passes without a call.
  The state sent is the command, the message its `-m` arguments carry (capped at 2 000
  characters) and the diff (capped at 12 000) — which means the change leaves the machine, stated
  plainly in the docs, along with the warning that `on: any` at `enforce: block` is a round trip
  on every command the agent runs. The policy stays in the file: agentkit owns the threshold and the
  consequence, the model only answers. The provider is TypeSafe's Jev at `POST /v1/systemone`
  behind a seam, keyed from `TYPESAFE_API_KEY` or `~/.config/agentkit/typesafe-token`, with no
  retry and an answer refused unless it is a probability between 0 and 1. Every way it can fail to look — no key, no repository, a diff
  git will not read, HTTP 401/422/429/5xx, the deadline — reports `UNCHECKED` and allows the
  command, so a machine with no vendor key keeps working and never reads enforcement into a guard
  that never ran. Every judgment in one command shares a five-second budget, because
  `taste-police` runs its evaluator under a process cap and an evaluator killed there writes
  nothing — which would leave every blocking taste unenforced, the `command` ones included. A
  granted override is read before the check rather than after it, so a deliberate override never
  pays a deadline or ships a diff to overrule a verdict it has already decided to ignore. The
  repository judged is the one the command targets: `git -C <dir> commit` is read in `<dir>`, a
  commit inside a subshell is still judged, and a `cd`, a `pushd`, a `--git-dir` or a
  `--work-tree` that moves the tree out from under that reading reports `UNCHECKED` rather than
  judging the wrong repository. A `cd` that spells its destination out is resolved like `-C`,
  because that one is not a guess, and so is a wrapped command: `bash -c 'git commit …'`, `sh -c`
  and `eval` with a literal argument are read as the command they spell out, to three levels of
  nesting. A subshell and a wrapper are scopes, so a `cd` inside one moves what that scope's own
  commands see and nothing after it. A directory change this cannot read blocks a commit in a later
  scope as firmly as one beside it. Text a shell builds at run time, quoting that does not
  close, an escaped quote inside a quoted run, runs concatenated the way `'it'"'"'s'` joins two
  of them, and nesting past the cap are each `UNCHECKED` naming what could not be read, never a
  silent pass — and quoting is judged only where a wrapper is the thing being run, so a shell
  named as an argument stays a word. A launcher — `timeout`, `nohup`, `nice`, `env`, `sudo`,
  `xargs` — is read through, and every commit in a chain is judged rather than the first, with
  the refusal naming which one broke the taste. A command this can read part of is judged on that
  part and reports `UNCHECKED` about the rest, rather than throwing away what it read. **`git-tag-sequence` does not read wrappers**:
  `bash -c 'git tag v1.2.3'` is not judged by that kind, which reads the command text directly,
  and that limit is unchanged here. **A `judgment` taste sends the command
  text, the commit message and the staged diff to a third-party provider**, which the taste
  contract, the concepts page and the Boundaries page now all say outright.

## v0.8.8 — 2026-09-07

- docs(editor-police): **the docs site covers the editor gate.** A cookbook recipe, "Name the
  person at the keyboard", walks through the roster, the refusal, the one-question prompt, the
  trailer and a handover with the hook's real output; the hook reference gains its row and its
  off-by-default entry, the configuration reference an `editor-police` section, and the CLI
  reference a `wiki-editor` section with verbs and exit codes.

- feat(editor-police): **commits in configured repos name the person editing.** Knowledgebases
  edited through one shared agent session all carried the machine identity, so page stamps could
  not say who changed what. A new `editor-police` hook refuses a `git commit` in any repo matched
  by `editor-police.repos` until the session has recorded an editor with the new `wiki-editor`
  tool (`set <name> --session <id>`, names matched case-insensitively against
  `editor-police.editors`, a typed name taking `fallback-email`), and again unless the commit
  carries `--trailer="Edited-by: Name <email>"`, written out in full: an unexpanded
  `$(wiki-editor trailer …)` is refused, because off `PATH` it substitutes to nothing and git
  accepts an empty trailer. The trailer, not the author, is required because a squash merge
  rewrites the author and keeps the trailers. The hook tokenises the command with
  shell quoting honoured and judges the repo each commit actually targets (its `-C`, `--git-dir`
  or working directory after any `cd`, a linked worktree counting as its clone, a `bash -c` string
  or a command substitution counting as a command), so global options in any order are seen and
  the words inside a quoted string, a comment or a heredoc body are not. When it cannot judge (no
  `awk` or `jq`, more than 1500 statements) it refuses with an `UNCHECKED` reason rather than
  allowing quietly. The `wiki-editor` skill carries the
  one-question flow: ask who is editing, record once, never ask again in that session. Off per
  session with `AGENTKIT_SKIP_HOOKS=editor-police`, off per machine with `enabled: false`; inert
  when no repos are listed.
- feat(prose-police): **time-of-day naming is refused, because the writer's clock is not the
  reader's.** An agent working late named a product routine "the morning pass" and carried that
  name into product copy, seat instructions, a guide and issue titles; the operators it serves are
  in several time zones, and the name was wrong for most of them the moment it was written. The
  `writing-discipline` rule gains a "Time-zone-neutral vocabulary" section: name routines, features,
  schedules and reports by what they do ("the daily pass", "the reply round", "since the last
  pass"), keep `this morning`, `tonight`, `this evening`, `this afternoon`, `overnight`, `later
  today`, `first thing tomorrow`, `morning pass` and `morning briefing` out of product copy, tool
  descriptions, agent instructions, guide text, issue and MR titles, commit subjects and status
  reports, and give an absolute time a zone. `prose-police` enforces the list mechanically on both
  arms. Bare `morning` is deliberately not banned: "a reply at two in the morning must not get a
  letter at nine" describes the reader's clock, and clock-time examples like it stay legal, as does
  anything inside a code fence or a code span. `first thing` is matched only in its time sense, so
  "the first thing to check is the log" passes.

## v0.8.7 — 2026-09-04

- feat(publish-page): **figures fit the screen by default, with per-figure zoom and full-screen
  controls.** v0.8.5 stopped stretching a figure to the column but left nothing bounding its height,
  so a 717x1292 sketch rendered at natural size and a 1221x1787 D2 figure at 977x1430 — 1.4 and 1.6
  screen heights at 1280x900. The doc and deck themes now cap a figure svg at `max-height: 60vh`
  alongside the existing `max-width: 100%`, with `width: auto`, so the browser resolves both caps
  against the intrinsic ratio and the aspect survives whichever binds. Measured in Chrome: 717x1292
  fits to 300x540 at 1280x900 and 341x614 at 768x1024, while 2500x800 still fills the column at
  977x313. Each figure carries a small hover-revealed toolbar — zoom out, zoom in, reset, full
  screen — with `aria-label`s and keyboard focus. Zooming steps by 1.25x between 0.5x and 4x and
  resizes the svg inside a scroll box that never grows past the fitted size, so the page width is
  identical zoomed and unzoomed; reset returns to the fitted size, and nothing is persisted. Full
  screen is the existing lightbox, which opens at natural size with neither cap applied and gains
  the same three zoom buttons. Zooming out shrinks the box with the figure rather than leaving a
  gap under it, and the zoom-in cursor goes once a figure is zoomed, because clicking then pans it.
  On a deck, Space on a focused toolbar button zooms instead of advancing the slide. Print resolves
  the cap off, the toolbar away and the scroll box unclipped: measured under print emulation, not
  read off the rule, because the print selectors tie with the screen ones on specificity and a
  print block placed above them declares everything and wins nothing. The diagram
  skill's size budget now states the fitted read: a canvas taller than ~0.55x its width is
  height-bound, 1000x1400 lands at a 0.39 scale, so design for the fit or split the figure.
  Mermaid blocks are out of scope — the runtime replaces their svg on every theme change, so they
  keep the previous behaviour.

- feat(diagram): **renderers pick the orientation the page displays larger when the author sets
  none.** A figure's proportion depended on guessing `direction: right` against `down` and
  re-rendering: the same seven-node D2 pipeline comes out 1880x234 one way and 362x1303 the other,
  and `layout.ts` refused a wide chain outright and told the author to restack it. Both renderers now
  lay a direction-less figure out both ways and keep the one the page will show at the larger scale.
  The window is about 977 px of column by 540 px of height (60vh of a 900 px viewport); a figure is
  fitted inside it on both axes and never enlarged, so `min(1, 977 / width, 540 / height)` is both
  the scale it is displayed at and what happens to its type. Between two candidates the window
  already holds whole there is no type size to compare, so the one nearer the window's own 1.8:1
  wins instead. Each run prints what it compared (`orientation: down (707x1303) beat right
  (2789x234)`). `layout.ts` drops a candidate the density budget refuses instead of comparing it, so
  a chain refused as a row is drawn as a column and the refusal stands only when both orientations
  fail, naming both. A direction the source or spec sets is never overridden — including one written
  after a semicolon, which D2 honours last-wins — and `d2-render.ts --direction right|down|auto`
  picks by hand for a source that names none. Every committed example sets its own direction and
  re-renders byte-identical.

## v0.8.6 — 2026-09-04

- refactor(diagram): **one house-root helper serves all three SVG registers.** `applyHouseAttributes`
  existed three times, in the d2, draw.io and Excalidraw post-processors, each independently matching
  the open tag, sizing it from the `viewBox`, stripping `width`/`height`, escaping the `aria-label`
  through the same three-call chain and rebuilding the tag; d2 and draw.io shared six byte-identical
  lines. `houseRoot` in the new `scripts/house-root.ts` does that once, and each register passes only
  what differs: d2's `class="d2"` and source marker, draw.io's plus `dropPriorStyle`, and nothing at
  all for the sketch register. `SvgError`, `HOUSE_STYLE` and `naturalSize` moved there with it, so the
  other two registers no longer import the shared contract from the d2 one; `d2-svg.ts` re-exports
  `SvgError` and drops from 19 exports to 15, back under the cap. No rendered output changes: the six
  committed example figures are untouched, and each one's root was reproduced byte-for-byte from a
  reconstructed pre-house input, before and after, alongside a 357-case old-versus-new comparison
  across the three registers. Three deviations are deliberate and unreachable from any renderer — d2
  now merges a root style rather than emitting a second `style` attribute, a merged style already
  ending in `;` no longer doubles the separator, and a `$` in a label is escaped as data rather than
  read as a replacement pattern that spliced the matched tag back into the attribute.

## v0.8.5 — 2026-09-04

- fix(publish-page): **figures render at their natural size, capped to the column.** The doc and
  deck themes sized every `.figure > svg` with `width: 100%`, and the diagram skill told the author
  to replace the renderer's `width`/`height` with `width="100%"` — so any figure narrower than the
  ~977px column was stretched up to it and its height grew to match. A 757x1332 auto-layout sketch
  rendered at 977x1720. The themes now cap with `max-width: 100%` and set no width, and
  `applyHouseAttributes` in both the d2 and draw.io post-processors writes the integer natural size
  its `viewBox` describes plus `style="max-width:100%;height:auto"`. `render.ts` now writes that same
  root for the sketch register, taking the `aria-label` from a `--label` flag, so no register has to
  be fixed up by hand before inlining. Measured in Chrome against both
  themes: a 757px figure renders at 757px inside a 977px column, a 2500px one at 977px, both with
  aspect preserved, and the lightbox still expands to natural size. An SVG on an already-published
  page still carries `width="100%"`; it fits the column as before and does not overflow. The d2
  raster twin drops the cap instead of substituting a width, the five committed example figures are
  re-rendered, and `theme-chrome.test.ts` locks the rule so `width: 100%` cannot come back.

- refactor(tests): **`review-police.test.ts` is split into `tests/review-police/`, under the file cap.**
  At 1419 lines it was the largest test file in the repo and 419 lines past the 1000-line limit
  `coding-police` enforces on every write. The 119 tests are unchanged — same names, same bodies,
  same assertions — redistributed across eight files by their existing describe groups, over five
  shared modules holding the fixture repo, the fake forge, the `runHook` probe and the strict-policy
  fixtures. Each test file imports the diagnostics-wrapped `test()` rather than bun's, so a failing
  assertion still carries the last hook call's stdin, stdout, exit code and CLI versions; the three
  self-proof cases that assert this now prove it for the new layout, and a guard test reads every
  sibling file and fails if one takes `test` or `it` from `bun:test` instead — the wrapper is an
  import now, not a lexical shadow, so losing it would otherwise be silent. The fixture's mutable forge
  state moved behind setters because an ES module import cannot be assigned to. `moon.yml`,
  `scripts/check-test-slices.ts`, `tests/test-slices.test.ts`, `tests/review-gate.test.ts` and the
  `review-governance` zone in `.agentkit/review-policy.json` follow the files to their new home, so
  the split stays in the same CI slice and the same critical risk tier.

- fix(tests): **`review-police.test.ts`'s probe now explains its own failures.** A hosted-runner-only
  denial with no local reproduction across 57 attempts left nothing to diagnose from. The `runHook`
  probe now captures the exact stdin JSON, the hook's full stdout/stderr, its exit code, elapsed time,
  and `gh`/`glab --version` as seen from the test's `PATH`, and a failing assertion on the probe's
  result now carries that block in the failure message — a passing assertion is unaffected.

## v0.8.4 — 2026-09-03

- feat(hooks): **`issue-police` gates the `Disposition:` value, not just its presence.** An issue
  filed with `Disposition: follow-up`, `later`, `tech debt`, or any other label passed as if it were
  an answer used to clear the hook; only `in-progress`, `owner-deferred`, `owner-request`, and
  `blocked-by` — each with non-empty text after a hyphen or em-dash separator, case-insensitive —
  now pass. Everything else is refused with the reason that an issue is not a way to end a lane.
  `rules/issue-tracking.md` gains a "No Deferred Findings" section listing all four forms and their
  meanings: a finding is fixed in the change that found it, filing is for new work starting now, an
  owner's deferral or request, or an external blocker, quoted or named. `skills/github-issue-lifecycle`
  and `skills/gitlab-issue-lifecycle` teach the same four forms in place of the old three-case framing.
  Fixed against the real `gh`/`glab` binaries: `--body`/`--description`/`--field body=` repeated on one
  command line is read the way the forge itself reads it — the LAST occurrence, not the first, so a
  passing decoy earlier in the command could no longer smuggle a refused value past the gate. A
  `Disposition:` line inside a fenced block or backtick span is evidence of the syntax, not an answer,
  and no longer counts. `en-dash` (`–`) joins the hyphen and em-dash as an accepted separator.
  `AGENTKIT_SKIP_HOOKS=issue-police` (or `all`) now works, matching `plan-police`/`comment-police`.
  `--body-file` also won a second look: verified against the real `gh` binary, it is authoritative
  over an inline `--body`/`--description` whenever present, in either flag order, even when the file
  is empty — an unreadable one (missing, or `-` for stdin) is now read as an unknown body rather than
  falling back to whatever inline value sits next to it. `--description-file`, matched in the same
  regex as a guess at glab's file-based equivalent, does not exist on either forge CLI and is dropped.
- fix(tests): **`skills/diagram/bun.lock` is now checked against its declared semver ranges, not
  just structurally.** `bun install --frozen-lockfile --dry-run` only catches a dependency added or
  removed from `package.json`; a resolved entry hand-edited to any version, in range or not, still
  reported clean in under 5ms. A new check parses the lockfile and `Bun.semver.satisfies`-checks
  every declared dependency's resolved version against its range, catching an out-of-range
  resolution while still allowing a legitimate in-range bump through (that stays review's job).
- fix(diagram): **pinned `playwright-core` at the root so the typecheck gate resolves it
  deterministically.** `render.ts` and `scripts/layout/font-metrics.ts` both dynamically import
  `playwright-core`; on a clean CI checkout that resolved to nothing and failed the new typecheck
  with `TS2307` plus a cascade of implicit-any errors. Locally it had passed only because an
  unrelated ancestor directory on the dev machine happened to carry the package. Adding it as a
  root devDependency at the exact version `skills/diagram/package.json` pins (types only — no
  browser binaries download for `-core`) makes resolution independent of what else happens to sit
  above the repo, verified with `rm -rf skills/diagram/node_modules && bun install --frozen-lockfile`.
- fix(diagram): **`skills/diagram` now typechecks in the diagram test slice**, including
  `scripts/layout/`. A pinned `typescript` devDependency plus a new `skills/diagram/tsconfig.json`
  (strict, bundler resolution, bun types) back a `tsc --noEmit` gate over the skill's scripts,
  `scripts/layout/`, and `render.ts`. Nothing checked the skill's types before, so
  `expandIconRefs()`'s `.staged` field silently missing from a local variable's type annotation
  shipped undetected; fixed alongside two pre-existing errors the new gate also caught — `dagre`'s
  namespace used in a type position against its default import, and an edge's role reaching
  `Record<Role, Ink>` typed as a bare `string` instead of `Role`. Only `renderer/` stays excluded,
  because it needs `@excalidraw/excalidraw` installed, which the skill's 271 MB dependency tree is
  deliberately not part of a root install.
- fix(diagram): **three ways the D2 and Excalidraw wrappers assumed a page they don't control,
  closed.** D2's dark-theme guard assumed `html[data-theme]`; a class-toggling host (Hextra,
  Tailwind, Docusaurus) never sets it, so the dark palette always won. `d2-render.ts --host class`
  emits `html.dark` instead. D2's inlined stylesheet also shipped `.shape`, `.connection`, `.md` and
  friends bare — unlike its colour classes, which it already scopes under the figure's own
  `.d2-<hash>` carrier — so an inlined figure redefined them for the whole page; every rule is now
  scoped the same way, automatically. `render.ts --background` (defaulting to the scene's
  `appState.viewBackgroundColor`) gives the Excalidraw renderer a real ground rect, so a baked-ink
  sketch is legible on a theme-switching host instead of vanishing when the ink and the page match.
  Documents the three as an "embedding contract" in `references/technical-register.md`;
  regenerates the affected committed D2 examples.
- fix(tests): **the review-police probe helper can no longer read a silent hook as an allow.**
  `runHook` ignored `spawnSync`'s exit status, error and stderr, so a hook that was killed, crashed
  before writing, or never started produced the same empty string as one that deliberately allowed
  the command — an `ALLOW` probe row would have gone green against a hook that never ran at all. It
  now carries an explicit timeout and throws, naming the exit status and the stderr tail, whenever
  the hook does not exit 0 (which every genuine review-police.sh path does, allow or deny).
- fix(tools): **`bounded-run` passes `D2_BIN` through its environment allowlist.** The bounded env
  `scripts/product-command` runs review under on Linux stripped it, so the pinned-d2 policy check
  could not honour the escape hatch the technical register documents — a reviewer testing a
  candidate build had to displace the pinned PATH binary instead, the exact thing `D2_BIN` exists
  to avoid.
- fix(tests): **draw.io's `--disable-gpu` launch flag is now pinned by a test**, and the
  process-group-kill test polls for the killed descendant's death within a bounded window instead
  of asserting immediately after the killer's promise settles — the kill signal and the kernel
  reaping the process are two different moments, and asserting right after the first read as flaky
  on a loaded host.
- fix(ci): **the docs and docs-publish setup-go steps now cache `docs/hextra/go.mod`.**
  `actions/setup-go`'s default cache key looks for a go.mod at the repo root, so with the module at
  `docs/hextra/go.mod` the cache never primed and every docs build reinstalled its Go toolchain
  dependencies cold.
- fix(tests): **`skills/diagram/bun.lock` is now checked in the diagram test slice**, via
  `bun install --frozen-lockfile --dry-run`, which settles in milliseconds against an in-sync
  lockfile and never pays the skill's 271 MB dependency tree. Previously nothing installed
  `skills/diagram` at all, so the lockfile could drift from `package.json` indefinitely unnoticed.
- fix(tests): **the plugin mirror-parity check walks git-tracked files, not the filesystem.** A
  gitignored build artifact (`skills/diagram/renderer/bundle.js`, which `SKILL.md` tells the author
  to build locally) present on one side and not the other used to fail the whole "byte-identical"
  check by name, blaming the mirror instead of the artifact.

## v0.8.3 — 2026-09-03

- feat(hooks): **`wait-police` refuses to end a turn while delegated work runs unpolled.** A
  session that delegates and then waits on the completion message alone can idle for hours with the
  work already finished, because a notification can be dropped, delayed past a session-limit
  window, or lost to a restart. The `Stop` hook reads liveness from the session transcript, which is
  the only place the harness records it: a background task is live between its "running in
  background" result and its task notification, a teammate between its spawn (or a message to it)
  and its next idle notification. Nothing on disk carries a status field, so a transcript that
  cannot be read allows the stop rather than trapping the session. It blocks only when something is
  live and no bounded poll is armed, naming what is running; `stop_hook_active` suppresses a second
  consecutive block, so it cannot loop. Off per session (`AGENTKIT_SKIP_HOOKS=wait-police`), per
  repo (`git config agentkit.waitpolice.enabled false`), or globally under `wait-police:` in
  config.yaml.
- feat(tools): **`wait-for` makes a bounded poll one line.** It polls one artefact — a ref moving,
  a pull request's checks concluding, a file matching a regex, a URL answering a status — until the
  predicate holds (exit 0) or the cap expires (exit 3), printing one line either way. A poll counts
  as bounded only when its command carries its own deadline, so `gh pr checks --watch` on its own
  does not: it ends when the thing it watches ends, which is the failure being guarded against.
- feat(instructions): **`wait-discipline.md`** states the rule the hook enforces — never wait on a
  notification alone, poll the artefact, act when the deadline passes, and tell the owner which
  deadline you are waiting to.
- fix(ci): **the docs and docs-publish jobs pin Go via `actions/setup-go` and set
  `GOTOOLCHAIN=local`**, instead of letting Hugo's Go-module fetch for the Hextra theme
  silently download `docs/hextra/go.mod`'s toolchain through the module proxy on every
  build. That download intermittently failed, breaking the docs build and blocking
  releases; a missing toolchain now fails immediately instead.

- fix(tests): **the mermaid browser test reports Chrome's stderr and retries a stillborn launch.**
  Its launch helper piped the browser's stdout and stderr and read neither, so every sandbox, D-Bus
  or missing-library message Chrome wrote was discarded, and a launch that timed out on CI could say
  only `port file never appeared`. The helper now reads both streams, keeps the last 200 lines of
  stderr, and names the last 40 in the throw; it also re-spawns once on a fresh profile before giving
  up, and states the ceiling it spent. A launch that fails throws a `BrowserLaunchError` rather than
  the generic timeout an assertion produces, and the sanitiser case relabels it as never having run,
  so a real sanitiser regression cannot be waved through as the flake. Closing a browser now waits
  for it to be reaped before deleting its profile, and re-deletes while anything writes state back,
  because Chrome's children outlive the process that was killed and restore the directory after the
  delete — CI was accumulating partial profiles and dying browsers for the next launch to compete
  with. Both waits are bounded and escalate to `SIGKILL`, so a browser ignoring `SIGTERM` cannot
  outrun the ceiling and hand the case to bun's timeout instead. Reading the pipes is capture, not
  unblocking: measured here, 1.2 MB into an unread `Bun.spawn` pipe does not stall the writer the way
  a raw pipe does at 64 KB, so pipe backpressure is not the cause of the intermittent failure and
  this does not claim to fix it.

## v0.8.2 — 2026-09-03

- chore(diagram): **the d2 renderer is pinned to v0.8.2, from its new `d2lang/d2` home.** 0.8.2
  swaps the embedded JavaScript layout runtimes for Go ports — elk-go at ELK 0.12, dagro at
  Dagre 3.1.1, rough-go at 4.6.6 — which moves geometry under unchanged source, so all four
  committed examples are regenerated. ELK 0.12 cannot apply D2's previous nested model-order
  profile: children of a compound container come out in a different order, visible in the
  deployment topology and the C4 container view. Both still read correctly and no edge, label or
  boundary was lost. The documented install recipe verifies the release's `SHA256SUMS` manifest and
  its signed build provenance rather than downloading on trust; CI keeps verifying a per-platform
  digest recorded in the composite action, which is a different check and does not read provenance.
  The pin is now a generated docs fact, so prose that drifts from the constant fails a test instead
  of going stale, as the site's copy had.
- feat(diagram): **`D2_BIN` points the wrapper at a d2 other than the one on PATH.** Trying a
  candidate build otherwise means replacing the PATH binary, which changes what every other
  renderer on the machine is pinned against. The version check applies to the override the same
  way, and its refusal names `D2_BIN` rather than PATH. The render suite discovers a binary the
  same way, so a candidate is tested rather than reported as a failure of PATH.
- fix(diagram): **a d2 that reports success and writes nothing is named as such.** It surfaced as a
  raw `ENOENT` naming a temporary path instead of the input that failed to render.

## v0.8.1 — 2026-09-01

- feat(hooks): **prose-police reads inline forge text too.** A second registration as a
  PreToolUse Bash guard runs the same pattern scan over the inline `--body`, `--description`,
  `--title`, `--notes`, `--message`, and `--comment` values of `gh`/`glab` commands, the REST
  `--field body=…` spellings, and the contents of a readable `--body-file` (stdin `-` is not
  readable and passes). Scanning is scoped to the simple command whose head is `gh`/`glab` — a
  commit message or curl payload sharing the line is not forge text, and prose that merely
  quotes a forge command is not a forge command. The deny report's quoting advice is arm-aware,
  so it never prescribes backticks inside a double-quoted shell body. Same off switches; fails
  open without `python3`, matching issue-police.

## v0.8.0 — 2026-09-01

- feat(hooks): **`prose-police` polices the prose, on by default.** A new PostToolUse write hook
  flags AI writing tells in the ADDED prose of markdown and text writes — stock vocabulary,
  significance inflation, negative parallelism, chatbot filler, em-dash pile-ups — and blocks with
  exit 2, naming the matched phrase. Fenced and inline code, changelogs, and the artifacts that
  teach the patterns are exempt; the density check needs 150 words and 4 dashes before a 3-per-100
  ratio applies, so the repo corpus it was calibrated on trips it exactly never (0 of 194 files).
  Off per session (`AGENTKIT_SKIP_HOOKS=prose-police`), per repo
  (`git config agentkit.prosepolice.enabled false`), or globally (`enabled: false` under
  `prose-police:` in `config.yaml`). Every pattern and structural check is mutation-pinned by a
  named test. Adapted from blader/humanizer and conorbronsdon/avoid-ai-writing (MIT, see NOTICE).
- feat(rules, skills): **the prose discipline travels in three tiers.** The `writing-discipline`
  rule is the always-loaded floor for prose no hook can reach (chat, commit messages), and the
  `humanize` core skill is the on-demand wholesale rewrite — facts immutable, voice preserved,
  code untouched, length goes down.
- feat(pages): **a page's URL is its share link, and the address bar is honest.** Generated slugs
  are already unguessable, so sharing serves the bare URL — no token to copy or lose; custom
  readable slugs keep the HMAC-derived token, which is now recomputable (idempotent enable, live
  link always shown, rotation is an explicit generation bump). Legacy-shared pages shed their
  unrecoverable-link state; private pages of every slug shape stay private (#402, #403, #404).
- feat(pages): **owners land on a trusted shell with share controls in hand.** The page renders in
  a sandboxed frame under a slim top bar with a Share menu (enable, rotate, copy, disable) driven
  by a manage capability the content frame can never read; owner-served pages link to their
  dashboard card. Backed by an origin-checked, rate-limited share endpoint and migrations
  0004/0005; the test harness now enforces foreign keys like D1 (#398, #400).

## v0.7.18 — 2026-08-24

- feat(config): **board-hygiene `require` is the shipped default.** Fresh installs enforce
  `labels,assignee,milestone,weight`; weight is skipped for gh; `""` opts out.
- feat(issue-police): **epics are policed and weight is requirable.** API-created epics get the
  body checks and an advisory (flag requires would false-block their `-f` fields); every allowed
  creation is reminded to set Status off Triage, link the parent, and read the item back.
- feat(rules): **SSH-first git transport.** Diagnose auth vs network, use the providers'
  SSH-over-443 endpoints, fix ssh-config permanently; token-over-HTTPS git is operator-gated.

- fix(issue-police): **an issue that quotes a template marker is no longer refused for having one.**
  The unfilled-template check matched `<!--` anywhere in the body, so an issue _about_ a bad
  template — citing the prompt it complains about — was blocked for the thing it was reporting.
  Caught on a real, well-formed issue filed against a playbook. Fenced blocks and inline code spans
  are now stripped before the check, and a marker, empty checkbox or bare quick action has to own
  its line to count as unanswered.

- fix(issue-police): **a host without python3 refused every issue instead of checking none.** The
  completeness checks read the command through a shlex parser, and when it is absent the body and
  the flags are indistinguishable from prose that mentions them — so an issue with a full
  description was denied for having none, on every creation, with no way around it. Found on a
  deployed agent image that ships jq but not python3. The unit now says UNCHECKED and allows,
  matching taste-police: a gate that cannot read its subject does not get an opinion about it. The
  disposition gate is unaffected — it reads the raw text and still applies.

- feat(issue-police, mr-police): **the forge units check completeness, not just presence, over a
  shared cached lookup.** An audit of one agent account's output — 22 issues, 22 merge requests —
  found 2 issues filed with an empty body, one that was the template pasted with every placeholder
  still in it, and 12 MRs assigned to the bot itself: the `--assignee` requirement had been
  satisfied in the cheapest way that cleared it. `issue-police` now refuses an empty body and an
  unfilled template everywhere, and a project can add a floor, a ceiling, required fields (with a
  required label checked against the project's own taxonomy) and a self-assignment refusal.
  `mr-police` gains the REST creation path it never matched — `glab api --method POST …
  /merge_requests` walked straight past a unit that only knew `glab mr create` — plus opt-in
  issue-reference and closing-keyword refusals. Forge answers are cached under
  `$XDG_CACHE_HOME/agentkit/forge`, and a cached answer that would deny is refetched before
  anything is refused, so staleness can cost a wasted call but never a wrong block. Both units
  still fail open with no CLI or an unreachable forge.

- feat(taste): **taste installs with `core`; the `brain` kit is the memory vault.** A convention the
  owner states once bound only the machines that had remembered `--with brain`: 14 taste files sat on
  the author's own machine for eleven days, read by nothing, with no signal that the reader was
  absent — and a plugin-only host that loads `plugins-cc/agentkit` was taste-blind by construction.
  Core gains no default behaviour from the move: `taste-police` carries no rules of its own and exits
  before doing anything when the tastes tree is empty, so it refuses nothing until a taste says
  `enforce: block`. The `brain` config banner, the scope ladder, the shared source resolver, and the
  separate stores are all unchanged — this is the install boundary, not the design. The vault half
  stays opt-in because it injects context at every session start and writes into your tree.
- fix(sync): **a hook that changes kit leaves its old plugin.** `sync-cc-plugin.sh` evicted a script
  from core when it joined a kit, but never from a kit plugin when it left one — so a promoted hook
  stayed behind as a file the kit still shipped and no longer wired.
- feat(skills): **a `marketing` kit, with `content-creator` as its first skill.** AgentKit had no
  skill for the person who writes what a company publishes — `documentation` covers docs,
  `designer` covers pages, and neither governs a draft. The skill enforces the brief-to-draft
  contract: seven fields before writing starts, a five-part draft package returned against them,
  and an acceptance check that stops at the first failure. A brand voice is derived from real
  samples into at most twelve testable rules, because a guide a draft cannot fail is a mood board.
  Opt-in, not `explicit`: `--with marketing`, never in `core`.
- feat(skills): **`huly-work-item-lifecycle` and `workspace-diagrams`, in a new opt-in `workspace`
  kit.** The admin kit: work runs against a Huly issue whose status is current on every touch and
  which closes with a verification note, and diagrams live as one board per subject in a dashboard
  collection, referenced by URL and exported as snapshots rather than copied. Neither ships in a
  default install (`--with workspace`, or `kits/workspace`), and both gate on repo-local git config
  — `agentkit.huly.project` and `agentkit.excalidash.collection` — so they stay inert everywhere the
  operator has not opted the repository in.
- fix(brain): **the sync override is `AGENTKIT_TARGET_PRIVATE`, not `AGENTKIT_TASTE_TARGET_PRIVATE`.**
  The guard serves memory sources too now, so a refusal about a knowledgebase named a variable with
  taste in it. Pre-1.0 rename with no dual reading: the old name is not consulted.
- feat(brain): **a knowledgebase is read as `brain.memory.sources`, not as a third unit.** A git
  repository of human-authored notes — ADRs, designs, runbooks — is declared the way a taste source
  is, pinned to a ref, snapshotted markdown-only into `<vault>/external/<name>/` and recorded in that
  store's `.agentkit/memory.lock`. Both units resolve through one store descriptor, so a memory
  source gets the visibility guard unchanged: vendoring a private source into a public repository is
  refused, and `visibility` is required of a source a repository vendors. Vendored notes are
  read-only by construction — every sync re-snapshots the pinned ref — and are named at session start
  with their counts rather than listed in the vault's own index, which stays the index of what that
  vault wrote. `sync.ts` now syncs both units; name one to narrow it.
- fix(brain): **`reflect`, `meditate` and `ruminate` name the vault the hooks actually read.** The
  rename to `memory/` moved the hooks and left the skills seeding and auditing `brain/`, so a
  bootstrapped vault was one nothing injected. Same for `--with memory` in the README, the uninstall
  skill and the memory page: the kit has been `brain` since the units were banded together.
- fix(hooks): **`issue-police` catches an issue filed through the REST API, not just the
  subcommand.** It matched `gh|glab issue create` only, so `glab api --method POST
  <project>/issues` filed an issue with no `Disposition:` line and no refusal — the guard was
  present and silent. The URL is normally quoted, and quoted strings are emptied before the
  trigger match, so the path is now read from the original command truncated at the first body
  flag: an issues URL quoted inside a description is still not a creation. Reads, updates, and
  notes on an existing issue remain untouched. `issue-police.sh` also joins the hooks whose
  packaged plugin copy is asserted byte-for-byte, so the pair cannot drift again.

## v0.7.17 — 2026-08-13

- fix(ci): **the docs publish gets the same Hugo binary the build gets.** `HUGO_BIN` was set as a
  prefix on `build.sh`, so it reached that command and not the deploy chained after it; the archive
  build fell back to a binary the runner does not install, and v0.7.16 published everything except
  the documentation.
- fix(ci): **a self-hosted Mac can be taken out of rotation.** Online and idle is not health: a
  runner whose network cannot reach the release CDN still won the job and failed at toolchain
  install. Measured on it — 4.1 MB/s from Cloudflare against 38 KB/s from GitHub's release CDN on
  both IPv4 and IPv6 — so the repository variable removes it without deregistering it.

## v0.7.16 — 2026-08-13

- feat(docs): **the documentation has its own host, `docs.agentkit.sbs`.** The worker serves it
  from the same keyspace by prefixing the path, which leaves that host read-only by construction.
  The marketing host refuses `/docs/*` rather than serving it with root-relative assets it cannot
  resolve.
- fix(docs): **an archived version had lost its stylesheet.** It was published as a copy of the
  `/docs/` build, so it referenced a content-hashed asset name that the next release replaced. An
  archive is now built against its own base URL and is self-contained. Version history restarts on
  the new host.
- fix(docs): the version picker offers **every patch of the current minor**, not only older minors —
  the release you shipped last week is the one most likely to be wanted back. It is styled rather
  than left as the platform control.

## v0.7.15 — 2026-08-13

- feat(docs): **kits and harnesses are first-class sections.** Kits moved out of Getting started,
  where it had been filed as an install topic, to `/docs/kits/`. Harness support had no page at all
  despite being mentioned across five; `/docs/harnesses/` now states what each of the four gets and
  which guards it can carry, rendered from the declarations the installer reads.
- fix(docs): **every section landing introduces its section.** Concepts, Getting started and
  Extending rendered as a title and nothing else.
- fix(docs): the breadcrumb keeps the home crumb the theme drops, which on a docs-only site is the
  documentation front page; the wordmark leaves for the site rather than linking to the page the
  reader is already on; body prose is set in mono to match it; and Pages gains an accounts section
  covering who signs in and how.
- fix(docs): **a published version tree could be pruned.** The deploy spared only versions the
  picker offers, and a version in the current minor is never offered as an archive, so
  `/docs/0.7.14/` was one deploy from deletion. Every published tree is spared now.

## v0.7.14 — 2026-08-13

- feat(docs): **the documentation site is now Hugo and Hextra.** The Astro build, its archive
  builder and its deploy script are gone; `/docs/` is the Hextra build, published by the same
  upload path as before. The docs job went from eight to nine minutes to under a minute, because
  a full site build is now about a fifth of a second rather than half a minute.
- feat(docs): **one-click theme toggle and a version picker in the navbar.** The theme control is
  a single button rather than a three-option menu, and a release now publishes to
  `/docs/<version>/` as well as `/docs/`, so readers can move between versions.
- change(docs): **version history starts here.** Twenty-one published archives were removed rather
  than carried forward: each was built by the previous generator, labelled itself the latest of its
  day, and documented a pre-release product.

- feat(skills): **`clickup-task-lifecycle`, in a new opt-in `clickup` kit.** Task-first workflow
  hygiene for teams tracking work in ClickUp: status current on every touch, closure notes before
  closing, sprints modelled as Lists rather than invented custom fields, and KPIs in custom fields
  or Goals rather than prose. Two gates keep it out of everyone else's way — the kit is opt-in
  (`--with clickup`), and the skill reads `agentkit.clickup.list` from per-repo git config and
  stays inert where that is unset, so one machine can carry it for ClickUp repos while GitLab or
  GitHub repos on the same machine never see it.

## v0.7.13 — 2026-08-09

- fix(installer): **the remembered kit selection is now the active installed set.** Deselecting
  `product`, `memory`, or either review kit removes its AgentKit-managed skills, hooks, settings
  wiring, prompts, tools, and Claude plugin instead of leaving the optional workflow discoverable
  indefinitely. Canonical AgentKit artifacts are reconciled exactly; unrelated user-owned client
  skill directories and third-party plugins remain untouched.

## v0.7.12 — 2026-08-06

- feat(taste): **a rule declares a kind agentkit implements, and parameterises it** (#328). The
  rule vocabulary was one regular expression over the command string, which cannot answer a
  question about state. It is now a registry of named predicates: each kind declares the fields
  it needs, the validation the lint runs, and the evaluator the hook runs. `kind: command` is
  the first entry with exactly its previous behaviour. An unknown kind is refused by the lint
  naming the kinds that exist, and **skipped with a warning by the hook** rather than crashing
  it, so a taste vendored from a source on a newer agentkit cannot brick an older one. Taste
  data still executes nothing: a hostile source can pick a check and word a refusal, and at
  worst over-block you.
- feat(taste): **`kind: git-tag-sequence` refuses a release tag that does not follow the tags
  already in the repository** (#328). `policy` picks the ordering — `no-duplicate`,
  `no-backwards-in-line` (a tag below the highest on its own major.minor line, so v0.6.5 while
  v0.7.11 exists stays a legitimate maintenance release), or `strict-successor` (only the
  immediate next patch of the highest tag). Non-semver tags are ignored throughout. The
  proposed tag is read from `git tag`, `git push` and `gh release create`; `match` overrides
  that reading, its first capture group being the tag. It deliberately does **not** fail closed
  like the vendoring guard: outside a repository or with no tags there is nothing to check and
  the command passes silently, and where git cannot answer it reports `UNCHECKED` and allows —
  never a silent allow. The reasoning for the asymmetry is in the skill, bound to tests.

## v0.7.11 — 2026-08-06

- fix(taste): **a sync stages each scope separately, so both may declare a source of the same
  name.** Staging was keyed on the source name alone, so a machine source and a repository
  source sharing a name were fetched into one checkout and the second died on
  `remote origin already exists` — taking the whole run with it, both scopes left unvendored.
  The owner hit it running the shipped release: a machine-level `public` and this repository's
  own `public` are two subscriptions to one upstream, which the scopes are built to allow.
- test(taste): the GitLab arm of the visibility prober is covered in the positive direction —
  a private `origin` beside a public `upstream` must read _private_. The public-side case
  passes just as well when the arm asks about the wrong repository, so only this one shows the
  URL reaching `glab` is the one being written into. The GitHub arm already had its counterpart.

## v0.7.10 — 2026-08-06

- feat(taste): **a taste source installs at the machine level or at the repository level**, and
  both apply. Declared in `~/.config/agentkit/config.yaml` a source vendors into
  `~/.agentkit/tastes/external/` with `~/.agentkit/tastes.lock`, and every repository on the
  machine reads it — declare it once, nothing copied into any checkout. Declared in a
  repository's `.agentkit/config.yaml` it keeps vendoring into that repository, which is what a
  team, a CI runner or an agent handed only a container needs. Precedence is now **project >
  project external > user > user external > kit**: the more specific location wins, and inside
  one location the owner's own tastes beat the ones they pulled in. The two lists no longer
  shadow each other, and a resolution names which of the four layers a winner came from.
- feat(taste): **a sync run inside a repository refreshes both scopes**, reporting each
  separately and writing each store's own lock. Run anywhere else, only the machine scope has
  anything to do. A scope declaring no sources is said to be empty rather than swept.
- feat(taste): **vendoring a private source into a public repository is refused.** A source
  carries `visibility: public | private`, required of any source a repository vendors because
  that snapshot is committed there; the target's visibility is read from its forge with `gh` or
  `glab`. Upgrading: an existing repository-level source must add `visibility:` to its entry in
  `.agentkit/config.yaml`, and a sync names the source and refuses until it does. A
  machine-level source needs no such key, since nothing of it is committed anywhere. It fails closed — a target that cannot be shown to be private is refused too, and an
  internal repository counts as public. `AGENTKIT_TASTE_TARGET_PRIVATE=1` asserts only the fact
  the tool could not establish: a target the forge answered _public_ for stays refused with it
  set. The machine level is gated only where it publishes — see the work-tree fix below.
  The guard exists because the leak happened here: this public repository carried a vendored
  copy of the owner's private business taste set, seven of whose files named business
  identifiers. The rule against it was a `check` taste — prose, which nothing mechanical
  enforced.
- fix(taste): **the forge is asked about `origin` by name.** The first cut read the URL from
  `origin` but then ran `gh repo view` with no repository, and both CLIs resolve one from _all_
  remotes by their own precedence — `gh` puts `upstream` first. On a checkout with a second
  remote the guard therefore judged a repository nobody named and printed the verdict against the
  one it had read: a fork whose `upstream` is private would vendor a private source straight into
  the public `origin`, reporting that `origin` was private. A remote URL beginning with `-` is
  refused before a CLI sees it, the same care `taste.sources` already takes with `repo` and `ref`.
- fix(taste): **the machine store is judged too when it sits inside a git work tree.** "Nothing is
  published at the machine level" was asserted rather than checked, and a home directory that is
  a dotfiles repository publishes exactly as a repository does. Outside a work tree nothing is
  probed and nothing changes.
- fix(taste): an override value of `' "0" '` read as _granted_ — `readOverride` unquoted before
  trimming, so padding outside the quotes survived. It now trims, unquotes, and trims again.

## v0.7.9 — 2026-08-06

- refactor(taste)!: **external sources live under `.agentkit/tastes/external/`**, not a sibling
  `tastes-vendor/`. One tree with two origins — the repository's own tastes at the root, a
  snapshot of each declared source beneath — instead of two folders implying two concepts.
  Precedence is unchanged; the project layer now stops at `external/`, so a snapshot can never
  take the precedence the repository holds over it.
- refactor(taste): **`external` is reserved at a tastes root**, and linting the root in one
  invocation is now correct: the owner's files are one dedupe scope, each source its own.
- refactor(taste): **migration with one release of grace.** A sync finding `tastes-vendor/`
  moves it and says so; resolve and the lint read the old path meanwhile, with one line naming
  the new one. Nothing outside `external/` and the lock is ever written.
- docs(taste): **a taste that loads, loads whole** — never a summary, never a first sentence
  standing in for the file. A partial preference is worse than an absent one, because it is
  acted on with confidence. "Hold a summary, open the file when it matters" is a prose
  discipline, and this repository has already watched one of those get routed around; the
  taste system cannot be built on the failure it exists to fix.
- docs(taste): **selection is structural, not lossy.** Where a folder is large enough to
  matter, filter by `category` — and load every `check`, `block` and `require` taste whatever
  its category. Filtering decides which tastes load, never how much of one loads.
  `enforce: block` is unaffected either way: the hook reads the files itself, out of process.

## v0.7.8 — 2026-08-05

- fix(designer): three refinements from the fourth acceptance run. The token contract now states
  the contrast bar for text on an `--x-band` ground — calmer is a matter of saturation, never of
  the 4.5:1 floor a large ground still owes the text it carries. "Measure, don't estimate" now
  says a centerpiece laid out in CSS grid or normal flow satisfies it structurally, so a
  grid-built bespoke figure no longer reads as a rule violation; the rule binds wherever a
  coordinate is authored by hand. And the scaffold gains `.filecard` — an artifact rendered as
  the file it is: path header, optional badges, the file's verbatim text, the prose it carries —
  with a grammar row routing "a file or config the page is about" to it. The scaffold demos it in
  a `.pair` row beside the table that annotates its fields, because a narrow card alone would
  teach an author to leave dead space next to it. Verified by the skill's own rules: scaffold
  rendered at 1280 px in both themes at the measured 2900 px scrollHeight, 150 painted
  text/ground pairs per theme clearing 4.5:1 (light min 4.85, dark min 4.51), all six
  `overflow-x` wrappers unclipped, and the row collapsing to one column below its 860 px
  breakpoint. (#299)

## v0.7.7 — 2026-08-05

- fix(taste): `resolveTastes(cwd)` threw `TypeError: The "paths[0]" property must be of type
  string, got undefined` four frames deep in `configFiles`, because `home` had no default and
  only the fixtures ever passed one. `home` now defaults to `homedir()` on the entry points
  that read it — `resolveTastes` and `configFiles` — and `readSources` passes its optional
  `home` and `env` straight through rather than carrying a second copy of the same default.
  Fixtures still override both. (#313)
- fix(taste): linting `.agentkit/tastes-vendor/` — the vendor root rather than one source —
  reported `duplicate name "release-tier"` across two sources, reading the stacking feature as
  an error while each source linted clean on its own. The linter now treats every immediate
  subdirectory of a `tastes-vendor` root as its own dedupe scope and names every finding by
  its source, so a name two sources both define is the override it was subscribed for. Inside
  a single source a name in two category folders still collides, and a `.md` sitting loose at
  the vendor root — which nothing writes and nothing reads — is refused rather than passed
  over. (#312)
- fix(taste): sync's git steps ran under `Bun.spawnSync`, so the 60s per-step bound had no way
  to fail: removing it did not turn a test red, it wedged the runner, because a blocking spawn
  holds the thread the deadline's timer would need. The steps are spawned asynchronously now
  and the deadline is an interruptible timer — same bound, same `unreachable within Ns`
  message, same all-or-nothing write. `syncSources` is `async` accordingly. Verified by the
  mutation the change exists for: with the kill removed, the sync suite went red in 6s where
  it previously had to be killed from outside after minutes. (#309)

## v0.7.6 — 2026-08-05

- feat(taste): **external sources** — a taste is no longer confined to the repository it was
  written in. `taste.sources` in `.agentkit/config.yaml` (or the user config) declares an
  ordered list of git repositories whose files are tastes; the skill's own
  `scripts/sync.ts` fetches each at its `ref`, **lints it before copying a single file** —
  a source whose tastes the lint refuses is named, with its files, and nothing enters the
  tree — snapshots the taste files into `.agentkit/tastes-vendor/<name>/` and pins them in
  `.agentkit/tastes.lock` (name, repo, ref, commit, and the date that pin was taken, which
  moves only when the pin does, so an unchanged re-sync is an empty diff). Only those two
  paths are ever written; a source dropped from the config loses its vendored copy, and
  anything that is not a `.md` taste stays upstream, so nothing executable rides in with the
  words. Resolution stacks the sources in declaration order — a later source wins a name an
  earlier one also defines, project still beats external and external still beats user — and
  `taste-police` inherits it by resolving the same folders. Both snapshot and lock are
  committed, so a fresh clone with no network and no reachable remote reads and enforces the
  policy from the working tree alone. Sync is skill-driven like the rest of it: no CLI, no
  PATH tool. A lock bump lands as an ordinary merge request whose diff **is** the text
  agents will start reading. (#303)
- fix(taste): a source's `ref` could make git run a program. git parses options after
  positionals, so `ref: --upload-pack=touch /tmp/pwn` against a local or `file://` remote
  executed that command during the fetch — before the sync reported the failure. Two
  independent stops now: `sources.ts` refuses a ref that is not a plain branch, tag or commit
  name (leading `-`, spaces, substitutions, `..`, `@{`, a `.lock` suffix), and every git
  invocation carrying a config-supplied value passes `--end-of-options`. The `ext::` transport
  is pinned off with `-c protocol.ext.allow=never` in the same audit, and a `repo` naming any
  `scheme::command` transport helper is refused at the boundary — verified both ways: with the
  pin removed and a git config that re-enables the helper, `repo: ext::touch /tmp/pwn` creates
  the file. (#303)
- fix(taste): sync bounds every git step at 60s (`STEP_TIMEOUT_MS`). `GIT_TERMINAL_PROMPT=0`
  answers a credential prompt but not a host that accepts a connection and never replies,
  which held a session past two minutes. On expiry the source fails with `unreachable within
  Ns` and the all-or-nothing rule stands: nothing is written. (#303)
- feat(taste): the listing surface gains a `source` column, and a taste the lint refused is
  now named in the listing as skipped rather than dropped from it — the reasoning `UNCHECKED`
  already carries, applied to the one row someone is most likely asking about. (#303)
- **Deferred, on the owner's word rather than silently:** `mode: reference` — the
  per-machine taste cache with `on_unreachable`, `max_cache_age` and atomic swap — is
  declared in the design but not built. Vendored is the default, and the topology this was
  designed for uses only vendored, so the cache had no day-one users. Declaring
  `mode: reference` is an error that names the deferral; it never falls back to committing
  something the owner did not ask to commit. (#303)

## v0.7.5 — 2026-08-05

- feat(taste): `taste-police` — one generic hook that carries out `enforce:
  block`. It resolves the same folders the skill reads (project >
  `tastes-vendor` > user, replacing by name), takes the tastes whose `rule` the
  lint accepts, and tests `rule.match` against the command in process. No rule
  value ever reaches a shell, and adding a blocking taste changes no code: a
  test drops a second taste into the folder mid-run and it starts refusing, with
  no guard source naming anything it enforces. The refusal names the taste, its file, its own
  `remedy` and its own `override`; the override is honored inline on the command
  or from the environment, and a value that reads as off (empty, `0`, `false`,
  `no`, `off`) warns and still refuses. Three bounds keep someone else's regular
  expression from taking the session: `rule.match` caps at 200 characters (the
  lint refuses longer, so CI catches it), only the first 4000 characters of a
  command are examined, and the match itself runs on an abandonable thread with a
  250ms deadline — length is not safety, since `(a+)+$` is eight characters and
  doubles its work per character. The deadline lives in the evaluator rather than
  in either adapter, so the OpenCode lane, which matches inside the editor's own
  process where no outer timeout can reach, inherits it. A malformed taste, or
  one whose pattern outruns the deadline, is skipped by name and leaves every
  other taste binding; a hook that cannot run reports UNCHECKED rather than
  allowing quietly or refusing on its own uncertainty. Ships on both police lanes — `hooks/claude/taste-police.sh` and
  `plugins/taste-police.ts` — over one shared evaluator, so a taste cannot mean
  different things on different harnesses. `taste.enabled: false` makes it
  inert. (#302)
- feat(taste): managing the folder is **skill-driven, no CLI** — an owner
  decision, recorded here because the obvious shape was a `taste list|add|lint`
  command and there deliberately is none. `SKILL.md` carries the three surfaces
  instead: listing resolves to one row per name (scope, strength, enforce) and
  names the layers a scope shadowed, since the override is the answer someone is
  usually after; a dictated taste is a first-class capture path running the same
  dedupe, routing and merge-request discipline as a correction, asking for the
  why rather than inventing it and earning no enforcement by being dictated; and
  every write is linted with the skill's own `scripts/lint.ts` before the diff is
  shown, because a taste that fails the lint is not written yet. `lint.ts` stays
  skill-internal plumbing rather than becoming a PATH tool. (#302)

## v0.7.4 — 2026-08-05

- feat(skills): `taste` — one markdown file per convention, read by every
  harness agentkit installs to. A taste carries frontmatter an agent can filter
  on (`name` as the key, `scope`, `strength`, `enforce`, an optional declarative
  `rule`, `provenance`) and a body stating the preference, why it holds, and how
  to apply it. Scopes resolve project > external > user > kit, replacing by name
  rather than merging, so a repository's own file overrides the policy it
  subscribes to and the override is visible in that repository's diff. Learning
  fires only at an explicit correction: dedupe by name before writing, fork
  one-off (use the named override, touch nothing) from durable (supersede in
  place, never a `-v2` file), gate ceremony on `strength`, and route the
  preference to the scope that owns it instead of forking it locally. This slice
  ships the format, the skill, and `skills/taste/scripts/lint.ts`, which refuses
  a malformed folder in CI rather than in a future session. Enforcement is
  configuration the owner sets, never a rank a taste earns — and `block` is
  honestly documented as behaving like `check` until the generic `taste-police`
  hook lands. (#301)

## v0.7.3 — 2026-08-05

- docs(designer): the altitude rule — clarity outranks detail. The centerpiece
  figure carries every stage of its story at a glance, headline + centerpiece
  must pass a ten-second newcomer test, zooms come after the overview and are
  labeled as zooms, and evidence supports a figure the reader already
  understands rather than leading it. Distilled from an owner review where the
  measured-richer page read worse than a plainer one. (#292)
- fix(designer): standalone pages carry their own persisted theme toggle. The
  scaffold themed correctly through `prefers-color-scheme` and `data-theme`
  overrides, but a page hosted without chrome (a product repo, a raw publish)
  had nothing stamping `data-theme`, so viewers could never flip themes and the
  second theme went unseen. (#288)

- feat(skills): `designer` — bespoke, artifact-grade design pages. Carries the
  per-subject design method (semantic color families over a three-level surface
  stack, dual token-level theming, a chosen type system) and a component
  grammar with a verified working scaffold: page header with chips, section
  eyebrows, legend keys, product-surface mockups (toolbar, rails, dotted canvas
  with SVG edges, inspector), flow strips, counter step cards, phase cards,
  non-goal lists, sequence lanes (ordered messages without a mermaid runtime),
  and acceptance checklists. Verification is measured, not eyeballed:
  full-scrollHeight capture in both themes, DOM-probed figure endpoints,
  overflow assertions, and computed ≥4.5:1 contrast for every semantic
  text/ground pair. `architect` routes design proposals and product-design briefs
  through it, and `publish-page` points bespoke raw design pages at it, so a PD
  comes out at the grade a Claude artifact produces without manual redesign.
  (#286)

## v0.7.2 — 2026-08-02

- feat(pages): issue 90-day device credentials with explicit `pages:write`
  and `pages:delete` scopes, enforce the scope required by each operation, and
  backfill existing devices through an immutable D1 migration. The account
  dashboard shows each device's grants and expiry, while a rejected stored
  credential starts device authorization again instead of leaving the
  publisher at an unactionable `401`.
- feat(pages): bound each device to 60 publish/delete operations per minute in
  D1, with a configurable ceiling and `Retry-After` on `429`. This complements
  the existing 5 MB page limit and 100-page per-account quota.

## v0.7.1 — 2026-08-02

- fix(pages): add a forward D1 migration for `page_access_tokens`. The accounts
  migration was squashed during active development after production had already
  recorded its filename, so D1 skipped the expanded file and invite revocation
  failed when it tried to clear a page-scoped access grant.

## v0.7.0 — 2026-08-02

- feat(pages): replace anonymous publishing with Assay accounts and per-device
  credentials. New pages are private and owned by the verified Assay user; the
  account dashboard lists their pages and publishing devices, creates revocable
  share links, grants and removes access by verified email, and revokes device
  credentials. The account control plane lives on `account.agentkit.sbs`, while
  arbitrary rendered HTML stays on `pages.agentkit.sbs`; a host-only session is
  exchanged for a random ten-minute capability scoped to one page, so published
  JavaScript never shares the dashboard's origin or cookie. The site deployment
  API remains separately credentialed on `agentkit.sbs`.
- feat(git-police): a branch WIP cap refuses creating a branch while unfinished
  ones are already open on the repository. `mr-police` has capped open merge
  requests at one for a while, but an agent that never opens an MR never meets
  that gate — measured on one repository, eleven unmerged branches against a
  single MR. Branch creation is the chokepoint that catches it.
  Finished is the forge's answer, never git topology, for the reason `wip`
  records: a squash-merged branch stays a non-ancestor of the default branch
  forever, and every git-only rule reports it as outstanding. Branches the forge
  says merged or closed drop out, as do branches with nothing committed and
  branches a worktree is holding. That last one matters: under one worktree per
  agent, counting held branches would refuse agent B a branch because agent A is
  mid-flight, and would name a branch whose deletion destroys a live checkout.
  The stale-branch rule already excludes those for the same reason, and a gone
  upstream is likewise left to it.
  `AGENTKIT_BRANCH_WIP_MAX=<n>` raises the ceiling, inline or from the
  environment. Exactly `off` disables the cap; any other unusable value (`0`,
  `-1`, a typo) warns and falls back to `1`, because a guard that a mistyped
  value switches off silently is the failure this rule exists to close.
  Three outcomes stay distinguishable: silence when the repository is clean, a
  refusal naming the branches when it is not, and an `UNCHECKED` reminder — never
  a refusal — when no forge could be reached, because blocking a developer on a
  network hiccup is worse than the sprawl. A forge call that fails or answers
  with something other than a JSON array is that third case, not an empty
  backlog.
- feat(issue-police): a new hook refuses `gh issue create` / `glab issue create`
  unless the issue body carries a `Disposition:` line. Presence only — the hook
  forms no opinion on the answer, and the issue-lifecycle skills teach what to
  write. Instructions alone are demonstrably routed around: a working one-MR cap
  was bypassed eleven times by simply never opening an MR.
- docs(issue-lifecycle): both lifecycle skills now separate three things that
  look identical at the moment you type `issue create`. New work is filed and
  branched. Scope carved out of the issue you are working on right now is a
  **deferral** needing the operator's sign-off, not a silent file. A review
  finding defaults to being fixed in the change that caused it; filing is the
  exception and has to be justified. Auto-filing every finding is what ran one
  repository's backlog to 34 issues in three days with 21 still open.

## v0.6.4 — 2026-08-02

- feat(themes): editorial typography for published pages, and a light mode that
  is a warm paper ground in its own right rather than an inversion of the dark
  palette. Headline clamps rather than sitting at a flat size, the lede is
  selected structurally so a markdown author gets it by writing a paragraph
  after the title, and prose, headings and full-bleed content sit at three
  distinct width tiers so a heading no longer overhangs the prose beneath it.
  A callout's label is now marked by the renderer rather than guessed at by
  position: `:first-child` counts element children, so CSS cannot tell a label
  from a bold phrase that merely happens to be the first element in a sentence,
  and every spelling an author writes — inline, a blank line inside the div, an
  `<h3>`, a paragraph the author wrapped themselves — renders identically, at
  one height, with the label taking its own rail's colour. Bold anywhere else
  stays body text. Every ink and ground pair the themes actually paint was
  recomputed on the new ground before shipping; the worst measures 4.84:1
- fix(diagram): one colour normalisation, applied to both the registered fill
  and the painted value and shared by the attribute and CSS-block paths.
  `rgb(1 2 3)`, `rgb(1,2,3)`, 3-digit, 6-digit and 8-digit hex are the same
  colour when they are the same colour, and an alpha-bearing paint is refused
  rather than silently flattened to an opaque `currentColor`. Previously a mark
  could ship half baked with nothing raised
- feat(diagram,pages): monochrome vendor marks are re-inlined as `<svg>` so the
  page theme drives their ink, since one baked grey cannot clear contrast on
  both the dark and the light node fill; full-colour logos are left untouched.
  `find-icon` searches the manifest and reports set, licence and colour class,
  and an unknown icon suggests real candidates. The doc theme gains a sticky
  labelled section nav in place of the unlabelled dot rail, and both themes gain
  `.callout` severities contrast-checked at 4.5:1. The hand-written light plate
  is gone — it stayed white in dark mode — so a page following the old plate
  recipe should drop it
- feat(wip): `wip` reports what was started and not finished in a repository —
  branches with age and commit count, worktrees with a loud warning on dirty
  ones, open merge requests or pull requests and what holds each, open issues
  you authored (separating those whose text says they were carved out of other
  work), and plans with unclosed gaps. GitHub and GitLab both resolve from the
  `origin` host, including self-hosted.
  Whether a branch is finished is the **forge's** answer, never git topology. A
  squash merge destroys the topological evidence by design, and measured against
  nine branches of known outcome every git-only rule called all seven merged ones
  outstanding: ancestry counts, two-dot and three-dot diffs, and an in-memory
  `merge-tree` tree comparison alike — the last passing a two-commit fixture and
  failing on a real repository, because a fixture whose default branch has not
  moved cannot distinguish the case it exists to prove. States are separated into
  merged (cleanup), closed-without-merging (a decision), open, and never-opened
  (the interesting one). With no forge reachable there is no local rule to fall
  back to, so the branch state is reported as UNKNOWN and marked DEGRADED rather
  than guessed at in the alarming direction.
  The headline counts unfinished branches only — branches, worktrees, issues and
  plan gaps are four different things with four different remedies, and one
  number covering all of them cannot be acted on; the rest are broken out on a
  `COUNTS` line. A branch with nothing committed, no worktree checked out on it,
  and no change ever opened is hidden as never-started, which on one real
  repository removed 20 of 41 branches (all worktree-harness bookkeeping) and
  took the headline from 150 to 4. The rule is structural rather than by name:
  having commits disqualifies a branch from being hidden, so it cannot bury a
  harness branch that did real work, and a dirty worktree keeps a zero-commit
  branch visible because that is where uncommitted work lives. What is hidden is
  counted and named in a NOTE
- feat(plan-gate): a plan may not be treated as done while its own gaps section
  lists work that is neither ticked, struck through, nor carrying an issue
  reference. `tools/plan-gate` is the single parser; `plan-police` is a
  PreToolUse hook on `Edit|Write` that judges the content an edit is about to
  land and refuses the edit, with `AGENTKIT_SKIP_HOOKS=plan-police` as the
  recorded exception. Plan layout is discovered from common conventions and
  overridable per repository under `wip:` in `.agentkit/config.yaml`

## v0.6.3 — 2026-07-31

- perf(ci): `agentkit:test-full` runs the slice inventory as concurrent per-file
  `bun test` children (`scripts/run-test-slices.ts`), buffering each file's
  output until it finishes so the transcript stays readable; a child that ends
  without a completion summary is reported as a failure rather than counted as
  a pass. CI wall clock drops from 366s to 108-151s on `ubuntu-24.04` and from
  608s to 154s on the self-hosted macOS runner. Lane count defaults to
  `min(4, cores/2)`; `--lanes N` overrides it (a flag, because the installed
  `bounded-run` neither forwards `AGENTKIT_TEST_CONCURRENCY` nor accepts an
  `env NAME=value` prefix) and `--serial` restores the one-at-a-time run
- perf(tests): the install suites set `AGENTKIT_SKIP_SKILL_DEPS=1` — exactly one
  test, the first in `tests/install-prompt.test.ts`, still resolves and builds
  real skill dependencies
- fix(ci): `tests/hook-supervisor.test.ts` runs with the machine to itself. It
  asserts `fail-closed-hook.sh` relays its child inside a one-second deadline,
  which lane contention makes the child miss — the supervisor then fails closed
  correctly and the assertion breaks on load rather than on behaviour

## v0.6.2 — 2026-07-31

- fix(site): archived doc versions carry an injected, version-independent
  switching banner — a tag-era page without the picker no longer strands the
  reader; the banner reads `/docs/versions.json`, so old archives list even
  releases that postdate them
- feat(site): the current docs build emits `/docs/versions.json`, the one
  source the header picker and the archive banner share
- ci: the docs publish builds and uploads an archived site per release, so its
  timeout moves from 20 to 45 minutes — the v0.6.1 tag run died mid-upload,
  which is why v0.6.1 has no GitHub Release or docs deploy (#240)
- ci: a tag reuses the green full-suite run of its exact commit instead of
  re-running both platform suites on a SHA the main push just tested (#243)
- ci: archives publish incrementally — a slug whose live `archive-stamp.txt`
  matches (tag, tag sha, banner hash) is neither rebuilt nor re-uploaded, and
  the prune spares it; dropped slugs still prune (#243)

## v0.6.1 — 2026-07-31

- **Enforcement is now opt-in everywhere** (#237). The `resource-police` and
  `delegation-police` units default to disabled: nothing is bounded and no
  delegated/privileged command is blocked until the corresponding section in
  `~/.config/agentkit/config.yaml` sets `enabled: true`. The Claude/Grok hook
  and OpenCode plugin read the config at runtime; the Codex policy files
  install, regenerate, or uninstall from the config on each `install.sh` run
- feat(config): `resource-police.bounded` class list tunes which command
  families require `bounded-run` (`js-packages`, `js-scripts`, `typescript`,
  `playwright`, `cargo`, `go`, `moon`, `python`); the installed Codex resource
  policy is filtered to the same classes
- fix(codex): the delegation policy no longer blanket-blocks engine
  administration groups — read-only diagnostics (`docker system df`,
  `docker buildx ls`, `docker volume ls`, `podman container inspect`, …) are
  allowed when the unit is enabled, with forbidden/allowed lists kept disjoint
- fix(codex): `pkg-police.rules` installs only when the config names
  `pkg-police.manager: bun` explicitly, matching the configurable-manager
  design; `auto`/`off`/other managers remove it (#193)
- fix(bounded-run): `env VAR=value …` prefixes are unwrapped and the real
  child command classified, so `bounded-run -- env CI=1 bun test` works while
  privileged/delegating children stay refused; the Codex rules no longer
  reject `env` as a bounded-run child
- feat(install): managed Codex policies reconcile on upgrade — a policy that
  is deselected, disabled, or platform-unsupported is removed from
  `~/.codex/rules/` without touching user rules such as `default.rules`
- feat(install): `install.sh --uninstall` removes everything the installer
  wrote and reverts its managed edits in `~/.claude/settings.json`,
  `~/.claude/CLAUDE.md`, `opencode.json`, Codex `config.toml`/`hooks.json`,
  and `~/.bashrc`, preserving user content; a new `uninstall` skill guides
  per-kit removal (`--drop <kit>`) and full removal
- fix(site): the docs version picker is back, and the site title on docs pages
  links to the main site again
- docs: enforcement pages describe the opt-in model; the stale claim that
  `review-discipline` is a core instruction is corrected; weakness-flavoured
  warning callouts reworked into neutral notes

## v0.6.0 — 2026-07-30

- feat(memory): opt-in **memory** kit — a per-project `brain/` vault the agent
  reads at session start, with `reflect`/`meditate`/`ruminate` skills that
  route recurring lessons into hooks and rules before notes, two vault-plumbing
  hooks, and one-line per-kit install shims under `kits/<id>` (#234)
- ci: the affected-tests budget matches its full-suite escalation path, which
  exceeds 30 minutes on the self-hosted Mac (#234)
- ci: merge-queue readiness, cancellation-aware gate, de-flaked git fixtures
  (#229)

## v0.5.3 — 2026-07-30

- fix(site): the advertised version derives from the release tag at build time;
  the committed copy that went five releases stale is gone (#220)
- feat(install): `~/.agentkit/version` stamp, and a session-start notice when a
  newer release exists — notify only, cached a day, silent on any failure (#225)
- ci: macOS jobs run on the self-hosted Mac when it is online and idle, with
  the hosted runner as the automatic fallback; fork PRs never reach it (#219)
- fix(tests): the mermaid browser harness retries a not-yet-ready devtools
  endpoint instead of dying on Chrome's non-atomic port-file write (#223)
- docs: archived versions build from their own git tags at publish time instead
  of living as page copies on `main` that current code could break (#228)

## v0.5.2 — 2026-07-30

- the install unit is now a **kit**: `skills/KITS` manifest, `--with <kit>`,
  state in `~/.agentkit/kits`; four kits — `core`, `product`, `advisory-review`,
  `adversarial-review` (#215)
- the merge-gate kit is named **adversarial-review** for what it does
  (previously `strict-review`, before that `review`)
- upgrades inherit the recorded selection across the rename and retire stale
  artifacts automatically: the old state file and Claude plugins under retired
  ids; hand-edited state files (missing trailing newline, CRLF) survive intact

## v0.5.1 — 2026-07-30

- deploys prune what the build no longer contains, so renamed pages stop being
  served from stale copies (#213)

## v0.5.0 — 2026-07-30

- two independent, explicit opt-in review modes: `advisory-review` (a
  non-authoring reviewer pass as an always-loaded instruction) joins
  `strict-review` (adversarial lane + evidence records + merge gate) (#206)
- the GitHub Release is published as the last act of a tag push (#209)
- the README skills table is generated from the tree (#212)

## v0.4.5 — 2026-07-30

- the marketing site lives in this repository (#205)
- installs resolve the newest release tag, not `main` (#203)
- Starlight docs site in-repo: generated reference tables, versioned releases (#196)

## v0.4.4 — 2026-07-30

- pkg-police: close the bypasses v0.4.3 shipped (#199)

## v0.4.3 — 2026-07-30

- pkg-police: package manager is configurable, inferred from the lockfile by
  default (#194)

## v0.4.2 — 2026-07-30

- the `review` group is renamed `strict-review`; `--with review` stays as an
  alias (#192)

## v0.4.1 — 2026-07-30

- curl-pipe bootstrap: one command installs the latest release (#185)
- review-discipline core instruction layer (#188)
- installs stop wiping foreign helpers from the shared hooks lib dir (#184)

## v0.4.0 — 2026-07-29

First tagged release. The kit as it stood: police hooks on four surfaces
(Claude Code, OpenCode, Codex, Grok), the skills tree with the interactive
group picker, explicit opt-in review machinery, product-intelligence briefs
and slide decks, diagram source extractors and vendor icon packs, the
preflight build gate with the BUILD-DISCIPLINE failure catalogue, and the
multi-page site on the apex host.
