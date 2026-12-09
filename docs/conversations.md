# Conversations & the CEO Agent

A **conversation** is a multi-turn, threaded exchange between a human (or an external channel like
Discord) and one **addressable agent** — an agent that opts into being talked to directly, not just run
from a workflow step. Every project gets a self-healing default addressable agent, the **CEO agent**
(slug `ceo`): a general-purpose coordinator with read/write tools across Work Items, Workflows, Agents,
and project docs, so "ask the project something" has a sensible target even before anyone configures a
specialist. It's seeded on the `claude` provider; switch it (or any agent) to any other configured
provider from **Automation → Agents** — see [`docs/ai-providers.md`](ai-providers.md).

## Table of contents

- [Concept](#concept)
- [Addressable agents](#addressable-agents)
- [The conversation bounded context](#the-conversation-bounded-context)
- [Coordinator tools](#coordinator-tools)
- [Memory](#memory)
- [REST endpoints](#rest-endpoints)
- [Discord setup guide](#discord-setup-guide)
- [Access control](#access-control)
- [Non-goals / future seams](#non-goals--future-seams)

---

## Concept

A conversation belongs to exactly one project, one agent, and one **channel** (`api` or `discord`).
Each turn is a `ConversationMessage`: a `USER` row (whatever the human/channel sent) followed by an
`ASSISTANT` row (the agent's reply, `PENDING` while the run is still in flight, then `COMPLETED` or
`FAILED`). `ConversationService.appendUserMessage` reserves both halves of the turn atomically — the
`USER` row and the `PENDING` `ASSISTANT` placeholder — in the same locked transaction, so the very next
caller's one-turn-in-flight guard always has something to see; a placeholder inserted later,
asynchronously, would leave a window where two callers milliseconds apart both pass the guard before
either has reserved anything. `AgentConversationRunner.runNow` then drives the turn end to end: load
recent history, build a bounded window, hand it to the same `AgentExecutionService` a workflow's `agent`
step uses, and fill in the reserved placeholder with the result. A conversation is not a new execution
engine — it's a thin, stateful front end onto the agent-run machinery Conductor already has. Once a
reply persists as `COMPLETED` (never for a `FAILED` turn), `runNow` fans out to every registered
`TurnCompletionListener` — today just `MemoryExtractionService`'s fast-lane memory extraction (see
[Memory](#memory)) — each isolated in its own try/catch so a listener failure can never affect the
turn's own outcome.

```mermaid
sequenceDiagram
    participant Caller as REST caller / Discord
    participant CC as ConversationController /<br/>DiscordAppConnector
    participant CS as ConversationService
    participant Runner as AgentConversationRunner
    participant AES as AgentExecutionService

    Caller->>CC: post a message
    CC->>CS: appendUserMessage (409 if a turn is already PENDING;<br/>else reserves USER + PENDING ASSISTANT together)
    CC->>Runner: submit(conversationId, assistantMessageId)
    Runner->>AES: run(window + task, system prompt suffix)
    AES-->>Runner: reply (COMPLETED or FAILED)
    Runner-->>CC: persisted ASSISTANT message
    CC-->>Caller: reply, or PENDING if still running past the budget
```

The two callers differ in *when* the reply is sent, which is why the diagram's last step reads
differently for each: the REST controller sends its HTTP response once the run finishes (or times out at
90s, see [REST endpoints](#rest-endpoints)) -- there is nothing to enqueue, the caller IS the request
thread. Discord's connector cannot do that (Discord's own ack budget for the deferred response is far
shorter than a model run) -- `DiscordAppConnector.handleEvent` only parses the interaction and enqueues
the entire rest of the flow (provisioning through every reply, success or error) onto its own bounded
executor -- a separate pool from the one `AgentConversationRunner#submit` uses for the REST path, so a
burst on one channel can't starve the other (`ConversationExecutorConfig`) -- then returns immediately;
the "reply" happens later, as an outbound Discord API call (`editOriginal`) from that queued task, not as
this request's HTTP response.

## Addressable agents

Any agent can opt in via `config.addressable: true` (surfaced on `AgentResponse.addressable`, badged
"Addressable" in the frontend). `AddressableAgentResolver` resolves a human-typed reference — a Discord
mention target, an API `agentName` field, or nothing at all — to exactly one `ACTIVE`, addressable agent
in the project:

1. Blank/omitted name → the `ceo` slug (self-healed by `CoordinatorProvisioner` on first use if it
   doesn't exist yet).
2. Otherwise, case-insensitive slug match first (unique per project, so at most one).
3. Falling back to display-name match; more than one name match with no agent whose slug exactly equals
   the attempted name is ambiguous (`409`) rather than picking arbitrarily.

The seeded addressable agents are the `ceo` coordinator and, once Knowledge is enabled, the read-only `wiki`
agent (`KnowledgeWorkflowProvisioner`; searches and reads the wiki and agent memory, writes nothing). The
Knowledge → Ask panel talks to `wiki` via `agentName: "wiki"`; it runs on the `api` runtime, so it needs a
`claude` API key. While Knowledge is disabled for the workspace, resolving `wiki` or posting a message to an
existing `wiki` conversation returns `409` ("Knowledge is not set up for this workspace").

An agent that is `ACTIVE` but not addressable stays reachable from workflow steps — it just isn't a
conversation target.

The same flag decides who can be **@mentioned in a document comment thread**: only `ACTIVE`, addressable agents
appear in the comment composer's picker (`GET /api/v2/projects/{p}/comments/mentionables`) and only they survive
server-side validation of a `@[Name](agent:<id>)` token. A mention starts a `conductor-comment-agent` run rather than
a conversation — see [`docs/comments.md`](comments.md#agent-in-a-thread).

## The conversation bounded context

```
conductor-backend/src/main/java/com/conductor/conversation/
├── Conversation.java / ConversationMessage.java     # entities
├── ConversationRepository.java / ConversationMessageRepository.java
├── ConversationChannel.java                         # API | DISCORD
├── ConversationService.java                         # CRUD + lifecycle, actor attribution
├── AgentConversationRunner.java                      # drives one turn (sync submit + runNow core)
├── AddressableAgentResolver.java                     # name/slug → Agent resolution
├── AgentNotAddressableException.java
├── CoordinatorProvisioner.java                       # self-heals the ceo agent
├── MemoryAugmentor.java                               # long-term-memory seam (see below)
├── TurnCompletionListener.java                        # post-turn extraction hook (see below)
└── controller/ConversationController.java             # REST surface
```

`ConversationService.findOrCreateByChannelKey` is what an external channel (Discord) routes through: it
self-heals the `ceo` agent, then finds-or-creates a conversation keyed by `(project, channel,
channelKey)` under a partial unique index, retrying on the losing side of a create race rather than
erroring. `appendUserMessage` rejects with `409` if the conversation's latest turn is a still-`PENDING`
assistant reply — only one turn runs at a time per conversation — and otherwise returns a `ReservedTurn`
(the `USER` message plus the reserved `PENDING` `ASSISTANT` placeholder), both inserted under the same
`PESSIMISTIC_WRITE`-locked transaction so the guard closes cleanly against concurrent callers.

## Coordinator tools

`CoordinatorToolProvider` (tool source `coordinator`) is the CEO agent's hub-and-spoke surface across
Conductor's other bounded contexts — every tool composes an existing service read-only, or writes
through an existing service method; the provider itself is pure composition (it builds the ten tools
once and answers the `AgentToolProvider` SPI), with the ten tools split across five per-context classes
(`WorkItemCoordinatorTools`, `WorkflowCoordinatorTools`, `AgentCoordinatorTools`,
`ProjectDocCoordinatorTools`, `DelegationCoordinatorTools`) so each bounded context's surface is
reviewable on its own. Only two thin repository reads remain outside a service (a project's key, and a
workflow run eagerly fetched with its `WorkflowDefinition`) — neither has a service method that exposes
what's needed, and neither duplicates business logic that lives elsewhere.

| Tool | Purpose |
|---|---|
| `create_work_item` | Create a Work Item, attributed to the calling agent via `ProjectActor`. |
| `list_work_items` | List/filter Work Items in the project. |
| `get_work_item` | Fetch one Work Item's full detail. |
| `list_workflows` | List workflow definitions. |
| `dispatch_workflow` | Fire a `workflow_dispatch` trigger. |
| `get_workflow_run` | Check a dispatched run's status/outputs. |
| `list_agents` | List other agents in the project. |
| `search_project_docs` | Ranked full-text search over project docs — id, title, snippet (see the FTS upgrade below). |
| `read_project_doc` | Fetch one project doc's full title + content by id. |
| `ask_agent` | Run another agent synchronously and return its answer, for one coordinator to delegate to a specialist. |

`search_project_docs`/`read_project_doc`/`ask_agent` have no MCP counterpart — they're only reachable
through this provider (the `api` runtime), not from a `claude-code`-runtime agent's MCP tool list. Both
doc tools run a doc's content through `DocImageMarkers.summarize` before it reaches the model, same as
the REST path — otherwise a stored `conductor-image:projects/{projectId}/docs/{docId}/images/{file}`
marker would leak into the model's context and, via a Discord conversation, an end user.
Project-doc search itself was upgraded from a LIKE scan to ranked Postgres full-text search (weighted
`tsvector` generated column, title weighted above body — same pattern `knowledge_pages` uses, see
[`docs/knowledge.md`](knowledge.md#page-model)); `ProjectDocService#searchDocs` now takes a `limit`
enforced at the query, not client-side.

## Memory

`MemoryAugmentor` is the seam `AgentConversationRunner` calls before every run: given the recent-turns
window it's about to send, an implementation may add durable context from beyond what the window covers.
`DatabaseMemoryAugmentor` is the one implementation — it retrieves scored long-term memories
(`agent_memories`, see [`docs/memory.md`](memory.md)) and renders them into a system-prompt addendum,
never into the message window itself, so memory context can never masquerade as something the user or
agent actually said.

Memory is written by a dual-phase pipeline that sits alongside, not inside, the turn flow described
above: `MemoryExtractionService` (a `TurnCompletionListener`, see [Concept](#concept)) extracts raw
candidates from each turn on a background executor, and a nightly consolidation pass reviews them into
durable memory — see [`docs/memory.md`](memory.md#the-write-path) for the full pipeline, retrieval
scoring, retention, and the Memory frontend surface.

## REST endpoints

All under `/api/v1/projects/{projectId}/conversations`, membership-gated via `ProjectSecurityService`
(user session, project-scoped API key, or a run-scoped workflow MCP token):

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/conversations` | Create a conversation on the `api` channel. `agentName` optional (defaults to `ceo`). `404` if the name doesn't resolve to one addressable agent; `409` if it's ambiguous. |
| `GET` | `/conversations` | List conversations, most-recently-active first. Cursor-paginated (see below). |
| `GET` | `/conversations/{id}` | Fetch one conversation. |
| `GET` | `/conversations/{id}/messages` | List messages, oldest first. Cursor-paginated (see below). |
| `POST` | `/conversations/{id}/messages` | Append a `USER` message and run the agent's reply. |

**Cursor pagination, not offset.** Both listing endpoints take `limit` and an opaque `cursor` (the
previous response's `nextCursor`, omitted for the first page) rather than `limit`/`offset`, and return
`items` plus `nextCursor` (null on the last page) instead of a `total` count. This isn't just a nicer API
shape -- offset pagination is structurally wrong for either collection: `last_message_at` (the
conversation list's sort key) is bumped on every turn, and the message log is appended to while it's
being read, so a page boundary computed as a row *offset* skips and duplicates rows as the underlying
data shifts underneath it. The cursor instead encodes a keyset position -- `(lastMessageAt, id)` for
conversations, `(createdAt, id)` for messages -- so a page boundary is "the next row after this exact
row," which stays correct regardless of what else is being inserted concurrently. The `id` tiebreak
matters in practice, not just in theory: `appendUserMessage` inserts the `USER` row and its reserved
`ASSISTANT` placeholder back-to-back in the same transaction, so two messages routinely share a
`createdAt` down to the same instant. Treat `nextCursor` as opaque -- pass it back verbatim; a malformed
cursor is rejected with `400`, never silently ignored.

**Sync-with-timeout + `PENDING` poll contract.** `POST .../messages` appends the user turn (which also
reserves the assistant placeholder — see [Concept](#concept)), then runs the agent synchronously up to a
**90s** budget. If the run finishes in time, the response carries the completed (or failed) assistant
message. If it hasn't finished by 90s, `assistantMessage` comes back with `status: PENDING` and the run
keeps completing in the background — poll `GET .../messages` to see the final result. `assistantMessage`
is always present in the response (it's the reserved placeholder at minimum), never `null`. Server-sent
events are a future upgrade for this; there is no push notification today. Only one turn may be in
flight per conversation (`409` otherwise).

## Discord setup guide

The `discord-app` connector is a **per-connection webhook connector**: one Discord application, bound to
one guild, gets its own Conductor connection and its own Interactions Endpoint URL.

1. **Create a Discord application.** [discord.com/developers/applications](https://discord.com/developers/applications)
   → **New Application**. Under **General Information** you'll find the **APPLICATION ID** and
   **PUBLIC KEY** the connection form asks for. Under **Bot**, create a bot and copy its **token** — this
   is the connection's API key (used both to sign outbound REST calls and to create the reply thread).
2. **Invite the bot to your guild** with the `bot` and `applications.commands` OAuth2 scopes, and at
   least the **Send Messages** and **Create Public Threads** permissions (the connector replies via the
   interaction token, but creating the per-conversation thread needs the bot token + these permissions).
3. **Create the connection** in Conductor: **Integrations → Discord App → Connect**, filling in
   **Application ID**, **Public Key**, **Server (Guild) ID** (enable Developer Mode in Discord, then
   right-click the server icon → Copy Server ID), and the bot token as the API key. **Allow write
   actions** is off by default — leave it off unless every member of the guild who can invoke `/ask`
   should be able to create Work Items and dispatch published workflows through the resolved agent, not
   just query the project (see [Access control](#access-control)). On save, Conductor registers the
   guild-scoped `/ask` command automatically (`Connector#onConnectionCreated` →
   `DiscordCommandRegistrar`) — a bad token or missing permission fails connection creation outright
   rather than silently leaving a broken `/ask`.
4. **Paste the Interactions Endpoint URL.** Find the new connection's id in the connections list, then
   set Discord's **Interactions Endpoint URL** (Developer Portal → your app → General Information) to
   `https://<your-backend-host>/api/v1/webhooks/discord-app/{connectionId}`. Discord immediately sends a
   signed `PING` to verify it — Conductor's Ed25519 verification (JDK-native, no external crypto
   dependency) must pass before Discord will save the URL.
5. **Use `/ask`** in the guild: `question` (required) and `agent` (optional slug/name — defaults to the
   `ceo` agent). Outside a thread, `/ask` starts a new conversation and turns its reply into a thread;
   every subsequent `/ask` *inside* that thread continues the same conversation. Asking for a different
   `agent` inside a thread already bound to another agent is rejected with a short in-place error rather
   than silently switching agents mid-conversation.

## Access control

REST conversations are gated the same as everything else project-scoped: `ProjectSecurityService`
requires project membership (or an equivalent project-scoped API key / workflow MCP token). Discord is
different — the connector is a machine actor with no per-guild-member identity check: **any member of the
connected guild who can invoke `/ask` can query the project through whichever addressable agent they
name.** There is no per-user allowlist or role gate today; this mirrors the guild's own permission model
(an admin who wants to restrict who can use `/ask` does so via Discord's own command permissions).

**Write actions are gated separately, off by default.** The resolved agent's tool set otherwise runs on
the asker's behalf — for the default CEO coordinator, that would include `create_work_item` and
`dispatch_workflow` (see [Coordinator tools](#coordinator-tools)), letting any guild member cause Work
Item creation and workflow dispatch, not merely query the project. The `discord-app` connection's **Allow
write actions** field (off by default, including for a connection created before this field existed)
controls this: while off, `DiscordAppConnector` passes `CoordinatorToolProvider.WRITE_CAPABLE_TOOL_IDS`
as a denied-tool-id set through `AgentConversationRunner#runNow` to
`AgentExecutionService#run(AgentRunRequest, List, String, Set)`, which withholds those tools from the
model entirely for that run — not a system-prompt instruction the model could ignore, an actual
enforcement point at tool resolution. A guild member can still cause writes if an admin explicitly turns
the field on. A project-side per-user allowlist, or finer-grained per-channel/per-connection tool scoping
beyond this coarse read/write split, are reasonable future iterations if that turns out to be insufficient
— see [Non-goals](#non-goals--future-seams).

**The Discord display name behind a turn is sanitized before it becomes a label.** `global_name`/
`username` are attacker-controlled and end up as the `Discord (…)`-wrapped actor label persisted on
`conversations.created_by_label` and `conversation_messages.author_label` (rendered as a Work Item/
conversation byline, and fed into the model's system prompt). `DiscordAppConnector#sanitizeDisplayName`
strips control characters, collapses whitespace, and caps the length before any of that happens, so a
crafted display name can't inject formatting or impersonate another label.

## Non-goals / future seams

Deliberately out of scope for this iteration, each a plausible next step:

- **Per-connection allowlist** — restricting *who* (which Discord user ids, or roles) may invoke `/ask`
  on a given connection, narrower than "any guild member." Today the only lever is Discord's own
  command-permissions UI, outside Conductor entirely.
- **Finer-grained per-channel/per-connection tool scoping** — the `discord-app` connection's **Allow
  write actions** field (see [Access control](#access-control)) is a coarse read/write split
  (`CoordinatorToolProvider.WRITE_CAPABLE_TOOL_IDS` withheld or not); letting an agent expose an
  arbitrary narrower tool set over Discord than it exposes over the REST API (e.g. read-only
  project-doc search via `/ask`, but nothing else) is a further-out seam this doesn't attempt.
- **Slack** — no Slack connector exists yet; the webhook SPI's `synchronousResponse` extension (built for
  Discord's PING/deferred-ack contract) generalizes to Slack's `url_verification` challenge the same way.
- **Gateway `@mentions`** — the Discord integration is slash-command-only (`/ask`); reacting to a plain
  `@bot` mention in a channel would need the Discord Gateway (a persistent websocket connection), a
  different integration shape than this webhook-based connector.
- **Web chat** — no in-app chat widget; the REST API is the only first-party non-Discord surface today.
- **Server-sent events** — `POST .../messages`' `PENDING` + poll contract is a placeholder for push;
  noted explicitly in the endpoint's own API description.
