---
name: model-routing
description: >-
  Use when delegating work to subagents or choosing a model for a task, when a session is burning
  premium-model tokens or a usage limit on mechanical work, or when setting up a cheaper worker
  model (a DeepSeek-class model behind an Anthropic-compatible endpoint) with a cost ledger. Covers
  which tier takes which task, when to escalate, the quality gates that keep cheap output from
  degrading the codebase, how to brief a worker, and how to report real savings.
---

# Model routing

Send each task to the cheapest tier that keeps the result correct, and prove correctness with
something other than the cheap tier's own say-so. Cost is the secondary goal; code quality,
architecture and depth of thought are the primary one. A task that fails the rubric below does not
go to a cheaper tier because the budget is tight.

## Tiers

| Tier         | Takes                                                                   | Check that closes it                       |
| ------------ | ----------------------------------------------------------------------- | ------------------------------------------ |
| Cheap worker | Fully specified, mechanical work that a deterministic check can verify  | Test, CI, contract or diff-shape passes    |
| Sonnet       | Implementing a change someone has already specified                     | Tests, plus review at the gate below       |
| Opus         | Judgment: design, ambiguity, risk, and review of what merges to protect | Its own written reasoning, which you check |

### Cheap worker: all four must hold

1. **Fully specified.** You can write the brief so that two different workers would do the same thing.
2. **Mechanical.** No design choice, naming decision or trade-off is left for the worker.
3. **Verifiable by a deterministic check.** A test, CI run, linter, contract or exact `git` outcome
   says pass or fail. "Looks right" is not a check.
4. **Safe to send out.** The code and data in scope may be sent to the worker's provider. The
   worker's endpoint is a third party; if the repository, a log or a fixture holds anything that
   must not leave your control, the job does not qualify.

Examples that qualify:

- merging main into a branch and reporting conflicts without resolving non-trivial ones
- fixing a named failing test when the error text is in the brief
- waiting on CI and reporting the result
- re-dating migrations so their order is ascending
- renames and other find-and-replace refactors that the compiler or tests verify
- triage lists: sorting parked MRs or issues by stated criteria

### Sonnet

Implementation of a change whose shape is already decided: add the endpoint the design describes,
write the tests the plan lists, port a module following an existing one. The decision is made; the
work is writing it correctly.

### Opus

- architecture and design, including choosing between approaches
- security and privacy review
- debugging where the cause is not yet known
- review of anything cheaper tiers produced that merges to a protected branch or touches production

If you are unsure between two tiers, take the higher one. The failure the rubric guards against is
a cheap tier making a judgment call nobody notices it made.

## Choose the model per job

Inside the worker tier the models are not interchangeable. Pick by the work, not by the price tag,
and pass it with `--model`:

| Work                                                                  | Model class                 | Example ids (illustrative) |
| --------------------------------------------------------------------- | --------------------------- | -------------------------- |
| Mechanical, short-context jobs: merges, renames, CI waits, test fixes | A small, fast "flash" model | `deepseek-v4.1-flash`      |
| Reading a lot before acting: long logs, large diffs, many-file triage | A larger long-context model | `kimi-k3.1-pro`, `glm-5.3` |

```bash
cheap-worker run --model kimi-k3.1-pro triage-parked-mrs 'Read,Bash(gh pr list:*)' "$(cat brief.md)"
```

The ids above are examples; what your endpoint serves decides. Route on cost and difficulty only: a
job a worker model cannot finish is escalated up the tiers, never handed sideways to another worker
model for a different answer.

Every model you use needs a price in `~/.config/agentkit/cheap-worker-prices.txt`, one line each:
`<model-id> <input> <cache-read> <cache-write> <output>`, USD per million tokens. A model with no
price is recorded as unpriced in the ledger and left out of the savings totals; it is never counted
as free. The same goes for a job whose result carries no usage data.

## Escalate, do not retry at the same tier

Move the task up one tier when any of these happens:

- the worker reports a block (a hook, a permission, a missing input). Do not widen its permissions
  to get past it; decide whether the block was correct.
- the deterministic check fails twice. A third attempt by the same tier is the same bet again.
- the task turns out to need judgment: the worker asks which of two things to do, or its diff
  touches files the brief did not name.

An escalation carries the worker's transcript summary and the failing check output, so the next
tier starts where the last stopped.

## Quality gates

Cheap output reaches a shared branch only through all four:

