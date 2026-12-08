---
name: neutron-work-lifecycle
description: >-
  Work-item-first workflow for teams tracking work and agent cost in Neutron: every
  piece of work runs against a Neutron item through the work_* MCP tools, an estimate
  is written on the item before an agent is dispatched, statuses stay current, runs are
  logged, and items close with a verification note. Applies only when the repository
  (agentkit.neutron.project git config) or the global agentkit config names a Neutron
  project, so it stays inert everywhere else.
  Triggers: starting tracked work in a Neutron-backed repo, dispatching a subagent,
  estimating or logging agent cost, updating item status, closing an item.
---

# Neutron Work Lifecycle

This skill encodes generic practice only. The project key, assignee and status names come
from config and from the Neutron instance, never from this file. It replaces
`clickup-task-lifecycle`.

## Scope gate (check this first, before anything else)

```bash
git config --get agentkit.neutron.project
```

If unset, read `neutron-work: project:` in `~/.config/agentkit/config.yaml`.

**Both unset means no Neutron project is named. Stop: this skill does not apply.** Say
nothing about Neutron and fall through to whatever tracker the repo uses.

The value is the project key (for example `NC`). Item keys look like `NC-135`. If the
`work_*` MCP tools are not connected, say so once and stop; do not fall back to raw HTTP
without the operator's say-so.

## The rules

1. **No work item, no dispatch.** Every piece of work runs against a Neutron item. Find
   one with `work_search` or create it with `work_create` before you branch, edit, or spawn
   an agent. Trivial fixes inside an existing item's scope ride that item.
2. **Estimate before dispatch.** Before an agent starts, write the estimate on the item
   with `work_estimate`: tier (model class), dollars, minutes. Then put the item key and an
   `Estimate: $X` line in the agent's prompt. The `dispatch-police` hook looks for exactly
   those two things in the spawn, and warns when either is missing (it refuses once its
   `refuse_after` date passes, or when `mode: refuse`).
3. **Keep status current.** Whenever you act on an item (start, open a PR, merge, park)
   move it in the same breath with `work_move`. A board that lies is worse than no board.
4. **Runs are logged.** On the eda host the collector (`agent-ledger-collect`) logs agent
   runs against the item automatically. Where it does not run, record the run yourself with
   `work_run_log` (item, model, tokens or dollars, minutes, outcome). Do not log the same
   run both ways.
5. **Reference the item from the branch and the PR.** Put the key in the branch name and
   the PR description. Do not rely on auto-close: the item stays open through merge and
   deployment, and whoever verifies in the target environment closes it.
6. **Close with a verification note.** Post what was verified, where, and the PR reference
   with `work_comment`, then `work_move` to the done status. A close with no note loses the
   trail.
7. **Filing has three cases; name which one.** New unrelated work: file it. Scope carved out
   of the item you are on: a deferral, which needs the operator's sign-off. A review finding:
   fix it in the PR that caused it.
8. **Cost belongs to the project that owns the work.** Agentkit work is logged in the private
   `AK` project, not in the product that happened to prompt it. Estimate and run records go on
   the item in the owning project.

## Dispatch checklist

```text
work_search / work_create  ->  work_estimate (tier, $, minutes)  ->  work_move in-progress
        ->  spawn agent, prompt carries "NC-135" and "Estimate: $3"
        ->  run logged (collector or work_run_log)  ->  work_comment (verification)  ->  work_move done
```

Over-run: if a run is heading well past its estimate, update the estimate on the item and
say why in a comment before continuing. Do not let actuals silently diverge from it.

## Status map

Status names are per-project. Read them from the item (`work_get`) or the project
(`work_projects`) rather than assuming.

| When                                     | Typical status |
| ---------------------------------------- | -------------- |
| Filed, awaiting triage                   | `todo`         |
| Actively being worked (human or agent)   | `in-progress`  |
| PR open or merged, awaiting verification | `in-review`    |
| Verified in the target environment       | `done`         |
| Rejected or superseded                   | `cancelled`    |
