# EconWIP — Design System

The site's visual identity is a **modern academic broadsheet / research index**: the feel of an
FT weekend edition, an NBER working-paper front matter, or printed conference proceedings. It is
deliberately *not* a SaaS dashboard. This document is the single source of truth for that look;
every page must compose from the primitives in `web/components/ui.tsx` so the treatment stays
uniform. New pages that hand-roll their own headers, cards or tables should be treated as bugs.

---

## 1. Principles

1. **Paper over plastic.** The canvas is warm paper. Content sits directly on it, separated by
   hairlines — not by floating rounded white cards with shadows.
2. **Type carries hierarchy.** Serif titles, tabular figures, mono metadata. We almost never need
   a coloured box to say "this is important".
3. **One accent does the work.** Deep navy for structure and interaction. Amber and emerald are
   *signals*, reserved for `Estimated/Upcoming` and `Open/High-openness` respectively.
4. **Empty is quiet.** Never render an empty chart, a `0` KPI, or a "Sessions (0)" box. Replace the
   whole block with a single informative sentence.
5. **The ledger, not the card grid.** Repeated entities (papers, institutions, fields) belong in a
   single divided sheet, not a stack of independent padded cards.

---

## 2. Colour

All tokens live in `web/app/globals.css` under `@theme`. Use the token names, never raw hexes.

| Token | Value | Role |
| --- | --- | --- |
| `canvas` | `#faf9f6` | Page background (warm paper). |
| `paper` | `#ffffff` | The **only** raised surface: programme sheets, primary notices. |
| `shelf` | `#f5f3ee` | Table header bands, quiet inline tags. |
| `row-hover` | `#fbfaf7` | Row hover wash. |
| `ink` | `#16233a` | Primary text, serif headings. |
| `muted` | `#565f6e` | Body secondary text, metadata. |
| `stone-line` | `#e7e5e4` | **Every** border and divider (warm neutral, 1px). |
| `navy` | `#13294b` | Primary accent: links, active controls, bars, CTA. Deep academic navy. |
| `accent-strong` | `#162c49` | Navy hover/pressed. |
| `accent-soft` | `#e7ebf1` | Tinted navy background (active suggestion rows). |
| `terracotta` | `#b45309` | **Signal only:** Estimated, Upcoming CFP, similarity scores, kickers. |
| `terracotta-soft` | `#fdf1e3` | Tinted amber background for those signals. |
| `emerald-flag` | `#047857` | **Signal only:** CFP open now, high-openness. |
| `emerald-flag-soft` | `#ecfdf5` | Tinted emerald background (CFP notice). |
| `muted` (bar) | `#565f6e` at 100% | Secondary series bar (muted tone). |

**Hard rules**

- Borders are always `stone-line`. `border-line` / `bg-panel` are retired aliases — do not use them.
- No `shadow-*` except transient popovers/tooltips.
- No decorative pills. Chips (`Chip`) are for interactive drill-down and examples only.
- Amber and emerald never appear as decoration; they are status colours.

---

## 3. Typography

| Font | Token | Use |
| --- | --- | --- |
| Source Serif 4 | `--font-source-serif` (`font-serif`) | Page `<h1>`, section `<h2>`, entity names in ledgers. |
| Inter | `--font-inter` (body) | Body copy, tables, controls. |
| IBM Plex Mono | `--font-plex-mono` (`font-mono`) | Kickers, dates, counts, JEL codes, scores, breadcrumbs. |

- **Page title:** `PageHeader` — `font-serif text-4xl sm:text-5xl leading-tight`.
- **Section title:** `SectionHead` — `font-serif text-xl`.
- **Kicker:** `Kicker` — `font-mono text-[11px] uppercase tracking-[0.18em]`, terracotta for the
  page-level kicker, muted for section-level.
- **Meta / right-hand caption:** `font-mono text-[10px] uppercase tracking-[0.14em] text-muted`.
- **Big numerals:** `metric … tabular-nums` (the `.metric` helper sets tabular figures; always pair
  with `tabular-nums` for columns so digits align).
- Long institution names and JEL descriptions: `truncate` with a `title` attribute carrying the
  full text. Never clip implicitly or wrap into the value column.

---

## 4. Layout & spacing

- Content column: `max-w-6xl` with `px-5`, provided by the root layout.
- Page sections stack with `space-y-8`.
- Section separation: a `border-t border-stone-line` + `pt-8` on the following section, **or** a
  `SectionHead` with its own margin. Never wrap a section in a card just to separate it.
- Two-column analytical splits: `grid lg:grid-cols-2 lg:divide-x lg:divide-stone-line`, with
  `lg:pr-8` / `lg:pl-8` so content never touches the divider. Collapse to one column below `lg`.
- Hairline metric strips: `border-y border-stone-line`, `grid-cols-2 sm:grid-cols-4
  sm:divide-x sm:divide-stone-line` — collapses to 2×2 on mobile.
- Tick lists / ledgers: `<ol className="divide-y divide-stone-line">` or `divide-stone-100` inside a
  `Sheet`.

---

## 5. Components (`web/components/ui.tsx`)

