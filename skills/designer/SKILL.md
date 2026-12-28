---
name: designer
description: Design and build bespoke, self-contained HTML pages at artifact grade — design docs, product design briefs (PDs), proposals, reports with UI mockups. Use AUTOMATICALLY whenever a page's visual quality is part of the deliverable ("make it polished", "design doc as a page", "like a Claude artifact"), whenever authoring a design/proposal page in a product repo, and whenever a document needs a product-surface mockup, flow strip, or phase cards. Produces the HTML; publish-page or a product repo hosts it.
---

# designer

## Choose the reading experience

For reports, explainers and decision briefs use the **publish-page** skill's
default document theme. Write Markdown or an HTML fragment. Start with the
answer, illustrate the relationship, and let the reader check the evidence in
a table or follow a labelled link. Use its section navigation, DM Sans, semantic
icons, chips and selectable branches. Omit controls when there is no real choice.
Keep the document independent of any particular organisation or assistant.

For a custom product surface or a standalone interactive prototype, use the
product's own components or the self-contained HTML workflow below. Keep the
same reading order and accessible interaction. Test at desktop and phone widths
in both themes, including touch, focus, long labels and recovery from errors.

## Workflow for custom surfaces

1. **Read the request.** A design doc, plan, or brief gets the polished
   utilitarian treatment this skill encodes: real hierarchy, considered
   spacing, a proper palette, no gigantic hero. Only a landing page or
   keep-and-share app earns editorial flourish. When unsure, well-composed
   beats over-designed.
2. **Write the design plan before any code** — three lines, kept with the work:
   - **Color**: 4–6 named hex values — neutrals with a slight hue bias toward
     the accent, plus 2–4 **semantic families taken from the subject's own
     distinctions** (exists/build/gated/ok, pass/warn/fail, now/next/later…),
     each with a `-soft` background variant. Semantic color answers "what does
     the reader need to tell apart", never decoration.
   - **Type**: a sans for body, mono for labels/data only. Name the stacks.
   - **Layout**: one sentence, e.g. "wide canvas for figures, narrow measure
     for prose, sections separated by air not rules".
3. **Start from `references/scaffold.html`.** Copy it, rename the semantic
   token families to the plan's, re-derive every value, and delete every
   component the page does not use. The scaffold is a floor for quality, not a
   ceiling for invention — but its token structure (3-level surface stack,
   `-soft` variants, three theme blocks) is the contract. Never reuse a
   component class name as a family modifier (`.step` the card vs `.step` the
   family) — the collision leaks counters and padding into unrelated
   components; prefix modifiers (`.f-step`) when a family shares a component's
   name.
4. **Compose sections** by routing each concept through the component grammar
   below, overview before zoom (the altitude rule after the grammar). Real
   content everywhere: real paths, real payloads, real numbers — a mockup with
   placeholder labels is a failure exactly like a diagram with "API" boxes.
5. **Verify by looking** (mandatory): open the file in a browser session at
   ~1280 px, screenshot **both themes** (stamp `data-theme` on `<html>` to
   flip), Read the screenshots, fix, repeat until nothing clips, contrast
   holds, and both themes look designed rather than inverted. Never deliver an
   unviewed page. Two rules that make the look honest:
   - **Screenshot the full height.** Read `documentElement.scrollHeight` from
     the rendered page first and size the capture window to it — a fixed-height
     window verifies the top of the page and silently calls the rest clean.
     `--window-size` height is the WINDOW, not the viewport: measure the
     chrome (`windowSize − innerHeight`; it varies with launch flags, so
     measure it in the same command you capture with) and add it, or the
     by-the-book capture still clips the last lines.
   - **Measure, don't estimate.** Absolute-positioned figures (mockup edges,
     sequence messages) depend on how text wraps in the font that actually
     resolves. Dump the rendered nodes' `offsetLeft/Top/Width/Height` with a
     DOM probe and derive SVG endpoints from the measured borders; in the same
     probe assert `scrollWidth === clientWidth` on every `overflow-x` wrapper —
     a horizontally clipped figure is invisible under `--hide-scrollbars`.
     A centerpiece laid out in CSS grid or normal flow satisfies this
     structurally — the layout owns the alignment, so the probe verifies the
     measurements rather than deriving coordinates from them; the rule binds
     wherever a coordinate is authored by hand.
   - **Compute contrast, don't eyeball it.** In the same probe, walk the
     rendered elements in each theme and compute the WCAG ratio of every
     text/ground pair the page actually paints; each must clear 4.5:1. Element-level beats
     enumerating token pairs — it catches combinations no token list names.
     The eye happily passes a 3.2:1 mono pill that the contract fails.
   - **A self-measuring page converges last.** If the page states its own
     probe numbers, land the layout first and write the numbers in the final
     pass — every fix moves the measurements it reports. Numbers quoted in
     prose rot the same way and no geometry probe catches them — re-read the
     rendered text wherever the page talks about itself.