1. **A deterministic check passes, and you ran it.** The dispatcher runs the test suite, CI or type
   check itself and records the number it printed. The worker's own "tests pass" is a claim, not
   evidence.
2. **A stronger model reviews every non-trivial diff before merge.** One rule: Sonnet may review
   work on a feature branch; Opus reviews anything that merges to a protected branch or touches
   production. The reviewer did not write the diff. A diff is trivial only when it is mechanical and
   fully verified, such as a merge commit with no conflicts or a rename the compiler confirmed. Any
   diff that touches tests or assertions is never trivial.
3. **Workers never merge to a protected branch and never touch production.** They push to a feature
   branch and report. Merging, deploying and anything that changes live infrastructure is done by
   the tier that reviewed. Enforce this where the worker cannot undo it: server-side branch
   protection and required checks are the real guard, because a worker's allowed-tools list and
   hooks only make a bad action less likely.
4. **The brief is the whole spec.** If a decision is not in the brief, the worker was not asked to
   make it. Anything the worker decided anyway is a review finding.

## Workers obey the same rules

A cheap worker gets the same house rules as the main agent, no fewer. Cheap must not mean unruly:
a worker that ignores the commit-identity, branch, secrets, heavy-work or production rules costs
more to clean up than it saved.

`cheap-worker` builds the worker's `CLAUDE.md` for you. On every launch it refreshes a managed block
holding a short machine-rules section (identity, branch workflow, no rebase or force push, secrets,
heavy-work wrapper, no production without an explicit brief, never weaken a test) and an `@`-import
of every file in your agentkit rules directory (`~/.agentkit/rules`, or `CHEAP_WORKER_RULES_DIR`).
Put your own machine rules in a file and point `CHEAP_WORKER_MACHINE_RULES` at it to replace the
built-in section. Text you add outside the block is kept; a `CLAUDE.md` with no block is yours and
is never touched, though the tool warns that it has none. Run `cheap-worker init` to see the path,
and read it before the first job.

Hooks do not substitute for this: they stop a violation, the rules prevent the attempt. The reverse
holds too, so `run` refuses to start when the worker's config directory has no `PreToolUse` hooks.
Copy the guards you rely on into its `settings.json` first; guards that come only from plugins are
not counted. `CHEAP_WORKER_ALLOW_NO_HOOKS=1` is the
explicit way past that check.

## Brief a worker

A worker has none of your context. Write the brief so that it could be handed to a stranger:

- **Goal and done-condition** in one sentence each, with the exact check command and what passing
  looks like.
- **Everything it needs inline**: the branch, the failing test's name and error text, the files in
  scope, the base to compare against.
- **Allowed tools, listed explicitly and narrowly**: `Bash(git push origin feat/*),Read,Edit`, not
  `Bash(git:*)`. Name the exact commands the job needs.
- **One command per Bash call.** No `&&` or `;` chains. Permission modes that deny unlisted
  commands deny chains too.
- **Environment through `--env`, never as a prefix.** A command written `KEY=VAL tool ...` does not
  match an allowed-tools pattern such as `Bash(tool:*)`, so the worker is blocked. Pass what the job
  needs in the worker's environment: `cheap-worker run --env KEY=VAL ...`, repeatable. It cannot set
  `ANTHROPIC_*`, `CHEAP_WORKER_*`, `CLAUDE_*`, proxy variables (`HTTPS_PROXY` and kin, in either case),
  TLS-trust variables (`SSL_CERT_*`, anything with `_CA_` in its name), `NODE_*`, `BUN_*`, `PATH`,
  `HOME`, `BASH_ENV` or other variables that steer the shell, the loader or the runtime. `--env` is not for secrets: the values are visible in `ps` and in
  the worker's transcript. Give the job a credential through a file the brief names, scoped to it.
- **Stop conditions**: on any block, stop and report; never retry a variant to get around a hook.
- **What not to do**: no merge to protected branches, no force push, no amend, no file outside scope.

Run it with `cheap-worker`:

```bash
cheap-worker run --env MY_LIMIT=2 merge-main 'Bash(git fetch:*),Bash(git merge:*),Read' "$(cat brief.md)"
```

## Set up the worker tier

`cheap-worker` points Claude Code at any Anthropic-compatible endpoint, runs it with a slim config
directory (no plugins, no global instructions prepended to every request, only the hooks and rules
described above), and appends one ledger line per job. Configuration is `CHEAP_WORKER_*` environment
variables or `~/.config/agentkit/cheap-worker.env`; run `cheap-worker --help` for every key.

