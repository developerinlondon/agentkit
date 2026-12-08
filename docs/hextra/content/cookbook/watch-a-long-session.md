---
title: Watch a long session
weight: 8
---

Every turn of a Claude Code session re-reads the whole context. A session that runs for days at
several hundred thousand tokens costs most of its money on that re-reading, and answers slow down
well before the window is full. Neither a hook nor the model can compact a session or start a new
one, so `session-watch` does the part a hook can: it measures the session, reminds the model to
keep a written handoff current, and puts that handoff back in front of the next session.

```text
UserPromptSubmit / PostToolUse     reads the transcript tail, tracks context and cost
        |  soft band: "refresh the handoff, keep replies short"
        |  hard band: "write the handoff, tell the user to start fresh or /compact"
PreCompact                         keeps the handoff path and open decisions in the summary
SessionStart (startup|resume|compact)   injects .agentkit/handoff.md if it is recent
```

## What it measures

- **Context** is the last assistant message's `input + cache_read + cache_creation` tokens, read
  from the transcript. Subagent (sidechain) and synthetic messages are skipped.
- **Cost** is the session's API-equivalent spend: each assistant message's usage times a per-model
  list price from `hooks/claude/lib/session-watch-prices.json`, counting a streamed message once.
  It is the main session only; subagents write their own transcripts. On a subscription it is a
  size signal, not a bill.

The hook reads only the bytes appended since its last pass and does real work once per
`check-every-calls` calls or `check-every-seconds` seconds. Calls in between only bump a counter.

## Default thresholds

| Band | Context | or Cost | Message |
| ---- | ------- | ------- | ------- |
| soft | 250k tokens | $300 | refresh the handoff, keep replies short, delegate mechanical work |
| hard | 450k tokens | $1000 | write the handoff now and tell the user, in one line, to start a fresh session or run `/compact` |

The soft band sits below the 300k auto-compaction window the installer sets, so the reminder lands
while there is still room to write a good handoff. The hard band sits above it: reaching it means
auto-compaction did not fire or the window was raised. A reminder is injected when the band rises,
and inside the hard band again every `renag-prompts` user prompts (default 5), never on every
turn. Falling back to a lower band is silent.

## The handoff file

One path per project: `<repo root or cwd>/.agentkit/handoff.md`. A good one holds:

1. **Live state** — what is deployed, running or broken right now, with the commands that show it.
2. **Work in flight** — each item with its owner and the next step.
3. **Decisions not to re-ask** — what the user already decided, in their words.
4. **Cost rules and tools** — what to delegate, which model for what, which commands to prefer.
5. **Start-of-session checklist** — what to verify before acting, since the file ages.

Keep it under about 6000 characters; that is what `SessionStart` injects. Link to longer notes
rather than pasting them.

## Configuration

```yaml
# ~/.config/agentkit/config.yaml, or <repo>/.agentkit/config.yaml (repo wins)
session-watch:
  enabled: true
  soft-context-tokens: 250k
  hard-context-tokens: 450k
  soft-cost-usd: 300
  hard-cost-usd: 1000
  check-every-calls: 15
  check-every-seconds: 90
  renag-prompts: 5
  handoff-path: .agentkit/handoff.md
  handoff-max-age-days: 7
  handoff-inject-chars: 6000
  auto-compact-window: 300000
```

Each key has an env override, `AGENTKIT_SESSION_WATCH_` plus `SOFT_TOKENS`, `HARD_TOKENS`,
`SOFT_USD`, `HARD_USD`, `EVERY_CALLS`, `EVERY_SECONDS`, `RENAG_PROMPTS`, `HANDOFF`,
`HANDOFF_DAYS`, `HANDOFF_CHARS` or `ENABLED`. Turn it off for a session with
`AGENTKIT_SKIP_HOOKS=session-watch`, for a repo with `git config agentkit.sessionwatch.enabled
false`, or globally with `enabled: false`. Prices: copy the shipped table to
`~/.config/agentkit/session-watch-prices.json` (or point `AGENTKIT_SESSION_WATCH_PRICES` at a
file) and edit; a model matches by longest id prefix, falling back to the `default` row.

## Auto-compaction window

A manual install (`./install.sh --global`) sets `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` to `300000`
in `~/.claude/settings.json` when the key is absent. An existing value, including one saved by
`/autocompact`, is never replaced. Choose another default with `AGENTKIT_AUTO_COMPACT_WINDOW` or
`auto-compact-window` above, or `off` to skip it. A plugin install cannot write settings: run
`/autocompact 300000` once.

## A statusline segment

agentkit does not manage a statusline, so nothing is overwritten. `session-watch-statusline` reads
the statusline JSON and prints `ctx 61% · $12.35 · 5h 8%` (the 5h part only for subscribers).

```json
{ "statusLine": { "type": "command", "command": "session-watch-statusline" } }
```

Inside your own statusline script, call `seg=$(printf '%s' "$input" | session-watch-statusline)`.

## Other harnesses

| Harness | What carries over |
| ------- | ----------------- |
| Grok CLI | Reads the Claude hook wiring; the same payload fields are used, but this unit is untested there. |
| Codex CLI | The handoff convention and the idea carry over. Codex has `UserPromptSubmit`, `PostToolUse`, `PreCompact` and `SessionStart` (source `compact`) hooks with `session_id`, `transcript_path`, `cwd` and `additionalContext` output, so these scripts are candidates for a `hooks.json` wiring, but the transcript format differs and the usage parser is Claude-specific. Codex also has its own `model_auto_compact_token_limit` in `config.toml`. agentkit ships none of this for Codex. |
| OpenCode | Not ported. Its TypeScript plugin API has prompt, tool and compaction hooks and a `compaction` config block, but it exposes session data through its API rather than a JSONL transcript, so it needs a separate plugin. |
