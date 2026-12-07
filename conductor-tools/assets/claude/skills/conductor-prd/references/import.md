# Import route

`/conductor:prd import <claude.ai artifact URL or .html path>` brings an existing HTML page into Conductor as a PRD. It uses your Claude Code access to the artifact, because Conductor's backend cannot fetch private claude.ai pages.

1. **Read the page.**
   - A `.html` / `.htm` path: Read the file.
   - A claude.ai artifact URL (`claude.ai/artifact/{id}` or `claude.ai/code/artifact/{id}`): call the Artifact tool with `action: "read"` and the URL.
     - If the result is only a summary because the artifact belongs to someone else, **stop**. Say the full page is only readable for artifacts the user owns, and ask them to download the `.html` file and re-run `/conductor:prd import <path>`.
     - If the result lists declared runtime capabilities (live data, shared state, Claude calls), warn the user. Conductor renders pages in a sandbox that blocks `fetch`/XHR and popups and has no `window.claude`, so those parts will not work there.
     - For the user's own artifact, the result names a saved file that holds the full page: Read that file.
2. **Check whether it already meets the HTML PRD contract**: the `conductor:doc-type` = `prd` meta tag plus `data-prd-section` and `data-ac` markers (Grep the content).
   - **Meets it**: keep the page verbatim. Set `conductor:issue-id` once the Work Item exists, adding the meta tag if absent. Run the self-check in SKILL.md and report any failures rather than rewriting the page.
     - One exception: if the page has no `nav[data-prd-toc]`, ask (AskUserQuestion) whether to add the contents outline. On yes, apply the contents upgrade below.
   - **Does not meet it**: ask with AskUserQuestion:
     - **Convert to Conductor PRD (keeps content and styling, adds the structure)** (Recommended): restructure the page into the sections, feature articles and `data-ac` criteria. Keep the author's wording, CSS and layout. Apply the contents upgrade below in place of any section index the page had.
       - Don't invent content. Put real source material in each section, write "None" where the page has nothing, and draft any missing P0 fields from the page's own content, flagging them in Decisions as "Assumed".
       - Run SKILL.md Phase 5.
     - **Attach as-is as a supporting document**
     - **Cancel**: stop.
   - **Attach as-is**:
     1. Ask (AskUserQuestion) which Work Item to attach it to: an existing one (`list_work_items`) or a new one (SKILL.md Phase 1, steps 1-2).
     2. `scaffold_document({issueId, filename})` with a descriptive `.html` filename that is not `prd.html`, then Write the page verbatim to the returned `absolutePath`.
     3. Confirm. No status transition.
3. **Save the PRD** (it met the contract, or was converted):
   1. SKILL.md Phase 1, steps 1-2. The title comes from `<title>` or the `<h1>`.
   2. `scaffold_document({issueId, filename: "prd.html"})`, then Write the page to the returned `absolutePath` (this is `prdPath`).
   3. SKILL.md Phase 6.

**Contents upgrade** (adding the outline to an existing `prd.html`, imported or older):
1. Replace the page's own section index (a `<nav>` of section links, if any) with the skeleton's `<nav class="toc" data-prd-toc data-conductor-skip aria-label="Contents">`.
2. Wrap that nav and `<main>` in `<div class="shell">`. If the page already has a two-column wrapper, drop its grid and sticky-nav rules.
3. Append the `/* contents */` CSS after the page's own rules, and the contents `<script>` before `</body>`. Copy both from `template.html` in this skill's base directory with Bash (for example `sed -n`), not by retyping them.
4. Map the page's colours onto any of `--bg`, `--fg`, `--muted`, `--line`, `--accent`, `--soft`, `--accent-soft`, `--warn`, `--warn-soft`, `--mono` that it lacks (e.g. `--line: var(--rule)`), in both its light and dark blocks.

Below 960px the outline adds no side padding, so `main` keeps its own (the skeleton's is `32px 16px 72px`). Leave section, feature and AC ids untouched: comments are anchored to them.