## The token contract

- Neutrals: `--bg`, `--surface`, `--surface-2`, `--ink`, `--muted`, `--line`,
  `--line-soft`. Three surface levels minimum — depth comes from surface
  layering, not shadows.
- Every semantic family is a pair: `--x` (border/text, ≥4.5:1 on `--surface`
  AND on its own `--x-soft`) and `--x-soft` (its background ground). The
  soft-ground requirement is the binding one — light-theme accents that look
  right usually land near 3:1 there and must be darkened.
- A family painted as a **large-area fill** (a band, a zone, a canvas region)
  gets a third, calmer value (`--x-band`): soft grounds are badge-scale, and
  at hundreds of pixels wide they shout, especially in dark. Calmer is about
  saturation, not about the contrast floor — text painted on a band ground
  clears the same 4.5:1 as every other pair, and a band is a reading surface
  precisely because it is large.
- Three theme blocks, token-level only: base `:root`, then
  `@media (prefers-color-scheme: dark)`, then BOTH `:root[data-theme="dark"]`
  and `:root[data-theme="light"]` so a host's toggle overrides the OS in both
  directions. Components never restyle inside the color-scheme media query —
  theme changes travel through tokens only; layout media queries (responsive
  collapse, `prefers-reduced-motion`) are a different matter and fine.
- **Standalone pages ship the scaffold's `.theme-toggle`** (persisted, stamps
  `data-theme`) — without host chrome a viewer can never flip themes, so the
  second theme goes unseen and unjudged. The button shows the ◐ glyph only;
  the words live in `aria-label`, not on the page. Keep it only when the host has no
  toggle of its own; a host that stamps `data-theme` composes with it anyway.
- Dark values are re-picked, not inverted: soft grounds go deep and desaturated,
  accents brighten to hold contrast.

## Type and layout non-negotiables

- Canvas ≤1080 px; running paragraphs measure ≤68 ch inside it (structured
  list rows — non-goals, acceptance — may run to ~82 ch). Wide figures scroll
  in their own `overflow-x: auto` wrapper; the body never scrolls sideways.
- Body: the sans stack, 15–16 px, line-height ~1.6. Mono is for eyebrows,
  labels, data, and code **only** — mono body text or mono headings read as a
  terminal dump, which is the look this skill exists to replace.
- h1 ~34 px weight 650 letter-spacing −0.015em; h2 ~21 px; both
  `text-wrap: balance`. Uppercase mono eyebrows at 10.5–11 px with 0.1–0.14em
  tracking.
- Section headers are `sec-head` rows: eyebrow + h2 on one baseline. Number
  eyebrows (`01 · topic`) only when the reading order carries information.
- Space with flex/grid `gap`; `tabular-nums` wherever digits align; radii on
  one scale (4/6/8/10 px, 99px pills); real links and controls get hover
  states — mockup chrome is a picture, hover there is an optional hint; any
  animation sits behind `prefers-reduced-motion: no-preference`.

## Mockups of an existing product live in its shell

A surface mockup for a product that already exists renders **inside that product's real
chrome** — primary nav, zone layout, contextual panels — verified against the live nav
source (read the nav model in the repo; never draw it from memory), with the proposed
surface as the only highlighted addition (new rows dashed or marked). A mockup that drops
the host shell reads as a different app and earns a redesign round; cropping the shell for
width is never the fix — shrink the columns instead. Standalone canvases are for products
that do not exist yet.

## Component grammar — route by what the concept is

| The concept is                                      | Component (all in scaffold)                                                                                     |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Page identity + load-bearing decisions              | `header.page`: eyebrow · h1 · `.lede` · `.chip` meta-row                                                        |
| A UI or product surface the page proposes/describes | `.mock` surface mockup — toolbar, optional rails, dotted canvas, positioned `.node`s, SVG edge layer, inspector |
| Linear pipeline whose stages carry build/gate state | `.strip` flow strip: `.fbox` variants + labelled `.arrow`s                                                      |
| Ordered passes through a system                     | `.steps` counter cards, top border encoding state                                                               |
| Enumerable facts, N items × M properties            | table with mono uppercase `th`, `.tag` state pills                                                              |
| A file or config the page is about                  | `.filecard` — path header, optional badges, the file's own text                                                 |
| Delivery slices with estimates                      | `.phases` cards with `.est` pill and a `ship:` line                                                             |
| Ordered messages between ≤6 participants            | `.seq` lane figure — CSS lifelines + offset messages, no runtime                                                |
| Verifiable done-criteria                            | `.accept` checklist rows — these become the implementation's test targets                                       |
| Refused scope                                       | `.nongoals` ✕ rows: bold claim + muted why                                                                      |
| A state code the figures share                      | `.legend` key swatches, once, above the first figure using it                                                   |
| Evidence the page rests on                          | `footer` grounding block                                                                                        |