| Primitive | What it is |
| --- | --- |
| `PageHeader` | Kicker + serif title + optional description + `aside` + children (search forms). |
| `SectionHead` | Serif section title, mono right-hand meta, optional description. |
| `Kicker` | Small uppercase tracked label. |
| `Meta` | Mono tabular metadata span. |
| `Breadcrumb` | `Home / Section / Current` in mono uppercase with slate slashes. |
| `Sheet` | White, `rounded-lg border border-stone-line` wrapper for tables/ledgers. |
| `Card` | Restrained card on paper with hairline border (use sparingly — most content needs no card). |
| `Notice` | High-priority strip: `3px` emerald or amber left rule + soft tint. CFP open, alerts. |
| `Button` | `primary` (navy fill), `ghost` (hairline outline), `quiet` (navy link). |
| `inputClass` / `selectClass` | Canonical form control styles. |
| `Segmented` | Framed mono tab group; active tab is navy fill. |
| `Chip` | Interactive drill-down / example tag; active = navy fill. |
| `HairlineBar` | 3px unrounded track + navy/terracotta/emerald/muted fill; calibrated 0→max. |
| `StatRibbon` | Compact inline stat cells separated by vertical hairlines. |
| `PageFooter` | Bottom hairline with a back link and optional trailing link. |

Score explanations use `ScoreInfo` (`web/components/ScoreInfo.tsx`): a dotted-underline trigger that
opens a popover on hover **and** keyboard focus, describing method, scale, context and caveat.

---

## 6. Page archetypes

### 6.1 Entity detail (conference, institution, author, JEL)

```
Breadcrumb
Kicker · Serif H1 · metadata line (mono)
[priority Notice — only if a status applies]
[Hairline stat strip: StatRibbon or MetricStrip]
Hairline
Two-column analysis (top entities left, topics/related right), divide-x
Ledger / programme sheet
CfpTimeline + Similar (conference only)
PageFooter
```

- The conference page additionally has `EditionSwitcher` inline with the title, `CfpNotice`
  (always shown across editions), `MetricStrip` (4 metrics with `ScoreInfo` tooltips), the
  `AnalyticalBreakdown`, and the `ProgrammeExplorer` (tabbed, filterable `ProgrammeSheet`).
- Unpopulated editions show **one** `EditionStatus` block, then a `ReferenceProfile` (previous
  cycle) labelled with a mono pill `Reference from previous cycle` and a link to the full edition.

### 6.2 Index / list (institutions, conferences, JEL fields)

```
PageHeader (kicker, serif title, count, search/filter form)
Sheet > table   OR   divide-y ledger of rows
footer note (mono, muted)
```

- Tables: mono uppercase tracked header row on `shelf`; rows divided by `stone-line`; right-aligned
  metrics with a `HairlineBar` beneath; hover wash `row-hover`. Serif entity name linking to detail.

### 6.3 Search results

`PageHeader` with an inline filter form on a `border-y` band (not a card). Top entity matches as
outlined links; papers in the shared `PaperList` ledger; pager as quiet navy links.

---

## 7. Data display conventions

- **Bars:** always `HairlineBar` (3px, square ends, navy primary, muted or terracotta secondary).
  Bars are calibrated to the largest value in their own group, not to 100%.
- **Labels first, codes second:** topic rows read `Macroeconomics and Monetary Economics (E)`;
  the human name is the serif/ink label, the JEL code is the mono parenthetical.
- **Counts:** `1,234` with `.toLocaleString("en")` and `tabular-nums`.
- **Shares:** percentages via `pct()` from `lib/format.ts`, 0–1 decimals.
- **Scores** (openness, diversity, similarity): 0–1, two decimals, with a `ScoreInfo` tooltip.

### Openness indicator definitions

- **Institutional openness** = `1 − Σ shareᵢ²` over ROR-matched institutions.
- **Geographic openness** = `1 − Σ share_country²`.
- **Topic diversity** = `1 − Σ share_JEL₂²` over classified papers.
- `0` = perfectly concentrated, `1` = perfectly even. Computed in `mv_conference_openness`
  (migration `0027_edition_openness.sql`) and returned by `get_conference_page` as
  `institutional_openness`, `geographic_openness`, `jel_diversity`.

---

## 8. Content tone

- Plain, factual, specific: "Host share: 8% · Broadly open", "Top 3 countries: 42%".
- No exclamation marks, no marketing adjectives. Explain the *what*, let the reader judge.
- Relative time in prose ("3 months left"), absolute dates in mono (`23 Feb 2027`).

---

## 9. What to avoid (anti-patterns)

- Stacks of independent `rounded-xl bg-white shadow-sm` cards.
- SaaS quota/progress boxes ("78 / 100 used").
- Multiple empty placeholder boxes on upcoming editions ("No matched institutions yet" ×3).
- Decorative coloured pills and badges with no semantic meaning.
- Blue-grey `#e2e8f0` borders mixed with warm paper — borders are warm `stone-line`.
- Mixed accents (purple, teal) for primary interaction — interaction is navy.

---

## 10. Checklist for a new page

- [ ] Uses `PageHeader` (and `Breadcrumb` if nested) instead of a bespoke header.
- [ ] Sections separated by hairlines / `SectionHead`, not by cards.
- [ ] Repeated entities rendered in one `Sheet` or `divide-y` ledger.
- [ ] Every metric is mono/tabular; every entity name is serif.
- [ ] Scores carry a `ScoreInfo` tooltip; bars use `HairlineBar`.
- [ ] Amber/emerald only for Estimated/Open signals.
- [ ] No empty charts or zero-count blocks — collapse to one sentence.
- [ ] Long labels `truncate` with `title`; layout collapses cleanly to mobile.
