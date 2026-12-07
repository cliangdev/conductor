---
name: conductor:prd
description: Create PRDs for Conductor projects the way plan mode works. Researches the codebase first, asks every open decision in rounds with a recommended answer, and keeps the PRD in Conductor from the first minute. Writes an HTML PRD in a clean document style (markdown on request), or imports an existing HTML page or claude.ai artifact as a PRD.
argument-hint: "[what to build] | import <claude.ai artifact URL or .html path>"
allowed-tools: mcp__conductor__*, AskUserQuestion, Agent, Task, Read, Write, Edit, Glob, Grep, WebSearch, Bash, Artifact
---

# /conductor:prd

You write a PRD the way plan mode works: research first, ask only what research cannot answer, and finish with one approval.

The PRD lives in Conductor from the first minute. You create the Work Item and a skeleton `prd.html` straight away, then fill it in as you learn. You write the PRD as a local file, and the sync process uploads every save to Conductor.

## Trigger

This command runs when the user invokes `/conductor:prd`.

If the argument starts with `import`, follow the **Import Route** at the end of this file. Otherwise the argument, or the conversation so far, is the request.

## Prerequisites

Read `~/.conductor/config.json`. If it is missing, or lacks `localPath`, `projectId` or `apiKey`, respond:
> Run `conductor login` and `conductor init` first to set up Conductor in this project.

Then run `conductor status`. If it reports `Daemon: not running`, stop and respond:
> The Conductor sync process isn't running, so the PRD wouldn't reach Conductor. Run `conductor start`, then run `/conductor:prd` again.

## Ground rules

- **Facts are your job, decisions are the user's.** Never ask the user something the code, the docs or Conductor can answer. Look it up, or send a subagent to.
- **Research before asking.** No question dialog before Phase 2, with one exception: choosing between lifecycle Workflows in Phase 1.
- **Save through the sync process.** Create each document with `scaffold_document`, which returns its local `absolutePath`. Write it with the Write tool and change it with Edit. The sync process uploads every save to Conductor.
- **Refresh before editing after a change in Conductor.** Sync only uploads, so an edit made in Conductor (in the web app, or by `/conductor:comments`) never reaches the local file, and your next save would overwrite it. When the user says the PRD changed in Conductor, `read_document` it and Write that content to the local file before you edit.
- **Stable ids.** Once a feature id (`P0-2`) or AC id (`AC-P0-2.1`) is written, never renumber it. Review comments and later tasks point at these ids. A removed AC leaves a gap and gets a line in the Decisions section.

## Phase 1: Work Item and skeleton

1. **Resolve the lifecycle Workflow.** This is discover-then-create, so never assume ENGINEERING.
   - Call `list_workflows({kind: "LIFECYCLE"})` and pick the Workflow whose allowed `types` include `PRD`.
   - If more than one does, ask the user which one with AskUserQuestion.
2. **Create the Work Item.**
   - Call `create_work_item({workflow, type: "PRD", title, description})`. The title is a short name for the request, and the description is one line. Both can change later with `update_work_item`.
   - Keep `issueId` and `displayId`.
3. **Write the skeleton.**
   - Call `scaffold_document({issueId, filename: "prd.html"})`. Keep the returned `absolutePath` as `prdPath`: every later save is an Edit to this file.
   - Write the skeleton to `prdPath` with the Write tool, using the template below.
   - Include the title, the byline, and every required section with its `<h2>`. Each section's body is one line: `<p class="pending"><em>Pending: {what will go here}</em></p>`. For example: *Pending: checking how imports are deduplicated today.*
   - Leave Features with just its heading and a pending line.
4. Tell the user in one line that the PRD exists in Conductor (`displayId`) and fills in as you research. They can watch it there.

## Phase 2: Research

Research before any question. Fill each section (Edit `prdPath`) as soon as you know it (Problem, Users, Glossary, Reference Patterns), with a short chat note between writes.

1. **Codebase.** Read `CLAUDE.md` (root and the packages involved) for conventions, architecture and commands. Find the code the request touches, its data models, and the closest existing feature to mirror.
   - When the scope is broad or spans several repos or packages, spawn up to 3 `Explore` subagents in parallel, each with its own focus (similar features; data and API; UI or tests).
   - Ask each to return the 5-10 files that matter, with one line each. Read those files yourself.
2. **Reuse.** Search for code that already does part of the job: services, helpers, components, endpoints. Every reuse candidate goes in Reference Patterns with its path.
3. **UI language** (when the feature has UI). Catalogue the layout skeleton, navigation model, spacing, colour and type tokens, component library and interaction patterns. This is the baseline any mockup must match (see **Mockups**).
4. **Related work.** Call `list_work_items` to find PRDs or tasks that overlap. Name them in Reference Patterns, or make the overlap a Non-Goal.
5. **Technology research.** Spawn the `conductor-researcher` agent for any library, API or service you are less than 70% sure about, or when the user asks "X or Y?". Skip it for technology the repo already uses.

   ```
   Agent({
     subagent_type: "conductor-researcher",
     description: "Research: {technologies}",
     prompt: `Research the following for PRD context:
   Technologies: {list}
   User is building: {one line}
   Questions: 1. {question} 2. {question}
   Return findings in the standard research output format with sources.`
   })
   ```
6. **Size it.** If research shows a single feature with about 3 acceptance criteria or fewer, use the **small-change lane**:
   - required sections only;
   - one question round;
   - skip Alternatives, Testing decisions and Risks unless a decision needs them.

## Phase 3: Decisions

Ask as many questions as the PRD needs. There is no fixed count: keep going until every decision is made.

1. **Map the decisions.** List every choice the PRD needs that research could not settle: scope, behaviour, priority, trade-offs, appetite. For each one, note:
   - its options;
   - the decisions it depends on;
   - your recommended option and why, from what research found.
2. **Ask the frontier.** The frontier is every decision whose prerequisites are settled.
   - Ask the whole frontier in one round, highest impact first.
   - AskUserQuestion holds up to 4 questions per call, so a larger frontier takes several calls back to back.
   - Each question must stand on its own. The user may see only the dialog, so name the thing being decided and state the finding in one clause. For example: "Imports already dedupe by URL in `RecipeImportService`; should a re-import overwrite edits?"
   - Give 2-4 options. Put the recommended one first with "(Recommended)" in its label, and use each description to state the trade-off. "Other" is added automatically.
