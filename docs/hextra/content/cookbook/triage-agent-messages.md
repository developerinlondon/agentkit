---
title: Triage agent messages with Jev
weight: 9
---

A lead session that coordinates teammates spends turns on messages that need nothing from it:
"still working", "3 of 5 files done", an idle notice. `jev-triage` holds those in a digest, so the
turn goes to messages that need a decision. It is **off by default**.

Jev, the TypeSafe System One model, supplies one judgment: the probability that a message contains
an unresolved failure or blocker, a decision or approval request, or a question that requires the
lead to act now. Reports of completed work, passing tests, status repeats and acknowledgements do not. Code makes every decision from it, in
`tools/agentkit`.

```text
UserPromptSubmit
  a human prompt, or anything not purely teammate-message wrappers ----> pass
  wrapper carrying an exact marker: "ready !<digits>", "slot free", "GO",
    a line ending in "?" that addresses you or the lead, "need your decision",
    "approve", "permission" -------------------------------------------> pass
  otherwise ask Jev: p = unresolved failure or blocker, decision or approval
    request, or a question the lead must act on now
      p >= threshold (default 0.15) ----> pass
      p <  threshold ----> {"decision":"block"} and append to the digest
  no key, a failed call, an unusable answer ----> pass, log UNCHECKED
next prompt that is not held ----> additionalContext: "N agent messages held in digest: ..."
```

## Turn it on

```yaml
# ~/.config/agentkit/config.yaml
jev-triage:
  enabled: true
  threshold: 0.15
```

`AGENTKIT_JEV_TRIAGE=1` and `AGENTKIT_JEV_TRIAGE_THRESHOLD` do the same for one run, and
`AGENTKIT_SKIP_HOOKS=jev-triage` switches it off. The key resolves as everywhere else in agentkit:
`TYPESAFE_API_KEY`, or the file `~/.config/agentkit/typesafe-token`. A held message's text goes to
`~/.agentkit/state/jev-triage/<session>.digest.jsonl`; failures are in `audit.log` beside it.

What leaves the machine: the text of an agent message that carried no exact marker, up to 4000
characters, and nothing from a human prompt. The markers are narrow on purpose: a wide word list
(fail, ready, question) passed 51 of 53 real messages and left nothing for Jev to judge.

## Audit a worker's report

```sh
agentkit audit --task "fix the typo in README" < report.txt
# audit: workaround ok (0.05), out-of-scope FLAG (0.88)
```

Two questions, each flagged at 0.5: did the report say the worker got around a blocked or denied
action, and did it change anything the task did not ask for. With no key or on failure it prints
`audit: UNCHECKED (reason)` and exits 0, so a ledger line is never lost.

## Route a brief

```sh
agentkit route "rename the config key in three files"
# mechanical (confidence 0.81) -> deepseek
#   mechanical 0.81  standard 0.15  hard 0.04
```

A Jev Choice among mechanical, standard and hard, mapped in code to `deepseek`, `sonnet` and
`opus`. It prints and decides nothing. `--json` gives the same for a script. With no key or on a
failure it prints `UNCHECKED` to stderr and exits 3.
