# conductor-frontend

Next.js 15 web app for Conductor. App Router, TypeScript, Tailwind CSS, shadcn/ui primitives. Authenticates via Firebase Google OAuth and a backend-issued JWT stored in an HTTP-only cookie.

## Stack

- Next.js 15 (App Router), React 19, TypeScript
- Tailwind CSS + shadcn/ui + `@radix-ui` primitives
- Firebase JS SDK for Google OAuth
- `react-markdown` + `remark-gfm` + `rehype-highlight` + `mermaid` for PRD rendering
- Monaco editor for code blocks
- `@xyflow/react` + `dagre` for workflow DAG visualization
- Vitest (unit) + Playwright (E2E)

## Prerequisites

- Node.js 20+
- The Conductor backend running locally (typically via `make dev` at the repo root)

## Environment

Copy `.env.local.example` to `.env.local` and fill in:

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_API_URL` | Backend base URL (e.g. `http://localhost:8080`) |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Firebase Web API key |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Firebase auth domain |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Firebase project ID |

## Run locally

```bash
npm install
npm run dev
```

Open <http://localhost:3000>.

## Tests

```bash
# Unit + component tests (Vitest + Testing Library + jsdom)
npm test

# E2E tests (Playwright) — run from the repo root, requires the full stack via `make dev`
cd .. && make e2e
```

## UI quality checks

Browser-level checks that Vitest/jsdom cannot do (CSS, layout, dark mode, accessibility). The API is mocked in the browser, so no backend is needed. CI job `visual-a11y` runs both and a failure blocks the PR.

```bash
# Run in the pinned Playwright Linux image (same rendering as CI). Builds and serves the app for you.
scripts/pw-docker.sh --project=visual                      # pixel diff vs committed baselines
scripts/pw-docker.sh --project=a11y                        # axe-core, WCAG 2.0/2.1/2.2 A and AA
scripts/pw-docker.sh --project=visual --update-snapshots   # accept an intended visual change
```

- Baselines are Linux only (`tests/e2e/__screenshots__/linux`). Never commit macOS or locally rendered ones. After `--update-snapshots`, commit the PNGs and call the change out in the PR as an intended visual change.
- Pages come from `tests/e2e/pages.ts`. Scan each dialog while it is open (axe skips hidden regions).
- `KNOWN_VIOLATIONS` in `tests/e2e/a11y.ts` lists pre-existing violations per page, each with the exact element selectors axe printed and a reason. Matching is per element: a new element breaking an allowlisted rule still fails, and an entry whose element is fixed fails as stale until you remove it. Never add an entry to make a new violation pass; fix the UI.
- `visual` baselines exist only for Linux. Run visual checks through `scripts/pw-docker.sh`, not plain `npx playwright test` on a Mac (`make e2e` runs only the `e2e` project).
- The Docker image tag in `scripts/pw-docker.sh` and `.github/workflows/frontend-ci.yml` must match the `@playwright/test` version. Upgrade them together and regenerate the baselines.
- Failed runs keep a trace (`npx playwright show-trace test-results/<test>/trace.zip`).

## Lint

```bash
npm run lint
```

## Project layout

```
src/
├── app/
│   ├── app/projects/[projectId]/
│   │   ├── issues/              Issue list
│   │   │   └── [issueId]/       Issue detail: PRD viewer + comments + reviews
│   │   └── members/             Member management
│   ├── invites/[token]/accept/  Invite acceptance flow
│   └── login/                   Firebase OAuth login
├── components/
│   ├── comments/                CommentableDocument, CommentThread, NewCommentForm
│   ├── issues/                  StatusDropdown and issue-list widgets
│   ├── markdown/                MarkdownRenderer
│   ├── members/                 MemberRow
│   ├── reviews/                 ReviewSubmissionForm, ReviewersSummaryPanel
│   └── ui/                      shadcn/ui primitives
├── contexts/                    AuthContext (Firebase + JWT), ProjectContext
└── lib/api.ts                   apiGet / apiPost / apiPatch / apiDelete helpers
```

## Deployment

Deploys to Google Cloud Run via `.github/workflows/frontend-cd.yml`. Firebase public config values are injected at container build time as Docker build args; runtime config is minimal.

## Further reading

- [Root README](../README.md) — architecture overview
- [CLAUDE.md](../CLAUDE.md) — repo-wide conventions
- [CONTRIBUTING.md](../CONTRIBUTING.md) — how to propose changes