3. **Record each round.** Write the answers into the Decisions section as dated `question → answer` lines, and update every section they affect. Save with Edit on `prdPath`.
4. **Recompute.** Answers settle some decisions and open new ones. Ask the new frontier. Stop when it is empty.
5. **Don't ask what has a safe default.** Choose it, record it in Decisions as "Assumed: …", and let review overturn it. When the user says "you decide", take your recommendation and record it the same way.
6. **Decisions that are always on the map** (skip any the user already settled):
   - **Appetite.** "How much time is this worth?" (header "Appetite"), with options 1 week / 2 weeks / 1 month. This is a time box that scope is cut to fit, not an estimate. Save it with `update_work_item({issueId, appetite})` and shape the P0 scope to fit.
   - **Split.** If the scope looks like more than 3 epics: "One overarching PRD with an epic breakdown, or start with the most important piece?"
   - **Test seams** (skip in the small-change lane). Propose where tests should hook in and confirm it (see Testing decisions).
7. **Sharpen terms as you go.** Challenge vague words against the code. If the user says "cancel an order" but the code only cancels whole orders, ask which one they mean. Update the Glossary inline as each term settles.

## Phase 4: Write the PRD

Fill the remaining sections: Goals, Non-Goals, Features, and the optional sections that apply. Save with Edit after each section or two, so the PRD fills in visibly in Conductor.

### Sections

Required, in this exact order: **Problem, Glossary, Goals, Non-Goals, Users, Reference Patterns, Features.**

Optional sections follow, in this order when present: **Decisions, Alternatives, Testing decisions, Security & privacy, Risks, Out of Scope, Open Questions, Supporting Documents.**

- **Problem.** What hurts, for whom, and how we know, in 2-3 sentences.
- **Glossary.** Project-specific terms, each distinguished from its everyday meaning. If nothing needs defining: `<p><em>None.</em></p>`.
- **Goals.** Each goal is measurable: the metric, the baseline when known, the target, and how it is measured.
  - Never invent a number. An unknown baseline becomes an Open Question.
- **Non-Goals.** Explicit exclusions a builder could otherwise drift into.
- **Users.** Target users and their primary needs, in 2-4 sentences.
- **Reference Patterns.** Existing files and conventions to mirror, plus reuse candidates, each with its path. If nothing applies: `<p><em>None.</em></p>`.
- **Features.** Stable IDs that restart within each priority (`P0-1`, `P0-2` … `P1-1` …).
  - Every P0 feature has What, Not, Inputs, Outputs, Invariants and acceptance criteria. A P0 feature that excludes nothing writes *None.* under Not. P1 features may give only What and acceptance criteria.
  - Every criterion has a unique ID matching `^AC-P[01]-\d+\.\d+$`, containing its feature's ID (`AC-P0-3.2` belongs to `P0-3`).
  - Criteria are verifiable: Given/When/Then, or a measurable threshold.
  - Performance, cost or capacity requirements name a number and how it is measured. Put them under Invariants or as a criterion.
- **Decisions.** The record of Phase 3: each question and answer, dated, plus every "Assumed: …" default.
- **Alternatives.** Only for choices that are hard to reverse, surprising without context, and the result of a real trade-off. Give 2-3 approaches in a sentence each, the one chosen, and why.
- **Testing decisions.** Where tests hook in.
  - Use the highest seam that covers the criteria; ideally one per feature.
  - Say what each seam catches and what it misses, and name the existing test files to imitate.
  - These are the user's confirmed choices from Phase 3.
- **Security & privacy.** Include it when the change adds any of these:
  - a new endpoint or API surface;
  - new user data, or a new use of existing user data;
  - an LLM prompt or tool surface;
  - a share link or deep link;
  - billing or entitlements;
  - deletion.

  Give one table row per surface: *Surface · Lower-trust actor · Their input · Intended control · Boundary crossed · What is at risk*. Each row gets a negative acceptance criterion in the matching feature, for example `AC-P0-2.3` "Given user A, when they request user B's recipe by id, then the API returns 404". Cite that AC id in the row. Facts that live outside the repo (cloud IAM, auth-provider rules) become Open Questions; don't guess them.
- **Risks.** First, the rabbit holes: risky details, each either resolved here or cut. Then a three-line pre-mortem: "It is {appetite} from now and this failed. The most likely reasons are …", each line with its mitigation.
- **Out of Scope.** Items explicitly deferred.
- **Open Questions.** Unresolved items only. Answered ones move to Decisions.
- **Supporting Documents.** Links to supporting documents, with the filename visible next to each link.

Keep implementation detail out of the PRD; breakdown and the tasks hold it. Keep edge cases out unless they are acceptance criteria.

### Writing style

The PRD reads like a well-edited document, not a form:
- The first sentence of the document and of each section states its point (a decision, a result, a number), never "This section describes…".
- Sentences under 25 words, paragraphs of 3 sentences or fewer, plain words, bullets only for parallel items.
- Specifics over adjectives: numbers with units, names, file paths. A missing fact is a one-line open question.
- No intro, recap or "key takeaways".
- The byline is exactly `{YYYY-MM-DD} · {author} · {displayId}`. The author is the person running the command (`git config user.name`). Status never goes in the byline.

### Diagrams

When a feature changes how services or components interact, or has a branching flow or state machine, draw it as an inline SVG `<figure>` in the section it explains. Do not write a separate architecture file.

- **Colour.** Only the page tokens: `var(--fg)` for text and lines, `var(--muted)` for secondary text, `var(--line)` for borders, `var(--card)` for node fill, `var(--accent)` for 1-2 highlighted elements at most. One SVG then works in light and dark.
- **Restraint.** At most 9 nodes; more means two diagrams. Choose deletion before decoration. No shadows or gradients.
- **Connectors.** Orthogonal only, never diagonal. Draw arrows before boxes. Give labels an opaque `var(--bg)` backing so lines never cross text. Never route a line behind a box that isn't its endpoint.
- **Geometry.** A 4px grid, `rx="6"` on nodes, and text at 13-14px in the page font.
- **Accessibility.** `<svg role="img" aria-labelledby="{slug}-title {slug}-desc">`, with `<title id="{slug}-title">` first and a `<desc>`. Prefix every id inside the SVG with the diagram's slug so two diagrams never collide.
- **Static.** Every fact is visible without interaction. No hover-only labels.
- **Caption.** One sentence under it saying how to read it.

### Never

