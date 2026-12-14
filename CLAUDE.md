# Conductor

Coordination platform for agentic organizations. AI agents do the work (specs, code, campaigns, wiki); humans review, approve, and steer. Pillars: Work Items + Reviews, Workflows (lifecycle statecharts + YAML automation), Agents, Knowledge Center, third-party integrations.

## Maintaining This File

Keep this file under 200 lines. Review changes to it like code. Rules for what belongs here:

- **Include**: build commands, directory layout, monorepo structure, coding conventions, team norms, pointers to deeper docs
- **Exclude**: procedural workflows, release checklists, ops runbooks → put those in `.claude/skills/` or `docs/`
- **Don't** encode enforcement rules ("never do X") here — use hooks or permission settings instead
- Any section growing past ~15 lines should move to a dedicated doc or skill with a pointer here

## Maintaining README.md

README.md is the public front door: positioning, pillar list, architecture diagram (mermaid), repo layout, quick start, doc index. Update it **in the same PR** as any change that alters one of those — a platform pillar added/removed/renamed, a new top-level package, a new execution mode, or a changed quick-start command. Everything else lives in `docs/` — link from the README, never inline. No per-feature sections; keep it readable in one sitting (~150 lines).

## Project Structure

```
conductor/
├── conductor-backend/     # Spring Boot 4.1.0, Java 21, Maven
├── conductor-frontend/    # Next.js 16, TypeScript, Tailwind, shadcn/ui
├── conductor-tools/       # @cliangdev/conductor — CLI + MCP server (single npm package)
├── conductor-creative/    # @cliangdev/creative-render — Creatives render engine (web preview + local render job)
├── conductor-worker/      # self-hosted workflow job runner (Express + Docker socket)
└── runner-image/          # container images for workflow step execution (ghcr conductor-runner)
```

## conductor-backend

Spring Boot REST API. OpenAPI-first — see [`docs/api-guidelines.md`](docs/api-guidelines.md).

```
src/main/java/com/conductor/
├── agent/         # Agents: providers (BYO keys), runs (ReAct loop), tools
├── config/        # Spring Security, GCP storage, RestTemplate
├── controller/    # Legacy /api/v1 controllers (issue vocabulary)
├── dto/           # Generated request/response DTOs
├── entity/        # JPA entities
├── exception/     # GlobalExceptionHandler, typed exceptions (RFC 7807)
├── integration/   # Connector framework + connectors (github, discord, gcp, ...)
├── internal/      # /internal/v1 controllers (run-token auth, not JWT)
├── knowledge/     # Knowledge Center: sources, pages, librarian dispatch
├── memory/        # Agent memory: extraction, consolidation, retrieval, retention
├── repository/    # Spring Data JPA repositories
├── security/      # JWT filter, API key filter, Firebase token verification
├── service/       # Business logic
├── v2/            # Current Work Item API surface
└── workflow/      # Execution engine, step executors, YAML model, lifecycle statecharts

src/main/resources/
├── openapi.yaml               # External /api/v1 (legacy issue vocabulary)
├── openapi-v2.yaml            # External v2 Work Item surface
├── openapi-internal.yaml      # Internal /internal/v1
└── db/migration/V*.sql        # Flyway migrations (PostgreSQL)
```

**Auth**: Firebase (Google or email/password; email must be verified) → app JWT (kept by the frontend in `localStorage` plus a JS-set cookie, see `AuthContext.tsx`). API key auth also supported for CLI.

