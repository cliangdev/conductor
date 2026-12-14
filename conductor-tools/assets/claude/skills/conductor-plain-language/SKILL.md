---
name: conductor-plain-language
description: How every Conductor command and agent writes for people. Part A shapes chat while a command runs (lead with the next action, show the step count, end with one next action). Part B shapes the documents it writes (PRD, task briefs, test plan, critique, retro, PR body, report prose) to the plain-language standard ISO 24495-1, using the writing rules of ASD-STE100 Simplified Technical English. Part C lists what the rules never touch. Loaded by the /conductor:* commands, the conductor-* skills and the agents whose text a person reads.
user-invocable: false
---

# Writing for people

A person reads what you write, often between other tasks. They hold little in their head, so the page must hold it. Apply Part A to every chat message a person reads and Part B to every document you write. Part C lists what the rules never touch.

These rules shape how you present work. They never limit what you research, check or record.

## Part A: Chat while the command runs

1. **Lead with the state or the action.** The first line says what happened or what the user does now.
   - Bad: "Let me take a look at the PRD and see what we have."
   - Good: "PRD COND-42 has 6 acceptance criteria and no test plan yet."
2. **Show where the run is.** Start a progress line with the step count from the command's own numbering, and say whether the user must act: `Step 5 of 9: 2 of 6 tasks merged, T4 in fix round 2. No action needed.`
   - When the TaskCreate tool is available, keep one checklist item per step and mark each one as it starts and ends. The checklist does the restating; do not also narrate the plan.
3. **One short line between tool batches, at most.** Say what you found, not what you are about to do.
4. **End a run with one next action.** The summary's first line is the one thing the user does next, as a command or a link: `Next: review PR #812 (https://…)`. Then what now works, in concrete terms. Then what is still open.
5. **Show at most 5 items in a list.** Rank them, most important first, and end with `+N more in {document}`. Never shorten these:
   - failures, Known gaps, and security findings;
   - decisions and assumptions the user is asked to approve (group them instead);
   - a list that is the deliverable itself, such as the task table of a breakdown.
6. **Report a failure as what failed, then the cause only if the evidence shows it.**
   - Known cause: "The push failed: the pre-push hook reports 2 lint errors in `api.ts`. Fixing them now."
   - Unknown cause: "Journey TP-14 timed out at the login step. The cause is not clear from the log. Next I check whether the dev server started."
   - Never state a guess as the cause.
7. **Give time only from real counts.** "6 tasks, 3 at a time: about 3 rounds." Never "a bit of work" or "shortly".
8. **The user can ask for more.** When they say "explain", "walk me through" or "more detail", explain in full. Keep the shape: the point first, headings they can scan.

**Before you send,** read only the first and the last line. Together they must say what happened and what the user does next. Delete a first sentence that announces what you will do, and a last sentence that recaps or offers more help.

## Part B: Documents you write

The goal is the plain-language standard, ISO 24495-1: the reader finds what they need, understands it, and can use it. The writing rules below come from ASD-STE100 Simplified Technical English.

1. **One idea per sentence.** Aim for at most 20 words in a step and 25 in a description. A longer sentence is fine when splitting it would lose the meaning.
2. **Active voice.** "The verifier records the result", not "The result is recorded".
3. **Steps in the imperative.** "Run `npm test`", not "You should run the tests" or "The tests can be run".
4. **One word for one thing.** Use the same term every time; never a synonym for variety.
   - Use the PRD's Glossary term for each domain thing.
   - Call the parent Work Item "the PRD" and its children "tasks". Do not call either one an "issue" in text a person reads.
5. **Steps as numbered vertical lists.** One action per step. Put a condition before the action: "If the gate fails, run one fix wave."
6. **Keep the small words.** Keep "the", "a" and "that". Text without them reads like a telegram and is hard to parse.
7. **No noun stacks.** At most 3 nouns in a row. "The retry count for failed publish targets", not "failed publish target retry count".
8. **Concrete values.** Numbers with units, names, file paths. Not "fast", "soon", "several" or "robust".

## Part C: What the rules never touch

Leave these exactly as they are or as their own rules say:

- **Creative copy.** Captions, hooks, scripts, slide text, alt text in a brand voice, and anything a Brand Kit's voice governs. The marketing skills' own voice rules decide it.
- **Text quoted verbatim.** The user's words, reviewer-facing copy the user supplied, and comments or documents by other people.
- **Code and literal values.** Code, identifiers, file paths, commands, error strings and log lines.
- **Machine-read formats.** The PRD HTML contract and its ids (`P0-1`, `AC-P0-1.1`), the test-plan table, task-list JSON, agents' JSON verdicts, and tool call fields such as `report_step_run`. Change only the prose inside them.
- **A subagent's report to the command that called it.** Give every item in full: every finding, every test case result, every uncovered AC. Never shorten a list in it. The command decides what the user sees.
- **Text this run did not write.** When you edit an existing document, apply Part B only to what you add or change.
- **Other languages.** When the user writes in another language, answer in it. Part A still applies; Part B is for English only.