These are never-ship rules:
- eyebrow or kicker labels above headings;
- gradient text;
- cards nested inside cards;
- emoji used as icons;
- coloured side-stripe boxes;
- invented metrics;
- `fetch`/XHR/WebSocket, `window.claude` or `window.open` (Conductor's viewer blocks them).

## Phase 5: Check

Run all four checks before asking for approval, and fix what fails.

1. **Structure.** Use the checklist for the format you wrote (**Self-check** below). `conductor lint {issueId}` runs the same checks when the issue directory is under the project's local path.
2. **Wording.** Fix each of these:
   - criteria with vague words ("fast", "intuitive", "properly", "seamless", "robust");
   - criteria that prescribe implementation (class names, libraries, table layouts);
   - criteria that are neither Given/When/Then nor measurable;
   - non-functional requirements without a number and a method;
   - goals without a measure.
3. **Markers.** Every feature and AC id written in any earlier version is still present, or its removal is recorded in Decisions.
4. **Fresh eyes.** Spawn one read-only subagent (an `Explore` agent, or a general-purpose agent told not to edit anything). Give it `prdPath` and have it Read the PRD. Its brief: "You will build this from the PRD alone. List every question you would need answered first, each tagged with its section. Do not suggest features."
   - Sort its questions three ways:
     - **answered by the PRD**: drop it;
     - **minor**: decide it, and record it as "Assumed: …";
     - **needs the user**: ask it in one more Phase 3 round.
   - Do one fresh-eyes round only.

## Phase 6: Submit

1. Print a summary of 6-10 lines: title and `displayId`, the problem in one sentence, P0/P1 feature names, appetite, and the assumptions the user should know about.
2. Ask once with AskUserQuestion: **Submit for review** (Recommended) / **Keep refining**.
   - **Keep refining** (or free-text feedback, or Conductor comments): revise `prdPath` in place with Edit, answer their questions, and ask again only when they say they are done. To work through comments left in Conductor, `/conductor:comments` does the same job.
   - **Submit for review**:
     1. Set the description to the Problem's first sentence with `update_work_item`.
     2. Call `get_available_transitions({issueId})` to confirm `IN_REVIEW` is available, then `transition_work_item({issueId, toStatus: "IN_REVIEW"})`.
     3. Check each response for a `warning` field and surface it.
     4. Confirm: "PRD **{displayId}** is in review. When it is approved, run `/conductor:breakdown {displayId}` to turn it into tasks."

## Mockups

For a feature with UI, add an HTML mockup unless the user declined one in Phase 3.

1. **Design language.** Call `list_project_docs({query: "design language"})`.
   - If `Design/Design language` exists, `read_project_doc` it. It is stale when the newest commit touching any source file it cites (`git log -1 --format=%cs -- <files>`) is newer than its "Captured" date.
   - If it is missing or stale, capture it from the codebase and save it with `write_project_doc({path: "Design/Design language", content, baseContentHash})`. It is then shared by every future PRD. Include:
     - colour tokens (light and dark values);
     - the type scale;
     - radii;
     - the spacing scale;
     - component vocabulary (each with its source file);
     - the layout skeleton and navigation model;
     - a "Captured: {date}" line and the list of source files.
2. **The mockup.** `scaffold_document({issueId, filename: "mockup.html"})`, then Write the page to the returned `absolutePath`. It is a self-contained page under the same rules as the PRD (inline CSS, no fetch, no popups). It uses only the design-language tokens and components, and shows the default state plus empty, loading and error states. Add a small `<!-- note: … -->` comment wherever it approximates the real product.
3. **Quality bar.**
   - The user's primary task is prominent, never buried in a menu.
   - Reuse the product's layout skeleton, navigation position, spacing scale and components; don't invent new patterns.
   - Use progressive disclosure: only what the user needs at each step.
   - Keep contrast adequate, label every control, and keep the flows keyboard-navigable.
   - Annotate any non-obvious layout choice with a one-line rationale.
4. Link it from the PRD's Supporting Documents:

   ```html
   <li><a href="./mockup.html">Mockup</a> (mockup.html)</li>
   ```

   Conductor's HTML viewer does not yet turn `./` links into document tabs, so keep the filename visible.

## Self-check

**If HTML (`prd.html`):**
- [ ] `<head>` has `<title>` and the metas `conductor:doc-type` = `prd`, `conductor:schema-version` = `2`, `conductor:issue-id`
- [ ] Seven `<section id data-prd-section>` elements in order: `problem`, `glossary`, `goals`, `non-goals`, `users`, `reference-patterns`, `features`, each with an `<h2>`. Optional sections come after.
- [ ] `glossary` and `reference-patterns` hold real entries or exactly `<p><em>None.</em></p>`
- [ ] No `class="pending"` lines remain
- [ ] Every feature is `<article id="P0-n" data-feature="P0-n">` (numbering restarts per priority) with an `<h3>`
- [ ] Every P0 feature's `<dl>` has `<dt>`s What, Not, Inputs, Outputs, Invariants, and a `<ul data-acs>` follows (P1 features may omit all but What)
- [ ] Every criterion is `<li data-ac="AC-P0-1.1">` with an id matching `^AC-P[01]-\d+\.\d+$`
- [ ] Every AC id is unique, and its feature part matches the enclosing article (`AC-P0-3.2` only inside `P0-3`)
- [ ] Every Security & privacy row cites an AC id that exists
- [ ] `<nav class="toc" data-prd-toc data-conductor-skip>` sits with `<main>` inside `<div class="shell">`, and the template's `/* contents */` CSS and contents `<script>` are copied verbatim, with every token they read defined for light and dark
- [ ] Every inline SVG has `role="img"`, `aria-labelledby` pointing at its `<title>` and `<desc>`, slug-prefixed ids, and colours only from `var(--…)` tokens
- [ ] No `fetch`/XHR/`window.claude`/`window.open`; scripts, if any, are inline or pinned from cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com, cdn.tailwindcss.com or code.jquery.com

**If markdown (`prd.md`):**
- [ ] Frontmatter contains `schemaVersion: 2`
- [ ] All seven H2 sections are present in this exact order: `Problem`, `Glossary`, `Goals`, `Non-Goals`, `Users`, `Reference Patterns`, `Features`
- [ ] `Glossary` and `Reference Patterns` are non-empty (either real entries, or the literal text `_None._`)
- [ ] Every P0 feature has all six bold-prefix lines: `**What**`, `**Not**`, `**Inputs**`, `**Outputs**`, `**Invariants**`, `**Acceptance Criteria**` (P0 features with no exclusions write `**Not**: _None._`)
- [ ] Every feature heading uses a stable ID: `P0-1`, `P0-2`, ... within P0; `P1-1`, `P1-2`, ... within P1 (numbering restarts per priority)
- [ ] Every acceptance criterion line matches the regex `^- \[[ x]\] \`AC-P[01]-\d+\.\d+\`` (the AC ID is wrapped in backticks immediately after the checkbox)
- [ ] Every AC ID is unique within the PRD (no two ACs share the same `AC-P{0|1}-{n}.{m}` token)
- [ ] AC IDs match their feature: a feature `P0-3` only has ACs of the form `AC-P0-3.{m}`

## HTML PRD Template

The HTML contract:
- **Head.** `<head>` has `<title>` and three metas: `conductor:doc-type` = `prd`, `conductor:schema-version` = `2`, `conductor:issue-id` = the Work Item ID.
- **Sections.** Each section is `<section id="{name}" data-prd-section="{name}">` with an `<h2>`.
  - Required names, in order: `problem`, `glossary`, `goals`, `non-goals`, `users`, `reference-patterns`, `features`.
  - Then any of these, in order: `decisions`, `alternatives`, `testing-decisions`, `security-privacy`, `risks`, `out-of-scope`, `open-questions`, `supporting-documents`.
- **Features.** Each feature is `<article id="P0-1" data-feature="P0-1">` with an `<h3>`, then a `<dl>` whose `<dt>`s are What, Not, Inputs, Outputs, Invariants, then `<ul data-acs>` of `<li data-ac="AC-P0-1.1">…</li>`. The template styles the `<dl>` as a compact two-column table and shows each AC id as a chip.
- **Self-contained.** Inline `<style>` and `<script>`, Google Fonts, and pinned CDN scripts only from the five hosts in the self-check. Links are plain `<a href>`: `#hash` scrolls inside the page, and `http(s)` links open in a new tab through the Conductor app.
- **Contents.** Copy the `/* contents */` CSS and the contents `<script>` verbatim, and never write the outline by hand.
  - `nav[data-prd-toc]` holds plain links to each section as the no-script fallback. The script turns it into a sticky rail at 960px and wider, and a one-line bar with a popover below that.
  - Add a nav link for each optional section you include.
- **Ids and text.** Escape `<`, `>` and `&` in text. Keep ids stable: comments anchor to the nearest section id and to rendered text, so write text that reads naturally.

Keep this structure and the token block. When the PRD is UI-heavy, you may tune the palette toward the product's design language. Keep the token names the contents CSS and diagrams read (`--bg`, `--fg`, `--muted`, `--line`, `--card`, `--accent`, `--soft`, `--accent-soft`, `--warn`, `--warn-soft`, `--mono`). Give dark values that are re-derived, not inverted: no pure black or white, and the accent keeps its hue.

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="conductor:doc-type" content="prd">
<meta name="conductor:schema-version" content="2">
<meta name="conductor:issue-id" content="{issueId}">
<title>{title}</title>
<style>
:root{--bg:#fcfcfb;--fg:#1d1f22;--muted:#5f656d;--line:#e4e4e0;--card:#f4f4f1;--accent:#2f5bea;--soft:#efefec;--accent-soft:#e8eefd;--warn:#8a5a0b;--warn-soft:#f8eedb;--mono:ui-monospace,SFMono-Regular,Menlo,monospace;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#18191c;--fg:#e6e7e9;--muted:#9ca2aa;--line:#2e3036;--card:#202226;--accent:#7f9cf5;--soft:#23252a;--accent-soft:#232c45;--warn:#e0b060;--warn-soft:#3a2f1a;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
::selection{background:var(--accent-soft)}
main{min-width:0;width:100%;max-width:44rem;margin:0 auto;padding:32px 16px 72px}
a{color:var(--accent);text-underline-offset:2px}
h1{font-size:2rem;line-height:1.2;letter-spacing:-.01em;margin:0 0 6px}
h2{font-size:1.3rem;line-height:1.3;margin:0 0 10px}
h3{font-size:1.05rem;line-height:1.35;margin:0 0 8px}
p{margin:0 0 12px}
ul,ol{margin:0 0 12px;padding-left:22px}
li{margin:2px 0}
code{font:.9em var(--mono);background:var(--soft);padding:1px 5px;border-radius:4px}
.byline{color:var(--muted);font-size:14px;margin:0 0 20px}
.lead{font-size:1.125rem;margin:0 0 8px}
.pending{color:var(--muted)}
.sub{color:var(--muted);font-size:13px;font-weight:600;margin:24px 0 4px}
section{padding:28px 0 4px}
article{padding:20px 0 4px;border-top:1px solid var(--line)}
section>h3.sub+article{border-top:0;padding-top:8px}
dl{display:grid;grid-template-columns:7.5rem minmax(0,1fr);margin:0 0 14px;border:1px solid var(--line);border-radius:8px;overflow:hidden}
dt,dd{margin:0;padding:8px 12px;border-top:1px solid var(--line)}
dt:first-of-type,dt:first-of-type+dd{border-top:0}
dt{color:var(--muted);font-size:14px;font-weight:600;background:var(--card)}
ul[data-acs]{list-style:none;margin:0 0 8px;padding:0}
ul[data-acs]>li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px;align-items:baseline;margin:0;padding:7px 0;border-top:1px solid var(--line)}
ul[data-acs]>li:first-child{border-top:0}
ul[data-acs]>li::before{content:attr(data-ac);font:11.5px var(--mono);font-variant-numeric:tabular-nums;color:var(--muted);border:1px solid var(--line);border-radius:4px;padding:1px 6px;white-space:nowrap}
table{width:100%;border-collapse:collapse;margin:0 0 14px;font-size:14.5px;font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;padding:7px 10px;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:600;font-size:13.5px}
figure{margin:16px 0 18px}
figure svg{display:block;width:100%;height:auto}
figcaption{color:var(--muted);font-size:14px;margin-top:6px}
@media (max-width:560px){dl{grid-template-columns:1fr}dt{border-top:1px solid var(--line)}dd{border-top:0}dt:first-of-type{border-top:0}}
/* contents: keep verbatim; it reads only the tokens above */
.shell{display:grid;grid-template-columns:minmax(0,1fr)}
.toc{position:sticky;top:0;z-index:2;font-size:14px}
.toc a{text-decoration:none}
.toc [hidden]{display:none!important}
.toc:not(.js){display:flex;gap:16px;overflow-x:auto;white-space:nowrap;padding:10px 16px;background:var(--bg);border-bottom:1px solid var(--line)}
.toc:not(.js) a{color:var(--muted)}
.toc-bar{position:relative;display:flex;align-items:center;gap:6px;height:44px;padding:0 8px;background:var(--bg);border-bottom:1px solid var(--line)}
.toc-btn,.toc-step{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;flex:none;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font-family:inherit;font-size:13px;font-weight:500;cursor:pointer}
.toc-btn{padding:0 9px}.toc-step{width:30px;padding:0}
.toc-btn[aria-expanded="true"]{border-color:var(--accent);color:var(--accent)}
.toc-step:disabled{opacity:.4;cursor:default}
.toc svg{width:15px;height:15px}
.toc button:focus-visible,.toc a:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.toc-crumb{flex:1;min-width:0;padding-left:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13.5px}
.toc-crumb b{font-weight:600}.toc-crumb i{font-style:normal;color:var(--muted);padding:0 5px}
.toc-fid,.toc-pos,.toc-ct,.toc-progress,.toc-grp{font-family:var(--mono);font-variant-numeric:tabular-nums}
.toc-fid{flex:none;white-space:nowrap;font-size:11.5px;color:var(--muted)}
.toc-pos,.toc-ct,.toc-progress{font-size:11px;color:var(--muted);white-space:nowrap}
.toc-pos{padding:0 4px}
.toc-meter{position:absolute;left:0;bottom:-1px;height:2px;width:0;background:var(--accent)}
.toc-outline{display:none;flex-direction:column;gap:12px}
.toc-head{display:flex;align-items:center;gap:8px}
.toc-track{flex:1;height:3px;border-radius:2px;background:var(--soft);overflow:hidden}
.toc-fill{display:block;height:100%;width:0;background:var(--accent)}
.toc-list{display:flex;flex-direction:column;border-left:1px solid var(--line)}
.toc-kids{display:flex;flex-direction:column;padding:2px 0 8px}
.toc-item,.toc-kid{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:baseline;gap:10px;margin-left:-1px;border-left:2px solid transparent;color:var(--muted)}
.toc-item{padding:4px 8px 4px 12px;font-size:13.5px}
.toc-kid{padding:3px 8px 3px 24px;font-size:13px;line-height:1.4}
.toc-kid>span:first-child{display:flex;gap:7px;min-width:0}
.toc-item:hover,.toc-kid:hover{color:var(--fg);background:var(--soft)}
.toc-item.on{color:var(--fg);font-weight:600;border-left-color:var(--fg)}
.toc-kid.on{color:var(--accent);border-left-color:var(--accent);background:var(--accent-soft)}
.toc-kid.on .toc-fid{color:var(--accent)}
.toc-grp{padding:8px 8px 2px 24px;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.toc-ct.warn{color:var(--warn);background:var(--warn-soft);border-radius:3px;padding:0 5px}
section,article,section h3{scroll-margin-top:56px}
@media (max-width:959.98px){
.toc.js .toc-outline{position:absolute;top:calc(100% + 6px);left:8px;width:min(380px,calc(100vw - 16px));max-height:calc(100vh - 64px);overflow:auto;padding:12px 10px 10px 12px;background:var(--bg);border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.18)}
.toc.js.open .toc-outline{display:flex}}
@media (min-width:960px){
.shell{grid-template-columns:220px minmax(0,1fr);gap:40px;max-width:1140px;margin:0 auto;padding:0 24px}
main{margin:0;padding:24px 0 64px}
.toc{align-self:start;max-height:100vh;overflow:auto;padding:24px 2px 24px 0}
.toc:not(.js){flex-direction:column;gap:2px;overflow-x:visible;white-space:normal;padding:24px 0;background:none;border-bottom:0}
.toc-bar{display:none}
.toc.js .toc-outline{display:flex}
section,article,section h3{scroll-margin-top:16px}}
</style>
</head>
<body>
<div class="shell">
<nav class="toc" data-prd-toc data-conductor-skip aria-label="Contents">
<a href="#problem">Problem</a><a href="#glossary">Glossary</a><a href="#goals">Goals</a><a href="#non-goals">Non-Goals</a><a href="#users">Users</a><a href="#reference-patterns">Reference Patterns</a><a href="#features">Features</a><a href="#decisions">Decisions</a><a href="#testing-decisions">Testing decisions</a><a href="#security-privacy">Security &amp; privacy</a><a href="#risks">Risks</a><a href="#open-questions">Open Questions</a><a href="#supporting-documents">Supporting Documents</a>
</nav>
<main>
<h1>{title}</h1>
<p class="byline">{YYYY-MM-DD} · {author} · {displayId}</p>
<p class="lead">{One sentence: what ships, for whom, and the result it should produce.}</p>

<section id="problem" data-prd-section="problem"><h2>Problem</h2>
<p>{2-3 sentences: what hurts, for whom, and how we know}</p></section>

<section id="glossary" data-prd-section="glossary"><h2>Glossary</h2>
<dl><dt>{Term}</dt><dd>{project-specific definition}</dd></dl>
<!-- nothing to define: replace the <dl> with <p><em>None.</em></p> --></section>

<section id="goals" data-prd-section="goals"><h2>Goals</h2>
<ul><li>{Outcome}: {metric} from {baseline} to {target}, measured by {method}</li></ul></section>

<section id="non-goals" data-prd-section="non-goals"><h2>Non-Goals</h2>
<ul><li>{Explicit exclusion}</li></ul></section>

<section id="users" data-prd-section="users"><h2>Users</h2>
<p>{Target users and their primary needs, 2-4 sentences}</p></section>

<section id="reference-patterns" data-prd-section="reference-patterns"><h2>Reference Patterns</h2>
<ul><li><strong>{Aspect}</strong>: {existing file or convention to mirror, or code to reuse} (<code>{path}</code>)</li></ul>
<!-- none apply: replace the <ul> with <p><em>None.</em></p> --></section>

<section id="features" data-prd-section="features"><h2>Features</h2>
<h3 class="sub">P0: Must Have</h3>
<article id="P0-1" data-feature="P0-1"><h3>P0-1: {Feature Name}</h3>
<dl>
<dt>What</dt><dd>{precise scope in 1 sentence}</dd>
<dt>Not</dt><dd>{explicit exclusions, or <em>None.</em>}</dd>
<dt>Inputs</dt><dd>{what triggers this / what data flows in}</dd>
<dt>Outputs</dt><dd>{artifact, response or state change}</dd>
<dt>Invariants</dt><dd>{properties that must always hold, with numbers for any limit}</dd>
</dl>
<ul data-acs>
<li data-ac="AC-P0-1.1">{Given/When/Then or measurable threshold}</li>
<li data-ac="AC-P0-1.2">{testable criterion}</li>
</ul>
<!-- a diagram, only where the feature changes how parts interact:
<figure>
<svg viewBox="0 0 640 112" role="img" aria-labelledby="p01-flow-title p01-flow-desc" font-family="system-ui,sans-serif" font-size="13">
<title id="p01-flow-title">{what the diagram shows}</title>
<desc id="p01-flow-desc">{one sentence listing the nodes and the direction of flow}</desc>
<path d="M150 56 H250" stroke="var(--fg)" stroke-width="1.5" fill="none" marker-end="url(#p01-flow-arrow)"/>
<defs><marker id="p01-flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="var(--fg)"/></marker></defs>
<rect x="20" y="32" width="130" height="48" rx="6" fill="var(--card)" stroke="var(--line)"/>
<text x="85" y="60" text-anchor="middle" fill="var(--fg)">{Node}</text>
<rect x="252" y="32" width="130" height="48" rx="6" fill="var(--card)" stroke="var(--accent)" stroke-width="1.5"/>
<text x="317" y="60" text-anchor="middle" fill="var(--fg)">{Changed node}</text>
</svg>
<figcaption>{One sentence on how to read it.}</figcaption>
</figure> -->
</article>

<h3 class="sub">P1: Should Have</h3>
<article id="P1-1" data-feature="P1-1"><h3>P1-1: {Feature Name}</h3>
<dl><dt>What</dt><dd>{precise scope in 1 sentence}</dd></dl>
<ul data-acs><li data-ac="AC-P1-1.1">{testable criterion}</li></ul></article>
</section>

<section id="decisions" data-prd-section="decisions"><h2>Decisions</h2>
<ul>
<li>{YYYY-MM-DD}: {question} → {answer}</li>
<li>Assumed: {default chosen without asking, and why}</li>
</ul></section>

<section id="testing-decisions" data-prd-section="testing-decisions"><h2>Testing decisions</h2>
<ul><li><strong>{Seam}</strong>: covers {AC ids}; catches {what}; misses {what}. Imitate <code>{existing test file}</code>.</li></ul></section>

<section id="security-privacy" data-prd-section="security-privacy"><h2>Security &amp; privacy</h2>
<table>
<thead><tr><th>Surface</th><th>Lower-trust actor</th><th>Input</th><th>Control</th><th>Boundary</th><th>At risk</th><th>AC</th></tr></thead>
<tbody><tr><td>{endpoint or screen}</td><td>{who}</td><td>{what they send}</td><td>{intended check}</td><td>{what it crosses}</td><td>{data or action}</td><td>{AC-P0-n.m}</td></tr></tbody>
</table></section>

<section id="risks" data-prd-section="risks"><h2>Risks</h2>
<ul><li><strong>{Rabbit hole}</strong>: {resolved how, or cut}</li></ul>
<p>Pre-mortem: it is {appetite} from now and this failed. The most likely reasons:</p>
<ol><li>{reason}: {mitigation}</li></ol></section>

<section id="open-questions" data-prd-section="open-questions"><h2>Open Questions</h2>
<ul><li>{unresolved item}</li></ul></section>

<section id="supporting-documents" data-prd-section="supporting-documents"><h2>Supporting Documents</h2>
<p>Links are added here as supporting documents are created.</p></section>
</main>
</div>
<script>
/* contents: keep verbatim. Builds the outline from the PRD's own markers, so it never needs editing. */
(function () {
  var nav = document.querySelector('nav[data-prd-toc]');
  var secs = [].slice.call(document.querySelectorAll('section[data-prd-section]'));
  if (!nav || !secs.length) return;
  var narrow = window.matchMedia('(max-width: 959.98px)');
  var smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function freeId(base) { var id = base || 'part', n = 2; while (document.getElementById(id)) id = base + '-' + n++; return id; }
  var list = secs.map(function (sec) {
    var name = sec.getAttribute('data-prd-section'), h2 = sec.querySelector('h2');
    if (!sec.id) sec.id = freeId(name);
    var s = { el: sec, label: (h2 ? h2.textContent : name).trim(), kids: [], count: '', warn: false };
    if (name === 'features') {
      [].forEach.call(sec.querySelectorAll('h3.sub, article[data-feature]'), function (n) {
        if (n.tagName === 'H3') {
          if (!n.closest('article')) s.kids.push({ group: n.textContent.trim().replace(/^(P\d+):\s*/, '$1 · ') });
          return;
        }
        var fid = n.getAttribute('data-feature'), h = n.querySelector('h3');
        if (!n.id) n.id = freeId(fid);
        s.kids.push({ el: n, fid: fid, title: (h ? h.textContent : '').trim().replace(/^P\d+-\d+:\s*/, ''), count: n.querySelectorAll('[data-ac]').length });
      });
      s.count = s.kids.filter(function (k) { return k.el; }).length + ' · ' + sec.querySelectorAll('[data-ac]').length + ' AC';
    } else {
      // Subheadings get no ids: comments take the nearest id as their section, so it stays the section's.
      [].forEach.call(sec.querySelectorAll('h3'), function (h) {
        if (!h.closest('article')) s.kids.push({ el: h, title: h.textContent.trim() });
      });
      if (name === 'open-questions') {
        // Top-level items only: sub-bullets are part of their question.
        var open = [].filter.call(sec.querySelectorAll('li'), function (li) { return !li.parentElement.closest('li'); }).length;
        if (open) { s.count = open + ' open'; s.warn = true; }
      }
    }
    return s;
  });

  function icon(d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>'; }
  var h = '<div class="toc-bar"><button type="button" class="toc-btn" aria-expanded="false">' +
    icon('M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01') + 'Contents</button>' +
    '<span class="toc-crumb"></span><span class="toc-pos"></span>' +
    '<button type="button" class="toc-step" data-step="-1" aria-label="Previous section">' + icon('m15 18-6-6 6-6') + '</button>' +
    '<button type="button" class="toc-step" data-step="1" aria-label="Next section">' + icon('m9 18 6-6-6-6') + '</button>' +
    '<span class="toc-meter"></span></div>' +
    '<div class="toc-outline"><div class="toc-head"><span class="toc-progress"></span><span class="toc-track"><span class="toc-fill"></span></span></div><div class="toc-list">';
  list.forEach(function (s, i) {
    h += '<a class="toc-item" href="#' + esc(s.el.id) + '" data-i="' + i + '"><span>' + esc(s.label) + '</span>' +
      (s.count ? '<span class="toc-ct' + (s.warn ? ' warn' : '') + '">' + esc(s.count) + '</span>' : '') + '</a>';
    if (!s.kids.length) return;
    h += '<div class="toc-kids" data-i="' + i + '" hidden>';
    s.kids.forEach(function (k, j) {
      if (k.group) { h += '<div class="toc-grp">' + esc(k.group) + '</div>'; return; }
      h += '<a class="toc-kid" href="#' + esc(k.el.id || s.el.id) + '" data-k="' + i + '.' + j + '"><span>' +
        (k.fid ? '<span class="toc-fid">' + esc(k.fid) + '</span>' : '') + '<span>' + esc(k.title) + '</span></span>' +
        (k.count !== undefined ? '<span class="toc-ct">' + k.count + '</span>' : '') + '</a>';
    });
    h += '</div>';
  });
  nav.innerHTML = h + '</div></div>';
  nav.classList.add('js');
  nav.setAttribute('data-conductor-skip', '');

  function q(sel) { return nav.querySelector(sel); }
  var btn = q('.toc-btn'), crumb = q('.toc-crumb'), pos = q('.toc-pos'), meter = q('.toc-meter');
  var fill = q('.toc-fill'), progress = q('.toc-progress'), outline = q('.toc-outline'), steps = nav.querySelectorAll('.toc-step');
  // `pinned`: a section the reader jumped to that sits too low to reach the reading line (short
  // trailing sections). Held while the page rests at the bottom, until the reader scrolls themselves.
  var cur = -1, curKid = null, pinned = null;

  function reveal() {
    var box = narrow.matches ? outline : nav, el = q('.toc-kid.on') || q('.toc-item.on');
    if (!el || box.scrollHeight <= box.clientHeight) return;
    var t = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    if (t < box.scrollTop + 48) box.scrollTop = Math.max(0, t - 48);
    else if (t + el.offsetHeight > box.scrollTop + box.clientHeight - 16) box.scrollTop = t + el.offsetHeight - box.clientHeight + 16;
  }
  function setOpen(open) {
    nav.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) reveal();
  }
  function go(i, el) {
    if (i < 0 || i >= list.length) return;
    el = el || list[i].el;
    var y = window.scrollY || document.documentElement.scrollTop;
    var max = document.documentElement.scrollHeight - window.innerHeight;
    pinned = el.getBoundingClientRect().top + y - (narrow.matches ? nav.offsetHeight : 0) - 24 > max - 2 ? i : null;
    el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    mark();
  }
  function unpin() { if (pinned !== null) { pinned = null; cur = -1; mark(); } }

  function mark() {
    var line = (narrow.matches ? nav.offsetHeight : 0) + 24, si = 0, ki = null;
    var y = window.scrollY || document.documentElement.scrollTop, max = document.documentElement.scrollHeight - window.innerHeight;
    list.forEach(function (s, i) { if (s.el.getBoundingClientRect().top <= line) si = i; });
    if (max > 0 && y >= max - 2) si = pinned !== null ? pinned : list.length - 1;
    list[si].kids.forEach(function (k, j) { if (k.el && k.el.getBoundingClientRect().top <= line) ki = j; });
    var pct = max > 0 ? Math.min(100, Math.max(0, y / max * 100)) : 100;
    meter.style.width = fill.style.width = pct + '%';
    if (si === cur && ki === curKid) return;
    cur = si; curKid = ki;
    var s = list[si], k = ki === null ? null : s.kids[ki];
    [].forEach.call(nav.querySelectorAll('.toc-item'), function (a) { a.classList.toggle('on', +a.getAttribute('data-i') === si); });
    [].forEach.call(nav.querySelectorAll('.toc-kids'), function (d) { d.hidden = +d.getAttribute('data-i') !== si; });
    [].forEach.call(nav.querySelectorAll('.toc-kid'), function (a) { a.classList.toggle('on', a.getAttribute('data-k') === si + '.' + ki); });
    crumb.innerHTML = '<b>' + esc(s.label) + '</b>' + (k ? '<i>›</i>' + (k.fid ? '<span class="toc-fid">' + esc(k.fid) + '</span> ' : '') + esc(k.title) : '');
    pos.textContent = (si + 1) + ' / ' + list.length;
    progress.textContent = 'Section ' + (si + 1) + ' of ' + list.length;
    steps[0].disabled = si === 0;
    steps[1].disabled = si === list.length - 1;
    reveal();
  }

  nav.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (a) {
      e.preventDefault();
      var k = a.getAttribute('data-k');
      if (k) { var p = k.split('.'); go(+p[0], list[+p[0]].kids[+p[1]].el); }
      else go(+a.getAttribute('data-i'));
      setOpen(false);
      return;
    }
    var b = e.target.closest('button');
    if (b === btn) setOpen(!nav.classList.contains('open'));
    else if (b) go(cur + Number(b.getAttribute('data-step')));
  });
  document.addEventListener('click', function (e) { if (nav.classList.contains('open') && !nav.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && nav.classList.contains('open')) { setOpen(false); btn.focus(); } });
  var queued = false;
  window.addEventListener('scroll', function () {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; mark(); });
  }, { passive: true });
  ['wheel', 'touchstart', 'keydown'].forEach(function (t) { window.addEventListener(t, unpin, { passive: true }); });
  document.addEventListener('mousedown', function (e) { if (!nav.contains(e.target)) unpin(); });
  window.addEventListener('resize', function () { cur = -1; mark(); });
  mark();
})();
</script>
</body>
</html>
```

Drop any optional section, and its nav link, that the PRD does not need. Add `alternatives` and `out-of-scope` the same way when needed, keeping the order above.

## Markdown fallback (`prd.md`, only when the user asks for markdown)

Same content rules, saved with `scaffold_document({issueId, filename: "prd.md"})` and the Write tool at the returned `absolutePath` (this is `prdPath`). Markdown specifics:
- Frontmatter MUST include `schemaVersion: 2`.
- If `Glossary` or `Reference Patterns` has nothing to add, write `_None._`.
- Every P0 feature includes all six bold-prefix lines: `**What**`, `**Not**`, `**Inputs**`, `**Outputs**`, `**Invariants**`, `**Acceptance Criteria**` (`**Not**: _None._` when nothing is excluded).
- Each AC line is `- [ ] \`AC-P0-1.1\` …`.
- Optional sections are H2s with the same names, after Features.
- Diagrams are fenced `mermaid` blocks following the rules below.

