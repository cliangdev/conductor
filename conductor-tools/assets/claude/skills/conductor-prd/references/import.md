# Import route

`/conductor:prd import <claude.ai artifact URL or .html path>` brings an existing HTML page into Conductor as a PRD. It uses your Claude Code access to the artifact, because Conductor's backend cannot fetch private claude.ai pages.

1. **Read the page.**
   - A `.html` / `.htm` path: Read the file.
   - A claude.ai artifact URL (`claude.ai/artifact/{id}` or `claude.ai/code/artifact/{id}`): call the Artifact tool with `action: "read"` and the URL.
     - If the result is only a summary because the artifact belongs to someone else, **stop**. Say the full page is only readable for artifacts the user owns, and ask them to download the `.html` file and re-run `/conductor:prd import <path>`.
     - If the result lists declared runtime capabilities (live data, shared state, Claude calls), warn the user. Conductor renders pages in a sandbox that blocks `fetch`/XHR and popups and has no `window.claude`, so those parts will not work there.
     - For the user's own artifact, the result names a saved file that holds the full page: Read that file.
2. **Check whether it already meets the HTML PRD contract**: the `conductor:doc-type` = `prd` meta tag plus `data-prd-section` and `data-ac` markers (Grep the content).
   - **Meets it**: keep the page verbatim; step 3 saves it and sets `conductor:issue-id`. Run the self-check in SKILL.md and report any failures rather than rewriting the page.
     - One exception: if the page has no `nav[data-prd-toc]`, ask (AskUserQuestion) whether to add the contents outline. On yes, apply the contents upgrade below.
   - **Does not meet it**: ask with AskUserQuestion:
     - **Convert to Conductor PRD (keeps content and styling, adds the structure)** (Recommended): restructure the page into the sections, feature articles and `data-ac` criteria. Keep the author's wording, CSS and layout. Apply the contents upgrade below in place of any section index the page had.
       - Don't invent content. Put real source material in each section, write "None" where the page has nothing, and draft any missing P0 fields from the page's own content, flagging them in Decisions as "Assumed".
       - Build the restructured text now but save it in step 3; run SKILL.md Phase 5 on the saved PRD.
     - **Attach as-is as a supporting document**
     - **Cancel**: stop.
   - **Attach as-is**:
     1. Ask (AskUserQuestion) which Work Item to attach it to: an existing one (`list_work_items`) or a new one (SKILL.md Phase 1, steps 1-2).
     2. `write_document` with a descriptive `.html` filename that is not `prd.html`, saving the page verbatim: `path` when the file is inside the linked repo, otherwise its text, unchanged, as `content`.
     3. Confirm. No status transition.
3. **Save the PRD** (it met the contract, or was converted):
   1. SKILL.md Phase 1, steps 1-2. The title comes from `<title>` or the `<h1>`.
   2. `write_document({issueId, filename: "prd.html", ...})`, saving exactly the text you intend:
      - **A page kept as it is** (it met the contract): `path` with the `.html` path when the file is inside the linked repo; otherwise its text, unchanged, as `content` (an artifact's saved file usually lies outside the repo).
      - **A converted page**: the full restructured text as `content`, never `path`: the file on disk is still the unconverted source. Before saving, put the new Work Item's id (from step 3.1) into the text's `conductor:issue-id` meta, adding the tag if absent, and apply the contents upgrade to the text.
      Keep the returned `contentHash`.
   3. For a page kept as it is, make the changes below with `edit_document`, as SKILL.md's Ground rules describe: set `conductor:issue-id` (adding the meta tag if absent) and, if you were asked to, apply the contents upgrade. A converted page already carries both from step 3.2, so skip this.
   4. SKILL.md Phase 6.

**Contents upgrade** (adding the outline to an existing `prd.html`, imported or older):
1. Replace the page's own section index (a `<nav>` of section links, if any) with the skeleton's `<nav class="toc" data-prd-toc data-conductor-skip aria-label="Contents">`.
2. Wrap that nav and `<main>` in `<div class="shell">`. If the page already has a two-column wrapper, drop its grid and sticky-nav rules.
3. Append the `/* contents */` CSS after the page's own rules, and the contents `<script>` before `</body>`. Copy both exactly from `template.html` in this skill's base directory (Read it), never retype them. In a converted page, put them into the text before saving. In a page already saved, each goes in as one `edit_document` edit: anchor the CSS on `</style>`, and the script on `</body>`.
4. Map the page's colours onto any of `--bg`, `--fg`, `--muted`, `--line`, `--accent`, `--soft`, `--accent-soft`, `--warn`, `--warn-soft`, `--mono` that it lacks (e.g. `--line: var(--rule)`), in both its light and dark blocks.

Below 960px the outline adds no side padding, so `main` keeps its own (the skeleton's is `32px 16px 72px`). Leave section, feature and AC ids untouched: comments are anchored to them.
