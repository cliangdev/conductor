---
name: conductor-test-plan
description: Writes and runs a feature's test plan (test-plan.md on the PRD), one table row per test case across every layer the feature touches (backend, database, UI, jobs, integrations, end to end). It covers the new behaviour, at every layer each acceptance criterion crosses, and the existing features the change can break. /conductor:breakdown writes it, assigning every case to a task; /conductor:implement runs it and records results. Use it on its own to write a test plan for an existing PRD.
user-invocable: true
allowed-tools: mcp__conductor__*, Read, Write, Edit, Glob, Grep, Bash
---

# Conductor test plan

A feature's test plan is one document, `test-plan.md`, on the PRD. It lists every test case the feature needs:
- the **new behaviour**, at every layer each acceptance criterion crosses;
- the **existing behaviour** the change can break (regression);
- the **user journeys** end to end on the running app;
- anything **non-functional** that applies.

Each case says how it is run and which task owns it, and records its result as implement runs it.

## Format

```markdown
# Test plan: {PRD title}

{displayId} · PRD: prd.html · Updated {YYYY-MM-DD}

## How tests run here

| Layer | Framework | Narrow command | Tests live in |
|---|---|---|---|
| Backend API | JUnit + Testcontainers | `mvn -q -Dtest={Class} test` | `app/src/test/java/` |
| UI (mobile) | Jest + React Native Testing Library | `npx jest {file}` | `src/**/__tests__/` |
| End to end | Maestro, on the local stack from CLAUDE.md | `maestro test {flow}` | `e2e/` |

Gaps: {a layer this feature touches with no test framework, and the fallback; or "none"}

## Surfaces touched

| Surface | Layer | Change | Tasks |
|---|---|---|---|
| `POST /api/recipes/import` | Backend API | new | T2 |
| `recipes` table | Database | new column `source_url` | T1 |
| Recipe detail screen | UI (mobile) | changed | T2, T3 |

## New behaviour

| ID | Layer | Kind | Case | Covers | How | Task | Result |
|---|---|---|---|---|---|---|---|
| TP-1 | Backend API | Happy | A valid URL returns 201 and the parsed recipe | AC-P0-1.1 | `mvn -q -Dtest=RecipeImportIT test` | T2 | — |
| TP-2 | UI (mobile) | Happy | Pasting a URL shows the imported recipe | AC-P0-1.1 | `npx jest RecipeImport.test.tsx` | T2 | — |
| TP-3 | UI (mobile) | State | Loading spinner, then the error message with Retry when the import fails | AC-P0-1.2 | `npx jest RecipeImportErrors.test.tsx` | T4 | — |
| TP-4 | Backend API | Security | User A gets 404 importing into user B's cookbook | AC-P0-2.1 | `mvn -q -Dtest=RecipeImportAccessIT test` | T5 | — |

## Regression

| ID | Layer | Kind | Case | Covers | How | Task | Result |
|---|---|---|---|---|---|---|---|
| TP-10 | Backend API | Existing test | Recipe search still finds recipes (shares `RecipeRepository`) | Recipe search | existing `RecipeSearchIT` | T1 | — |
| TP-11 | UI (mobile) | New characterization test | The detail screen still renders recipes with no source URL | Recipe detail | new test before the change: `RecipeDetail.test.tsx` | T2 | — |
| TP-12 | Backend API | Intended change | `GET /api/recipes/{id}` now includes `sourceUrl`; the old exact-shape assertion is updated | AC-P0-1.3 | update `RecipeControllerTest` | T2 | — |

## End-to-end journeys

| ID | Layer | Kind | Case | Covers | How | Task | Result |
|---|---|---|---|---|---|---|---|
| TP-20 | End to end | Journey | Paste a URL, see the recipe, edit it, re-import keeps the edit | P0-1 | `maestro test e2e/import.yaml` on the local stack | branch | — |

## Non-functional

| ID | Layer | Kind | Case | Covers | How | Task | Result |
|---|---|---|---|---|---|---|---|
| TP-30 | Database | Migration | The migration adds `source_url` to 100k existing rows without locking reads | P0-1 | migration test on seeded data | T1 | — |
```