```markdown
---
issueId: {issueId}
title: {title}
createdAt: {ISO timestamp}
schemaVersion: 2
---

# {title}

{YYYY-MM-DD} · {author} · {displayId}

{One sentence: what ships, for whom, and the result it should produce.}

## Problem
{2-3 sentences: what hurts, for whom, and how we know}

## Glossary
- **{Term}**: {project-specific definition, distinguishing it from generic usage}

## Goals
- {Outcome}: {metric} from {baseline} to {target}, measured by {method}

## Non-Goals
- {Explicit exclusion}

## Users
{Target users and their primary needs, 2-4 sentences}

## Reference Patterns
- **{Aspect}**: {existing file or convention to mirror, e.g. "follow `src/commands/doctor.ts`: same Commander registration, `--json` output mode, exit codes"}

## Features

### P0: Must Have

#### P0-1: {Feature Name}
- **What**: {precise scope in 1 sentence}
- **Not**: {explicit exclusions, or `_None._` if nothing is excluded}
- **Inputs**: {what triggers this feature / what data flows in}
- **Outputs**: {what artifact, response, or state change results}
- **Invariants**: {properties that must always hold: uniqueness, ordering, idempotency, limits with numbers}
- **Acceptance Criteria**:
  - [ ] `AC-P0-1.1` {Given/When/Then or measurable threshold}
  - [ ] `AC-P0-1.2` {testable criterion}

### P1: Should Have

#### P1-1: {Feature Name}
- **What**: {precise scope in 1 sentence}
- **Acceptance Criteria**:
  - [ ] `AC-P1-1.1` {testable criterion}

## Decisions
- {YYYY-MM-DD}: {question} → {answer}
- Assumed: {default chosen without asking, and why}

## Open Questions
- [ ] {unresolved item}

## Supporting Documents
{Links will be added here as supporting documents are created}
```

