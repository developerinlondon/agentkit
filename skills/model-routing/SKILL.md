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

| Tier         | Takes                                                                                | Check that closes it                       |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------ |
| Cheap worker | Fully specified, mechanical work that a deterministic check can verify               | Test, CI, contract or diff-shape passes    |
| Sonnet       | Implementing a change someone has already specified                                  | Tests plus a review at the gate below      |
| Opus         | Judgment: design, ambiguity, risk, and the final look at what cheaper tiers produced | Its own written reasoning, reviewed by you |

### Cheap worker: all three must hold

1. **Fully specified.** You can write the brief so that two different workers would do the same thing.
2. **Mechanical.** No design choice, naming decision or trade-off is left for the worker.
3. **Verifiable by a deterministic check.** A test, CI run, linter, contract or exact `git` outcome
   says pass or fail. "Looks right" is not a check.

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
- the final review of anything a cheaper tier produced that touches production or a shared surface
  (protected branches, released packages, infrastructure, public docs, data)

If you are unsure between two tiers, take the higher one. The failure the rubric guards against is
a cheap tier making a judgment call nobody notices it made.

## Escalate, do not retry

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

1. **A deterministic check passes.** Test suite, CI, type check or contract. Record the number it
   printed, not the exit status alone.
2. **A stronger model reviews every non-trivial diff before merge.** Trivial means a mechanical,
   fully verified change such as a merge commit with no conflicts, or a rename the compiler
   confirmed. Everything else is read by Sonnet or Opus, who did not write it.
3. **Workers never merge to a protected branch and never touch production.** They push to a feature
   branch and report. Merging, deploying and anything that changes live infrastructure is done by
   the tier that reviewed.
4. **The brief is the whole spec.** If a decision is not in the brief, the worker was not asked to
   make it. Anything the worker decided anyway is a review finding.

## Brief a worker

A worker has none of your context. Write the brief so that it could be handed to a stranger:

- **Goal and done-condition** in one sentence each, with the exact check command and what passing
  looks like.
- **Everything it needs inline**: the branch, the failing test's name and error text, the files in
  scope, the base to compare against.
- **Allowed tools, listed explicitly**, narrowest that works: `Bash(git:*),Read,Edit`, not a blanket.
- **One command per Bash call.** No `&&` or `;` chains. Permission modes that deny unlisted
  commands deny chains too.
- **Stop conditions**: on any block, stop and report; never retry a variant to get around a hook.
- **What not to do**: no merge to protected branches, no force push, no amend, no file outside scope.

Run it with `cheap-worker`:

```bash
cheap-worker run merge-main 'Bash(git:*),Read' "$(cat brief.md)"
```

## Set up the worker tier

`cheap-worker` points Claude Code at any Anthropic-compatible endpoint, runs it with a slim config
directory (no plugins, no global instructions prepended to every request, only the hooks you put
there), and appends one ledger line per job. Configuration is `CHEAP_WORKER_*` environment variables
or `~/.config/agentkit/cheap-worker.env`; run `cheap-worker --help` for every key.

```bash
export CHEAP_WORKER_BASE_URL=https://your-provider.example/anthropic
export CHEAP_WORKER_MODEL=your-cheap-model
export CHEAP_WORKER_API_KEY=...            # or CHEAP_WORKER_KEY_CMD='your-vault read ...'
export CHEAP_WORKER_PRICE_IN=0.06 CHEAP_WORKER_PRICE_CACHE=0.003 CHEAP_WORKER_PRICE_OUT=0.24
```

Prices are your provider's USD per million tokens and have no defaults: a guessed price turns the
savings figure into fiction. The reference prices (what the job would have cost on the tier you
would otherwise have used) default to 2 / 0.10 / 10; set `CHEAP_WORKER_REF_PRICE_*` to match.

The slim directory has none of your guard hooks unless you copy them into its `settings.json`. Do
that before letting a worker touch a real repository: the guards that stop a force push from you
should stop one from the worker.

Choosing the cheap model is an empirical question. Run the same five mechanical jobs on each
candidate, compare the check outcomes and the ledger cost, and keep the one that passes without
retries. A cheaper model that needs two escalations costs more than a dearer one that does not.

## Measure

Report numbers from the tools, never estimates:

- `cheap-worker savings`: jobs, how many succeeded, worker spend, reference spend, saved.
- The ledger itself: `~/.local/state/cheap-worker/ledger.jsonl`, one JSON line per job with tokens,
  both costs, exit code and the first 300 characters of the result.
- `ccusage` (`bunx ccusage daily`, `bunx ccusage blocks --active`) for what the premium tiers
  burned, as API-equivalent dollars.

Count a job's saving only if it passed its check. Jobs that were escalated cost their worker spend
plus the higher tier; report those too.

## Mistakes

| Mistake                                              | Fix                                                     |
| ---------------------------------------------------- | ------------------------------------------------------- |
| Handing a worker "fix the flaky tests"               | Name the test and paste the error, or use a higher tier |
| Letting a worker resolve a semantic merge conflict   | It reports the conflict; Sonnet or Opus resolves it     |
| Accepting "tests pass" from the worker's own summary | Run the check yourself, read the printed count          |
| Widening allowed tools after a block                 | Treat the block as information and escalate             |
| Merging cheap output because the diff is small       | Small is not trivial: apply gate 2                      |
| Quoting savings from a rate card                     | Run `cheap-worker savings`                              |
