---
title: Rule catalogue
weight: 6
---

{{< count rules >}} rules ship in `rules/`. This table is generated from the files themselves: the
`globs` key in each rule's frontmatter decides when OpenCode loads it. Claude Code reads `paths`
instead, and a rule without that key is always-on there. See [what lands where](/guide/start/what-lands-where/) for how rules reach each client.

{{< context-table kind="rules" >}}