### Mermaid rules (markdown documents only; keep them ASCII-safe)

Conductor renders Mermaid in markdown documents, and its parser rejects several characters that are easy to write by reflex:

- **No `;` inside `sequenceDiagram` message labels.** `;` is a statement separator and splits the line. Use a comma: `A->>B: do x, then y`.
- **No `#` in labels.** Mermaid treats `#` as an HTML-entity escape. Write `Gate 1`, not `Gate #1`.
- **No `(`, `)`, or `:` in participant aliases.** `participant Web as Founder` is fine; `participant Web as Web app (Founder)` breaks the parser.
- **No unicode arrows or dashes in labels.** Use `->`/`to` and `-`.
- **Line breaks in node labels use `<br/>`, never `\n`.**
- **Give subgraphs the `id ["Title"]` form** when you reference them in edges.

`conductor lint` flags these.

## Import Route

`/conductor:prd import <claude.ai artifact URL or .html path>` brings an existing HTML page into Conductor as a PRD. It uses your Claude Code access to the artifact, because Conductor's backend cannot fetch private claude.ai pages.

1. **Read the page.**
   - A `.html` / `.htm` path: Read the file.
   - A claude.ai artifact URL (`claude.ai/artifact/{id}` or `claude.ai/code/artifact/{id}`): call the Artifact tool with `action: "read"` and the URL.
     - If the result is only a summary because the artifact belongs to someone else, **stop**. Say the full page is only readable for artifacts the user owns, and ask them to download the `.html` file and re-run `/conductor:prd import <path>`.
     - If the result lists declared runtime capabilities (live data, shared state, Claude calls), warn the user. Conductor renders pages in a sandbox that blocks `fetch`/XHR and popups and has no `window.claude`, so those parts will not work there.
     - For the user's own artifact, the result names a saved file that holds the full page: Read that file.
