---
globs: "**/*.{md,mdx,markdown,txt}"
---

# Writing Discipline (Prose Police)

Applies to every piece of prose an agent writes: docs, READMEs, issue and MR bodies, commit
messages, chat replies. The `prose-police` hook enforces the mechanically detectable slice on
markdown/text writes; the rest is on the agent. Pattern content adapted from Wikipedia's
"Signs of AI writing" via blader/humanizer and conorbronsdon/avoid-ai-writing (MIT).

State the specific fact plainly, with numbers and names, in active voice. Cut any sentence the
text survives losing. No stock AI vocabulary, significance inflation, "not just X, but Y", chatbot
filler, em-dash pile-ups or triplets added for rhythm; the hook lists the phrases it finds.

## Time-zone-neutral vocabulary

The clock the writer is on is not the clock the reader is on. A routine named for the
author's time of day is wrong for most of the people it serves, and the wrong name
outlives the session that coined it. Name things by what they do, not by when they
happened to be written.

- **Name routines, features, schedules and reports by function**: "the daily pass",
  "the reply round", "since the last pass", "in the last 24 hours".
- **No time-of-day words** in product copy, tool descriptions, seat or agent
  instructions, guide text, issue and MR titles, commit subjects, or status reports:
  "this morning", "tonight", "this evening", "this afternoon", "overnight", "later
  today", "first thing in the morning", "first thing tomorrow", "the morning pass",
  "the morning briefing".
- **Absolute times carry a zone**: 09:00 UTC, unless the reader's zone is known.
- **Clock-time examples are fine.** "A reply at two in the morning must not get a
  letter at nine" describes the reader's clock, not the writer's.

For a wholesale rewrite of existing text, invoke the `humanize` skill.

Off switches: `AGENTKIT_SKIP_HOOKS=prose-police` (session), `git config
agentkit.prosepolice.enabled false` (repo), `enabled: false` under `prose-police:` in the
agentkit `config.yaml` (global).
