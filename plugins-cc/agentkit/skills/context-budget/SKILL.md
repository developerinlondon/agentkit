---
name: context-budget
description: >-
  Keep agent session context small to stop token drain and slow replies. Use for every
  long-running or tool-heavy session, when designing agent workflows, dispatching work to
  agents (including Neutron Core / Orbit workers and woken sessions), choosing between
  inline tool calls, bundled scripts, Assay stdlib calls, and subagents, and whenever a
  session's per-call input keeps growing (sluggish typing, seconds-long waits before the
  first token, subscription quota burning faster than the work done).
---

# Context Budget

Every model call re-sends the whole conversation so far. Prompt caching makes re-reads
cheap, but the meter and the latency still grow with the pile: step N costs roughly N
times a fresh session's first call, and total burn grows quadratically with the number
of steps. A session that starts at ~50k tokens and ratchets to 150k+ triples the cost
of every later step and makes replies sluggish. The budget below keeps sessions in the
cheap zone.

## The budget

- **One session per task.** Start fresh for each new task; a fresh session pays only the
  fixed preamble (system prompt, rules files, tool catalogs). Do not restart mid-task
  without reason — that loses the prompt cache and re-reads the preamble fresh.
- **Soft ceiling ~120k tokens of per-call input.** Past it, wrap up deliberately:
  write a handover note (memory file or task comment with state, decisions, next step),
  then start a fresh session from the note. Do not drift to 200k–350k; every step there
  costs 4–7x a fresh session.
- **Running out is not a failure.** Nothing breaks at the ceiling. The harness will
  eventually compact (replace old turns with a lossy summary) — cheap but forgetful.
  Deliberate handover to a fresh session is strictly better than forced compaction:
  you choose what survives, verbatim, instead of a summary guessing. If a session is
  compacted anyway, re-read the handover note and task state before continuing.

## Keep tool output out of the pile

- **Summarize at the source.** Return counts, tails, and verdicts — never raw dumps.
  No unbounded `ps aux`, `cat` of big files, full build logs, or full `git diff` of
  huge trees into context. Cap a tool result at ~100 lines; persist the full output to
  a file and return the path plus the useful slice.
- **One giant dump poisons every later call.** A 30KB tool result is ~7k tokens paid
  again on _every_ subsequent step until compaction. Truncation by the harness is a
  safety net, not a strategy.
- Prefer structured queries (`grep -c`, `wc`, `git diff --stat`, `jq` projections) over
  fetching documents and reading them in context; fetch by slice when needed.

## Batch steps; script the deterministic parts

- **Parallel tool calls in one block** count as one model round-trip. Sequential
  one-call-at-a-time work multiplies round-trips, and each round-trip re-sends the
  growing pile.
- **Bundle deterministic sequences into one script run** — an Assay Lua script or a
  shell script — and return only the verdict. Inside the script, later steps may
  branch on earlier output (exit codes, needles, parsed JSON) with no model
  round-trip at all. Only steps that need model _judgment_ should come back to the
  model. Examples: run several suites and print one PASS/FAIL line each; poll a
  service until ready; collect versions and hashes into one summary.
- **Prefer Assay stdlib over shelling out** where a module exists (`assay modules`
  lists them; `assay.agents.ask` dispatches to catalog agents from Lua). Note
  `assay.authz` is Assay's own built-in authorization engine for agentauthz fixtures —
  it is not rauthz. For rauthz, use the rauthz stdlib module when your Assay build
  provides one (check `assay modules`); otherwise drive the `rauthz` binary via
  `shell.exec` as in neutroncore's `scripts/rauthz.test.lua`. Check timed-out results explicitly and dump a
  log tail on failure — a timed-out `shell.exec` returns no partial output.
- Recurring verification suites belong in committed Assay scripts (see the lab's
  Assay standing rule), run through `agentkit-run`. Ad-hoc one-off bundles may be
  plain shell scripts with the same PASS-only discipline.

## Delegate exploration to subagents

- Wide or dump-heavy exploration (searching many files, reading logs, surveying a
  repo) goes to a subagent: its context absorbs the raw material and only a digest
  returns to the main session. Each child pays the fixed preamble once, so delegate
  when the digging is large; keep tiny lookups (one `grep`, one small read) inline.
- Harnesses do not delegate by default — the main agent chooses. Ask for subagents
  explicitly when a task is exploration-heavy, and state in the brief: read-only or
  write scope, exact deliverable, and "return numbers and paths, not dumps".

## Dispatch and wake policy

- **A wake costs the whole pile.** Delivering a small message to a mature session
  triggers a full-context model call. For small tasks, spawn a fresh worker/session
  instead of waking a large one; reserve wakes for sessions that own the context.
- **Preamble is per-session rent.** Every spawned worker session pays the fixed
  preamble on its first call (~48k tokens on this lab's full rules/tool setup).
  Fewer, shorter-lived workers with narrow briefs beat many chatty long-lived ones.
- **Live facts come from the control plane, not from rules files.** Agent identity,
  directory, tool names, and board state belong to Neutron Core MCP (`whoami`,
  `catalog`, `peg`, `inbox`) queried at runtime. Rules files carry only the bootstrap
  pointer (how to load those tools). Hardcoding directory text in instructions drifts
  and forks the truth — if a name or board looks wrong, re-query, don't patch prose.

## Symptoms you are over budget

Typing echo lags, multi-second waits before the first token while providers are
healthy, per-call input climbing step after step, or quota draining far faster than
visible output. When you see them: stop adding to the pile, write the handover, and
start fresh — don't push through.