**Key env vars**: `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_KEY`, `JWT_SECRET`, `DATABASE_URL`, `RESEND_API_KEY`, `GCP_STORAGE_BUCKET_NAME`, `GCP_SERVICE_ACCOUNT_KEY`, `FRONTEND_URL`. `GCP_CLOUDRUN_PROJECT_ID`/`GCP_CLOUDRUN_REGION`/`GCP_CLOUDRUN_CLAUDE_JOB_NAME` configure the builtin `claude-code` Cloud Run target — optional once a project designates its own runtime target (Settings → AI Providers → Runtime), see [`docs/workflows.md`](docs/workflows.md#cloud-run).

**Run**: `mvn spring-boot:run` · **Test**: `mvn test`

## conductor-frontend

Next.js 16 App Router. Auth via `AuthContext` (Firebase JS SDK + app JWT). Project scope via `ProjectContext`.

```
src/
├── app/
│   ├── app/projects/[projectId]/
│   │   ├── [area]/[noun]/     # Work Item list, workflow-scoped (e.g. engineering/issues)
│   │   │   └── [displayId]/   # Work Item detail: doc viewer + comments + review panel
│   │   ├── workflows/         # Automation (YAML) list/editor + lifecycle/ statechart editors
│   │   ├── agents/            # Agent list, creation, settings
│   │   ├── knowledge/         # Wiki pages + ingestion sources, Ask chat, memory/ (agent memory)
│   │   ├── integrations/      # Connector catalog + connections
│   │   ├── docs/              # Project docs (folders, versions)
│   │   └── settings/          # general, members, api-keys, cli, notifications, secrets
│   ├── invites/[token]/accept/
│   └── login/
├── components/      # per-domain groups: agents, comments, docs, integrations, issues,
│                    # knowledge, layout, markdown, members, reviews, workflow, workitems, ui
│   └── ui/          # shadcn/ui primitives (Badge, Button, Avatar, etc.)
├── contexts/        # AuthContext, ProjectContext
└── lib/api.ts       # apiGet / apiPost / apiPatch / apiDelete helpers
```

**Key env vars**: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_FIREBASE_*`

**Run**: `npm run dev` · **Test**: `npx vitest` · **UI checks** (visual + a11y, Docker): `scripts/pw-docker.sh --project=visual` — see `conductor-frontend/README.md`

## conductor-tools

`@cliangdev/conductor` — single npm package combining the CLI and MCP server.

```
src/
├── commands/    # CLI commands: mcp, start, stop, status, dashboard, login, logout, init, config, doctor, lint
├── daemon/      # workflow runner (self-hosted jobs, web renders) + queued MCP call replay
├── lib/         # API client, config loader
└── mcp/         # MCP server (stdio): work items, documents, project docs, workflows, comments, integrations
```

Documents live only in Conductor; nothing syncs to local files. Queued MCP calls: `~/.conductor/sync-queue.json`.

**Build**: `npm run build` · **Test**: `npx vitest` · **Config**: `~/.conductor/config.json`

**Releasing**: Bump version on your branch (`cd conductor-tools && npm version <patch|minor|major> --no-git-tag-version`), then PR + merge. CI (`release-cli.yml`) auto-publishes to npm on merge when `package.json` changes. See `.github/workflows/release-cli.yml` for the full flow and recovery cases.

## Data Model (key tables)

A **`project` is the single top-level "Workspace"** — "Workspace" is the user-facing name; the table/entity/route stay `project(s)` internally. Membership in `project_members` is the *only* access gate (always check via `ProjectSecurityService`). There is intentionally no org/team layer above projects.

`users` → `project_members` (roles set: ADMIN/CREATOR/REVIEWER — shown as Admin/Editor/Reviewer; ADMIN implies the others) → `projects`  
`work_items` → `documents` (GCP-backed, signed URLs); status/type are Workflow-defined strings, not enums  
`work_items.parent_work_item_id` (PRD → `TASK` children, recursive) + `work_item_dependencies` (BLOCKS/DISCOVERED_FROM), `work_item_criteria`, `work_item_agent_sessions`, `milestones`; blocked/ready/stale/progress are derived on read — see [`docs/prd-tracking.md`](docs/prd-tracking.md)  
`work_item_reviewers` → `reviews` (APPROVED/CHANGES_REQUESTED/COMMENTED)  
`comments` + `comment_replies` (quote, line or whole-document anchors; one table for Work Item documents and project docs, written by people and agents), see [`docs/comments.md`](docs/comments.md)  
`comment_agent_requests` (an `@agent` mention asking an addressable agent to revise the document; status derived from its workflow run), see [`docs/comments.md`](docs/comments.md#agent-in-a-thread)  
`project_settings` (Discord webhook URL)  
`invites`, `api_keys`  
`workflow_definitions` → `workflow_definition_versions` (immutable published snapshots) → `workflow_runs`/`workflow_job_runs`/`workflow_step_runs`; plus `workflow_secrets`, `workflow_artifacts`, `runtime_targets` (BYO Cloud Run)  
`connections` (connector framework) + `webhook_event` (inbound) + `action_invocation` (outbound idempotency/retry)  
`connector_feed` (scheduled per-connection pull binding, declared via a connector's `ingest[]`) → `connector_feed_digest` (per-period change report); `disposition_policy` (routes a signal type to a handling lane) — see [`docs/knowledge.md`](docs/knowledge.md#metrics-digests)  
`agents` → `agent_runs` (ReAct transcripts); `provider_credentials` (BYO model keys, KMS envelope); `config.addressable` opts an agent into direct conversation  
`conversations` → `conversation_messages` (USER/ASSISTANT turns) — multi-turn chat with an addressable agent over the REST API or Discord's `/ask`, see [`docs/conversations.md`](docs/conversations.md)  
`agent_memories` — durable facts/decisions/preferences/events an agent accumulates across conversations, bi-temporal (`valid_from`/`valid_to`/`superseded_by`), see [`docs/memory.md`](docs/memory.md)  
`knowledge_sources` → `knowledge_pages`/`knowledge_page_revisions` (+ links) — agent-maintained wiki, see [`docs/knowledge.md`](docs/knowledge.md)  
`channel_metric_daily` (per-day connector metrics, read only through `MetricCatalog`) + `marketing_platform_read` (append-only verification ledger reads), `marketing_benchmark`, `tracked_link`, `marketing_budget`/`marketing_stop_rule`, `marketing_alert_state`, `marketing_switchback_test`, growth signals and AI-visibility tables — see [`docs/marketing-report.md`](docs/marketing-report.md)

**Future eng/marketing grouping** should use **labels + saved views** (or a nullable `group` tag on `project_members`), *not* a nested container above projects — that two-level org→project model was deliberately removed for simplicity.

## Claude Integration (.claude/)

`.claude/` at the repo root provides skills and agents for Claude Code users:

- `commands/conductor/` — the `/conductor:*` slash commands: `prd` (hands off to the `conductor-prd` skill), `breakdown`, `implement`, `fix`, `comments`, `knowledge`, `workflow`, `marketing` (routes to the `conductor-marketing-create`/`-publish`/`-report` skills) (installed via `conductor init`)
- `skills/` — `conductor-prd` (the PRD flow, its `template.html` skeleton and `references/`), `conductor-test-plan` (the feature test plan breakdown writes and implement runs), `conductor-marketing-create` (router + `references/direct.md`, `team-run.md`), `conductor-marketing-publish`, `conductor-marketing-report`
- `agents/` — subagents: `conductor-coder`, `conductor-researcher`, `conductor-critic` (scope, coverage and slicing check before breakdown), `conductor-verifier` (per-task criteria evidence), `conductor-reviewer` (read-only spec/standards/security review before each merge and the PR), and the marketing team (`conductor-marketing-strategist`, `-ideator`, `-creative-director`, `-scriptwriter`, `-art-director`)

Source of truth for these assets is `conductor-tools/assets/claude/` — edit there, not in `.claude/` directly.

## CI / Deployment

**PR deployments** — add a label to deploy to Cloud Run:
- `deploy-backend` → deploys `conductor-backend`
- `deploy-frontend` → deploys `conductor-frontend`

To redeploy after new commits: remove then re-add the label. Each run posts deploy status as a PR comment.

**CLI release** — handled automatically by `release-cli.yml` on merge (see conductor-tools section).

## Logs

Use `scripts/logs.sh` (requires `CONDUCTOR_GCP_PROJECT` env var):

```bash
export CONDUCTOR_GCP_PROJECT=<project>
./scripts/logs.sh                        # backend, last 50 lines
./scripts/logs.sh frontend --since 1h   # frontend, last 1 hour
```

See `scripts/gcloud-alias-example.sh` for a persistent shell alias.

## Key Docs

- [`docs/work-item-documents.md`](docs/work-item-documents.md) — Work Item documents: storage model, `read_document`/`write_document`/`edit_document`, base hashes, every error code and its fix, idempotency, read cap, when to run `init`/`start`.
- [`docs/api-guidelines.md`](docs/api-guidelines.md) — OpenAPI-first workflow, external vs internal API split, REST conventions. **Read before creating or updating any API.**
- [`docs/workflows.md`](docs/workflows.md) — Workflow YAML format, trigger types, step types, execution modes, self-hosted runner setup.
- [`docs/knowledge.md`](docs/knowledge.md) — Knowledge Center: ingestion envelope, wiki page model, librarian workflows.
- [`docs/conversations.md`](docs/conversations.md) — Conversations & the CEO agent: addressable agents, the conversation REST API, Discord `/ask` setup.
- [`docs/memory.md`](docs/memory.md) — Agent memory: dual-phase extraction/consolidation write path, retrieval scoring, bi-temporal lifecycle, memory-vs-knowledge promotion.
- [`docs/ai-providers.md`](docs/ai-providers.md) — AI Providers: BYO-key model, registered providers, connection states, model discovery, extending with a new provider.
- [`docs/publishing.md`](docs/publishing.md) — Publishing pipeline: the approval gate's rules, publish targets and lanes (including the MANUAL lane for projects with no integration), outcomes and retries.
- [`docs/creatives.md`](docs/creatives.md) — Brand Kits, Creatives and the validator; rendering (local via MCP/CLI, or a self-hosted Workflow — never a backend job); the placement → target mapping "Use in Post" attaches by.
- [`docs/creatives-guide.md`](docs/creatives-guide.md) — Creatives how-to for marketers: Brand Kit setup, making artwork via Claude Code/Desktop or the web app, attaching it to a Post, hook experiments.
- [`docs/marketing-report.md`](docs/marketing-report.md) — The one-call marketing report (`GET /marketing/report`): sections, status bands, organic-vs-paid split, keyword outcomes, change log, and the stored industry benchmarks it compares against.
- [`docs/integrations-product-metrics.md`](docs/integrations-product-metrics.md) — The `product-metrics` connector contract (v1): what a product backend serves for the in-app channel, plus its JSON Schema.
- [`docs/comments.md`](docs/comments.md) — Unified comments: targets, kinds (QUOTE/LINE/DOCUMENT), open/resolved, user vs agent authors, @mentions, `@agent` revising the document, `/api/v2/.../comments`, expand/contract from `doc_comments`.
- [`docs/publishing-live-test.md`](docs/publishing-live-test.md) — Checklist for proving publishing against real Facebook, Instagram, TikTok, YouTube and Pinterest accounts: app setup, scopes, redirect URI, test matrix, log signatures.
- [`docs/mcp-tool-guidelines.md`](docs/mcp-tool-guidelines.md) — MCP tool design principles: context budget, action–verify pattern, dispatch–status pattern, checklist. **Read before creating or updating any MCP tool.**
- [`docs/html-documents.md`](docs/html-documents.md) — HTML Work Item documents: sandbox + CSP and its limits, comment bridge protocol, text-quote anchors and `outdated`, the `prd.html` schema-v2 contract, claude.ai artifact import, upload.
- [`docs/design-system.md`](docs/design-system.md) — Frontend design system: tokens (light + dark), typography, status ramp, required primitives, page-chrome patterns, anti-patterns. **Read before any UI work.**
- [`docs/dev-workflow.md`](docs/dev-workflow.md) — PR branch deploy/test/debug loop: deploy labels, skip-tests, live MCP testing, log access.
- [`docs/cli-assets.md`](docs/cli-assets.md) — Naming/lifecycle for CLI-distributed Claude assets, plus a domain-agnostic-guidance principle (Conductor spans engineering/marketing/knowledge, not just GitHub). **Read before adding, renaming, or editing any asset under `conductor-tools/assets/claude/`.**
- [`docs/testing-guidelines.md`](docs/testing-guidelines.md) — Backend test conventions: pick the lightest context, share one Postgres container, protect the context cache. **Read before adding a `@SpringBootTest`/Testcontainers test.**
- [`docs/performance.md`](docs/performance.md) — Request/page timing: `http_request`/`slow_request` logs, Server-Timing, frontend telemetry, `scripts/perf-report.sh`.
- [`docs/prd-tracking.md`](docs/prd-tracking.md) — PRD → delivery tracking: TASK children, dependencies, criteria, milestones, appetite, derived signals (blocked/ready/stale/needs-input), the ready queue, task list rule.