The **surface mockup** is the flagship and the reason a designed page beats a
themed one: when the page is about a UI, draw that UI — frame, toolbar with a
live `status-pill`, rail listing real items, dotted-grid canvas with
`position:absolute` nodes, and an `.edges` SVG layer (cubic béziers, marker
arrowheads, edge labels) sized to the canvas `viewBox`. State lives in dots,
badges, border variants; the selected node's detail appears in the inspector.
Keep side rails ≤430 px combined at a 1080 canvas so the canvas keeps ~640 px.
Keep edge endpoints on node borders — measured from the rendered DOM (workflow
step 5), recomputed whenever a node moves or its text rewraps.

## Altitude — the whole story before any zoom

Measured polish is necessary and not sufficient: a page can pass every probe
and still lose to a plainer one that reads faster. Clarity outranks detail.

- **The centerpiece carries the story whole.** The first figure answers the
  page title's question with every stage of the story it depicts visible at a
  glance. A figure that opens at stage 4 of a 5-stage method is a zoom
  mislabeled as a centerpiece — a first-time reader cannot follow it.
- **The 10-second test**: headline + centerpiece alone must hand a newcomer
  the complete story. If any stage exists only in a side rail, a caption, or
  a later section, the centerpiece fails the test regardless of its craft.
- **Zooms come after, labeled as zooms** ("inside pass 5"), once the overview
  has established the frame they zoom into.
- **Evidence supports, never leads.** Probe readouts, measured numbers, and
  dense inspectors enrich a figure the reader already understands. When
  richness competes with readability, readability wins — a simpler figure the
  reader can follow beats a denser one they must decode.

Escalate beyond the grammar when the concept outgrows it: hand-drawn
architecture → the `diagram` skill (inline its SVG in a figure block); message
exchanges of >6 participants, alt/loop fragments, or state machines → mermaid
where the host renders it, else the `diagram` skill. A trust/boundary figure
stays **in-grammar** when it must share the page's measured type and node
geometry: build it bespoke on the page's tokens — banded zones (`--x-band`
grounds), dashed boundary rules, numbered crossings, refused crossings in the
failure family — and escalate to the `diagram` skill only when it needs
hand-drawn semantics no page CSS carries. Inventing a component above the
grammar's floor is encouraged when the subject demands one — keep it on the
page's tokens. Never ASCII art.

## UI baseline — any app UI, not static doc pages

Real app surfaces (and mockups of them) carry this baseline; the owner's `ui-baseline`
taste is the canonical copy — re-read it before starting and before calling the work done.

- **Inline edit**: every field the user may change is click-to-edit — Enter saves, Esc
  cancels, optimistic with rollback, plain text when not permitted, recorded in history.
- **Whole rows and cards link**: inner buttons keep their own action; real hrefs
  (ctrl-click opens a new tab); hover and focus states.
- **Breadcrumbs**: one component; every crumb but the last is a link; `aria-current` on the last.
- **Account menu with Sign out**, visible when the sidebar is folded and on mobile.
- **Avatars** for every person and agent, from the upstream source of truth with an
  initials or identicon fallback, and a way to update them.
- **Delete/remove** for every object the user can create: confirm destructive actions,
  a restore window for big ones, audited.
- **States and access**: empty, loading, error; keyboard navigation; light/dark; 390px mobile.

How the UI is built follows the `ui-foundation` taste; re-read it alongside `ui-baseline`.

**Verification — browser click-through (required).** Before reporting app UI done, drive
it in a real browser: exercise each item above, at 390px and in both themes, and report
what was clicked. Unit tests alone never satisfy this. Static doc pages are exempt.

## Do not ship the templated look

Where the user pins a direction, follow it exactly. Otherwise never spend the
freedom on: warm-cream + serif + terracotta; near-black + lone acid accent;
purple-to-blue gradient hero; Inter/Space Grotesk as the reflex face; emoji
section markers; everything centered; `rounded-lg` everywhere; a fixed house
theme reused for a page that deserved its own palette. A pure mid-grey neutral
reads as unconsidered — bias it toward the accent.

## Precedence

User's words > the project's design system > this skill. But scale honors what
exists: a **complete** design system (component library, brand tokens) is
applied, not overridden; a **base stylesheet** (a shared `design.css` with a
handful of tokens) is a floor — keep its variable names where they exist,
match its neutrals, and build this skill's token layer and components on top,
page-scoped. A thin shared stylesheet is never a reason to ship a flat page.