- **IDs never change.** New cases take the next free id. A case no longer needed stays, with Result `dropped: {reason}`.
- **Result** is `—` (not run yet), `pass {YYYY-MM-DD}: {command} → {one line}`, `fail: {one line}`, or `not run: {reason}`.
- **Task** is a task id from the plan (the brief's task number until the Work Items exist, then its `displayId`), or `branch` for a case run once before the PR. Journeys are always `branch`.
- **Test files.** Two tasks that can run in parallel never share a test file in How: their coders would both edit it. Give each its own file, or make one task depend on the other.
- Omit a section that has no cases; keep its heading with `None.`

## Writing the plan

Research before writing. The plan is only as good as what you find in the code.

1. **How tests run here.** For each layer the feature touches, find the test framework and its narrowest command. Look in `CLAUDE.md` (root and each package), the build files, the test config and the existing test folders.
   - For end to end, use what CLAUDE.md documents for running the app or stack and driving it: a Playwright, Cypress, Maestro or Detox suite, or a browser or simulator you can drive.
   - A layer the feature touches with no framework goes under **Gaps**, with its fallback (a manual case, or a prefactor task that adds the framework). Raise every gap with the user; never hide it.
2. **Surfaces touched.** Every surface the feature adds or changes, in every layer:
   - API endpoints and service methods;
   - tables, columns and migrations;
   - background jobs, queues and scheduled tasks;
   - screens, components and navigation, in each client (web, mobile, admin);
   - notifications, emails, analytics events, feature flags and config;
   - clients in other repositories that call a changed API, when the workspace's CLAUDE.md lists them.
3. **New behaviour.** For every acceptance criterion, write a case at **each layer it crosses**:
   - something a user sees or does → a UI case;
   - something stored or returned → a backend or database case;
   - a whole flow → also part of a journey.

   Then add the kinds that apply to each feature:
   - **Happy**: the main path.
   - **Edge**: boundaries, empty input, the largest allowed input, duplicates.
   - **Error**: invalid input, a failing dependency, a timeout, offline.
   - **State** (UI): loading, empty, error and success states.
   - **Security**: one negative case per Security & privacy row, for example "user A gets 404 for user B's recipe".
   - **Accessibility**: only where the repo already tests it.
4. **Regression.** For every surface marked *changed*, find what depends on it:
   - callers and importers of the changed code (grep the symbols);
   - consumers of a changed endpoint, event, table or config value;
   - screens that use a changed shared component;
   - clients in other repositories.

   Give each dependent the change can reach one case:
   - **Existing test**: name the test, after checking it really exercises that behaviour.
   - **New characterization test**: when nothing covers it. The owning task writes it **before** changing the code, so it passes on the old code and pins the behaviour.
   - **Intended change**: when an acceptance criterion deliberately changes behaviour an existing test asserts. Name the test and the AC that changes it. This is the only way a coder may change or remove an existing assertion.

   List only dependents the change can reach. The full suite still runs at the gate.
5. **End-to-end journeys.** One journey per P0 feature's main user flow, plus its most likely failure, driven through the UI on the running stack. Its task is always `branch`: a journey needs every task merged and the app running, so it runs once before the PR. When its How names a spec file, implement writes the missing specs then.
6. **Non-functional**, only when it applies:
   - a migration on existing data, and its rollback if the repo supports one;
   - compatibility: older clients or app versions against the new API, and older data with the new code;
   - performance at the load the PRD states.
7. **Manual cases** only when no framework or driver can do it. Say why in the How column: `manual: {steps} (no driver for the share sheet)`.
8. **Ownership.** Every case has a task or `branch`, and every task owns at least one case. A task's cases are listed in its brief's Verify section.

## Saving the plan

The plan is saved like every issue document, through the sync process:
1. `scaffold_document({issueId: <PRD id>, filename: "test-plan.md"})`. Keep `absolutePath` as `testPlanPath`. If it reports `alreadyExists`, or `read_document` finds a plan in Conductor, there is already a plan: refresh it (step 3) and edit it. Never write a fresh plan over an existing one.
2. Write the plan to `testPlanPath` with the Write tool. Later changes are Edits on that file. The sync process uploads each save.
3. If someone may have edited it in Conductor since you last read it, refresh first: `read_document({issueId, filename: "test-plan.md"})`, write that content to `testPlanPath`, then edit.

**Headless run** (no local project, so `scaffold_document` gives no usable path, as in a workflow container): there is no sync process to upload a local file. Save with `write_document({issueId, filename: "test-plan.md", content})` instead, and revise with `read_document`, then `write_document` with its `baseContentHash`.

**Adding to an existing plan** (breakdown run again with "Add missing" or "Replace"): keep every existing row and its result. New cases take the next free ids. Rows owned by a task that was cancelled get Result `dropped: task cancelled`.

## Running the plan

- Run a case's How in the worktree it belongs to, using CLAUDE.md's wrappers for heavy jobs.
- **Only the orchestrator edits `test-plan.md`.** Coders, verifiers and reviewers report results; the orchestrator writes them into the Result column.
- **When the code touches a surface the plan doesn't list**, add the surface and its cases, with new ids, before that task merges. A task's tests are not done until its cases are.
- A failing case is a failing criterion: it goes through the fix loop like any other.

## Never

- Leave an acceptance criterion without a case at every layer it crosses.
- Test only the API for a behaviour a user sees in the UI.
- Mark a case `pass` without running it.
- List the whole test suite as regression cases. List the dependents the change can reach.
