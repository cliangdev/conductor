# Conductor

**Coordination platform for agentic organizations — AI agents do the work, humans review, approve, and steer.**

[![npm](https://img.shields.io/npm/v/@cliangdev/conductor)](https://www.npmjs.com/package/@cliangdev/conductor)

## What is Conductor?

Conductor is the coordination layer for an agentic organization: AI agents do the work — author specs, write code, run automations, maintain the knowledge base — and humans review, approve, and steer. The platform combines work items with review gates, lifecycle + automation workflows, named agents, a Knowledge Center, and third-party integrations.

This package is the local toolkit: a CLI for auth, setup and the workflow runner, plus an MCP server that gives Claude Code (or any MCP client) full access to the platform.

## How it works

```
1. Write a PRD     →   /conductor:prd in Claude Code
2. Team reviews    →   Conductor web app — comment, approve, request changes
3. Implement       →   /conductor:implement in Claude Code
4. PR opens        →   Claude commits, pushes, and creates the pull request
5. Fix & iterate   →   /conductor:fix — address review feedback on the open PR
6. Merge           →   Work item closes automatically
```

Agents do the execution. Humans set the intent and sign off.

## Quick Start

```bash
# Install
npm install -g @cliangdev/conductor

# Authenticate (opens browser for Google sign-in)
conductor login

# Connect to a project and configure Claude Code integration
conductor init
```

Then open Claude Code in your project and run `/conductor:prd` to create your first PRD.

## Claude Code Commands

| Command | What it does |
|---------|-------------|
| `/conductor:prd` | Writes a PRD: researches the codebase first, then interviews you with multiple-choice questions (each with a recommended answer) until every decision is made, and keeps the PRD in Conductor from the first minute |
| `/conductor:breakdown` | Turns an approved PRD into vertical-slice tasks, each demoable alone, with a brief a coder can work from and criteria tied to the PRD's acceptance criteria, plus the feature's test plan: new behaviour at every layer, what the change could break, and end-to-end journeys |
| `/conductor:implement` | Takes a broken-down PRD to a reviewed PR — one worktree per coder, a fresh-eyes reviewer and capped fix loop per task, the test plan run case by case (including end-to-end journeys on the running app), a whole-branch review and the repo's local gate before the PR |
| `/conductor:fix` | Fixes bugs and review feedback on an open PR — structured intake, investigation, build validation, and push |
| `/conductor:comments` | Works through the open comment threads on a document — edits it once, replies on every thread, resolves only on request |
| `/conductor:workflow` | Designs and creates a Conductor workflow — YAML automation or lifecycle statechart — via guided discovery |

These commands are installed automatically when you run `conductor init` (project-level) or during global install (user-level, to `~/.claude/`).

## CLI Commands

| Command | Description |
|---------|-------------|
| `conductor login` | Authenticate via browser (Google OAuth) |
| `conductor logout` | Clear stored credentials |
| `conductor init` | Connect to a project and set up Claude Code MCP integration |
| `conductor start` | Optional. Start the background runner for self-hosted workflow jobs and web renders |
| `conductor stop` | Stop the background runner |
| `conductor status` | Show runner status and the offline queue |
| `conductor doctor` | Check config, API connectivity, and Claude Code integration |
| `conductor upgrade` | Update the CLI to the latest version (`npm i -g @cliangdev/conductor@latest`) |
| `conductor config show` | Print current config (API key redacted) |
| `conductor config set-url <url>` | Hot-swap API URL without re-auth |
| `conductor dashboard` | Live terminal view of the runner, offline queue, and active workflow runs |
| `conductor lint [issueId] [--file path]` | Lint a Work Item's PRD and tasks from Conductor, or a local file offline |
| `conductor mcp` | Run the MCP server (stdio) — wired into Claude Code by `conductor init` |

### Update notice

The CLI checks npm for a newer release at most once every 24 hours (cached in `~/.conductor/update-check.json`, 1.5s timeout, silent when offline).

- **Terminal:** after a command, a one-line notice goes to stderr, only when stderr is a TTY and never for `--json` output or `conductor mcp`.
- **Claude Code:** `conductor mcp` appends a "Note for the user" text block to the first successful tool result after the check finishes, once per server process, so the agent can tell you.
- **`conductor doctor`:** a `cli-version` check does a fresh lookup (warns with the command when outdated; skipped when the registry is unreachable).
- **`conductor upgrade`:** runs the npm install. Installed Claude commands/skills refresh automatically the next time Claude Code starts `conductor mcp`; run `conductor init` only to re-link a project.

Opt out with `CONDUCTOR_NO_UPDATE_CHECK=1`, `NO_UPDATE_NOTIFIER=1`, or `CI=true` (doctor still checks when you run it).

## MCP Tools

Once `conductor init` runs, Claude Code gets access to 41 tools via the Conductor MCP server, grouped by area:

| Area | Tools |
|------|-------|
| Work items | `create_work_item`, `update_work_item`, `get_work_item`, `list_work_items`, `set_work_item_status`, `get_available_transitions`, `transition_work_item`, `record_asset` |
| Documents | `read_document` (content + `contentHash`), `write_document` (headless upsert; optional `baseContentHash` refuses a stale write), `edit_document` (small change, with idempotency key), `delete_document`, `rename_document`, `scaffold_document` (deprecated: only creates an empty document) |
| Tasks | `set_work_item_tasks`, `get_work_item_tasks` |
| Comments | `list_comments`, `add_comment`, `respond_to_comment` — one set for Work Item documents and project docs |
| Workflows | `list_workflows`, `create_workflow`, `get_workflow`, `update_workflow`, `publish_workflow`, `delete_workflow`, `dispatch_workflow`, `cancel_workflow_run`, `get_workflow_run`, `list_workflow_runs`, `list_workflow_secrets`, `get_workflow_step_schema`, `report_step_run` |
| Integrations & discovery | `list_integration_tools`, `list_connector_catalog`, `list_agents`, `create_agent`, `update_agent`, `delete_agent`, `list_skills`, `register_skill` |
| Knowledge | `submit_knowledge_source`, `read_knowledge_sources`, `search_knowledge`, `read_knowledge_pages`, `write_knowledge_pages`, `list_knowledge_domains`, `suggest_knowledge_domain` |

Tool descriptions embed the usage contract (discover-then-create, action–verify) — see [docs/mcp-tool-guidelines.md](../docs/mcp-tool-guidelines.md).

## Credits

The `/conductor:prd` interview, the PRD's security, testing and risk sections, its document and diagram style, `/conductor:breakdown`'s slicing and task briefs, and `/conductor:implement`'s worktrees, reviewer and fix loop adapt ideas from these MIT- and Apache-2.0-licensed projects (paraphrased, not copied):

- [mattpocock/skills](https://github.com/mattpocock/skills) (MIT): `grilling` decision-frontier interviews, `domain-modeling`, `to-spec` testing decisions, `to-tickets` vertical slices, the `AGENT-BRIEF` task brief, `implement-spec` worktrees, two-axis `code-review`, `tdd`, `retro` and the `pr` door/blast-radius fields
- [obra/superpowers](https://github.com/obra/superpowers) (MIT): brainstorming's fresh-eyes builder check, the code-reviewer prompt, receiving-code-review, the capped fix loop and systematic-debugging's three-strikes rule
- [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) (MIT): the reuse ladder, `shortcut:` markers and the concrete-case rule for review findings
- [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill) (MIT): the boundary-and-result threat template and the confirmed / needs-validation / rejected review verdicts
- [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0): document craft rules and the design-language capture
- [Nutlope/hallmark](https://github.com/Nutlope/hallmark) (MIT): dark-mode parity and never-ship rules
- [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT): inline SVG diagram rules

## Links

- **GitHub**: [github.com/cliangdev/conductor](https://github.com/cliangdev/conductor)
- **Web app**: [conductor-frontend-199707291514.us-central1.run.app](https://conductor-frontend-199707291514.us-central1.run.app)

---

## For Contributors & Local Development

### Local dev setup

The local stack runs at `http://localhost:8090` (backend) and `http://localhost:3000` (frontend) with email/password auth — no Firebase required.

```bash
# First-time login against local stack
CONDUCTOR_API_URL=http://localhost:8090 conductor login --local
# Default credentials: dev@example.com / conductor

# Verify
conductor config show
conductor doctor
```

Switching between local and prod:

```bash
conductor config set-url http://localhost:8090   # local
conductor config set-url <prod-url>              # prod
```

### Build from source

```bash
cd conductor-tools
npm install
npm run build
npm link          # makes `conductor` available globally
```

### Configuration

`~/.conductor/config.json`:

```json
{
  "apiUrl": "https://...",
  "apiKey": "...",
  "email": "user@example.com",
  "projectId": "...",
  "localPath": "/path/to/project"
}
```

Override the API URL: `CONDUCTOR_API_URL=http://localhost:8090 conductor login --local`

### Testing

See [TESTING.md](./TESTING.md) for the end-to-end test procedure for CLI and MCP against prod.