```bash
export CHEAP_WORKER_BASE_URL=https://your-provider.example/anthropic
export CHEAP_WORKER_MODEL=your-cheap-model
export CHEAP_WORKER_API_KEY=...            # or CHEAP_WORKER_KEY_CMD='your-vault read ...'
export CHEAP_WORKER_PRICE_IN=0.06 CHEAP_WORKER_PRICE_CACHE=0.003
export CHEAP_WORKER_PRICE_CACHE_WRITE=0.075 CHEAP_WORKER_PRICE_OUT=0.24
```

The four prices cover the default model; others come from the prices file above. Prices are your
provider's USD per million tokens and have no defaults: a guessed price turns the savings figure
into fiction, so an unpriced job is flagged instead. The reference prices, which say what the job
would have cost on the tier you would otherwise have used, default to Claude Sonnet 5.5 list prices
(2 / 0.10 / 2.50 / 10). Set `CHEAP_WORKER_REF_PRICE_*` and `CHEAP_WORKER_REF_LABEL` to match your
own tier; the label appears in the ledger and the savings report.

What the tool does with the key, and what it cannot do:

- It reads the key once per job, removes every ambient `ANTHROPIC_*`, `CLAUDE_CODE_USE_*` and
  `CHEAP_WORKER_*` credential from the worker's environment, and sets
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`. Without that last variable the worker's Bash commands see
  the key: Claude Code 2.1.339 was observed passing `ANTHROPIC_AUTH_TOKEN` to a Bash subprocess
  that ran `env`, and with it set the variable was gone. Older versions may ignore the setting, so
  re-check after upgrading Claude Code.
- The worker still inherits the rest of the dispatcher's environment. Start jobs from a shell that
  holds no credentials the worker should not have.
- The provider sees every prompt and tool result. Prefer a key made for the worker tier, with its
  own spend cap, that you can revoke without touching anything else.
- `CHEAP_WORKER_FULL=1` runs the worker on your normal Claude config. That config's `settings.json`
  `env` block and `apiKeyHelper` can carry credentials; do not use it until you have read both.

The slim directory has none of your guard hooks unless you copy them into its `settings.json`.

Choosing the cheap model is an empirical question. Run the same five mechanical jobs on each
candidate, compare the check outcomes and the ledger cost, and keep the one that passes without
retries. A cheaper model that needs two escalations costs more than a dearer one that does not.

## Measure

Report numbers from the tools, never estimates:

- `cheap-worker savings`: jobs, how many succeeded, how many were unpriced and on which models,
  worker spend, `saved_usd` from successful jobs only, `failed_worker_usd` on its own, and
  `net_saved_usd` after the failures. It names the reference tier the comparison used.
- The ledger itself: `~/.local/state/cheap-worker/ledger.jsonl`, one JSON line per job with tokens
  including cache writes, both costs, exit code and the first 300 characters of the result. The
  files beside it are the full run output; `cheap-worker prune 14` deletes those older than 14 days
  and leaves the ledger.
- `ccusage` (`bunx ccusage daily`, `bunx ccusage blocks --active`) for what the premium tiers
  burned, as API-equivalent dollars.

Count a job's saving only if it passed its check. Jobs that were escalated cost their worker spend
plus the higher tier; report those too.

## Mistakes

| Mistake                                                   | Fix                                                     |
| --------------------------------------------------------- | ------------------------------------------------------- |
| Handing a worker "fix the flaky tests"                    | Name the test and paste the error, or use a higher tier |
| Letting a worker resolve a semantic merge conflict        | It reports the conflict; Sonnet or Opus resolves it     |
| Accepting "tests pass" from the worker's own summary      | Run the check yourself, read the printed count          |
| Widening allowed tools after a block                      | Treat the block as information and escalate             |
| Merging cheap output because the diff is small            | Small is not trivial: apply gate 2                      |
| Waving through a diff that edits a test                   | It is never trivial: review the assertion change        |
| Quoting savings from a rate card                          | Run `cheap-worker savings`                              |
| Giving workers a bare config with no house rules or hooks | Keep the managed block; `run` checks for hooks          |
| Sending a repository with secrets in it to the worker     | It fails condition 4; keep it on your own tiers         |