2. **Check whether it already meets the HTML PRD contract**: the `conductor:doc-type` = `prd` meta tag plus `data-prd-section` and `data-ac` markers (Grep the content).
   - **Meets it**: keep the page verbatim. Set `conductor:issue-id` once the Work Item exists, adding the meta tag if absent. Run the HTML self-check and report any failures rather than rewriting the page.
     - One exception: if the page has no `nav[data-prd-toc]`, ask (AskUserQuestion) whether to add the contents outline. On yes, apply the contents upgrade below.
   - **Does not meet it**: ask with AskUserQuestion:
     - **Convert to Conductor PRD (keeps content and styling, adds the structure)** (Recommended): restructure the page into the sections, feature articles and `data-ac` criteria. Keep the author's wording, CSS and layout. Apply the contents upgrade below in place of any section index the page had.
       - Don't invent content. Put real source material in each section, write "None" where the page has nothing, and draft any missing P0 fields from the page's own content, flagging them in Decisions as "Assumed".
       - Run Phase 5.
     - **Attach as-is as a supporting document**
     - **Cancel**: stop.
   - **Attach as-is**:
     1. Ask (AskUserQuestion) which Work Item to attach it to: an existing one (`list_work_items`) or a new one (Phase 1 steps 1-2).
     2. `scaffold_document({issueId, filename})` with a descriptive `.html` filename that is not `prd.html`, then Write the page verbatim to the returned `absolutePath`.
     3. Confirm. No status transition.
3. **Save the PRD** (it met the contract, or was converted):
   1. Phase 1 steps 1-2. The title comes from `<title>` or the `<h1>`.
   2. `scaffold_document({issueId, filename: "prd.html"})`, then Write the page to the returned `absolutePath` (this is `prdPath`).
   3. Phase 6.

**Contents upgrade** (adding the outline to an existing `prd.html`, imported or older):
1. Replace the page's own section index (a `<nav>` of section links, if any) with the template's `<nav class="toc" data-prd-toc data-conductor-skip aria-label="Contents">`.
2. Wrap that nav and `<main>` in `<div class="shell">`. If the page already has a two-column wrapper, drop its grid and sticky-nav rules.
3. Append the `/* contents */` CSS after the page's own rules, and the contents `<script>` before `</body>`.
4. Map the page's colours onto any of `--bg`, `--fg`, `--muted`, `--line`, `--accent`, `--soft`, `--accent-soft`, `--warn`, `--warn-soft`, `--mono` that it lacks (e.g. `--line: var(--rule)`), in both its light and dark blocks.

Below 960px the outline adds no side padding, so `main` keeps its own (the template's is `32px 16px 72px`). Leave section, feature and AC ids untouched: comments are anchored to them.
