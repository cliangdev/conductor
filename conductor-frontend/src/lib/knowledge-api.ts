import { apiGet, apiPatch, apiPost, apiPut } from '@/lib/api'
import type { RestoreResult, VersionContent, VersionSummary } from '@/lib/document-versions-api'

// Reserved names seeded by the backend's KnowledgeWorkflowProvisioner — the librarian's workflow
// name and agent slug are the same string on purpose. Single-sourced here so a backend rename
// breaks one constant, not a lookup in every consumer.
export const KNOWLEDGE_LIBRARIAN_SLUG = 'knowledge-librarian'
export const KNOWLEDGE_BOOTSTRAP_WORKFLOW = 'knowledge-bootstrap'
/** The seeded librarian's avatar (mirrors the provisioner) — the fallback wherever an owning
 *  agent is missing. `color` is a valid AvatarColorToken; typed as its literal to avoid a
 *  lib → components import. */
export const LIBRARIAN_FALLBACK_AVATAR = { emoji: '📚', color: 'violet' } as const

export interface KnowledgePageView {
  path: string
  /** 0 for generated virtual pages (index.md, log.md). */
  version: number
  type: string
  title?: string | null
  description?: string | null
  /** Canonical render: frontmatter + body. */
  content?: string
}

export interface KnowledgeSearchHit {
  path: string
  type: string
  title?: string | null
  description?: string | null
  snippet?: string | null
  rank: number
}

export type KnowledgeChangeKind = 'CREATE' | 'UPDATE' | 'DELETE'

export interface KnowledgeActor {
  /** Free-form discriminator, e.g. user, workflow, librarian. */
  kind?: string
  id?: string | null
  workflowRunId?: string | null
}

export interface KnowledgePageRevisionView {
  version: number
  changeKind: KnowledgeChangeKind
  actor?: KnowledgeActor
  createdAt: string
  sourceRefs?: string[]
  /** Absent on a server older than COND-158; a row from before history fields reads `migration`. */
  source?: VersionSummary['source'] | null
  sizeBytes?: number | null
  name?: string | null
  restoredFrom?: number | null
  contentHash?: string | null
  authorId?: string | null
  /** The byline: a person's name, a key's name, "key (owner)" — or, on an old row, the actor kind. */
  author?: string | null
}

// The Knowledge layout (rail) and the Home page both read the index, and the rail footer and Home both
// read the domains list, in the same navigation. Sharing one request per project for a few seconds
// turns each pair into a single call; a failed read is never kept, and any write below drops them.
const SHARED_READ_TTL_MS = 5_000
const sharedReads = new Map<string, { at: number; promise: Promise<unknown> }>()

function sharedRead<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = sharedReads.get(key)
  if (hit && Date.now() - hit.at < SHARED_READ_TTL_MS) return hit.promise as Promise<T>
  const promise = load()
  const entry = { at: Date.now(), promise }
  sharedReads.set(key, entry)
  promise.catch(() => {
    if (sharedReads.get(key) === entry) sharedReads.delete(key)
  })
  return promise
}

function dropSharedReads(projectId: string): void {
  for (const key of [...sharedReads.keys()]) if (key.startsWith(`${projectId}|`)) sharedReads.delete(key)
}

/** Test seam: forget every shared read. */
export function resetKnowledgeSharedReads(): void {
  sharedReads.clear()
}

export function getKnowledgeIndex(projectId: string, token: string): Promise<KnowledgePageView> {
  return sharedRead(`${projectId}|index`, () =>
    apiGet<KnowledgePageView>(`/api/v1/projects/${projectId}/knowledge/index`, token),
  )
}

export function getKnowledgePages(
  projectId: string,
  paths: string[],
  token: string,
): Promise<KnowledgePageView[]> {
  const query = paths.map((p) => encodeURIComponent(p)).join(',')
  return apiGet<KnowledgePageView[]>(`/api/v1/projects/${projectId}/knowledge/pages?paths=${query}`, token)
}

/** Multi-get semantics mean an unknown/deleted path is silently omitted — resolves to null in that case. */
export async function getKnowledgePage(
  projectId: string,
  path: string,
  token: string,
): Promise<KnowledgePageView | null> {
  const pages = await getKnowledgePages(projectId, [path], token)
  return pages[0] ?? null
}

export function searchKnowledge(
  projectId: string,
  q: string,
  token: string,
  opts?: { type?: string; pathPrefix?: string; limit?: number },
): Promise<KnowledgeSearchHit[]> {
  const params = new URLSearchParams({ q })
  if (opts?.type) params.set('type', opts.type)
  if (opts?.pathPrefix) params.set('pathPrefix', opts.pathPrefix)
  if (opts?.limit) params.set('limit', String(opts.limit))
  return apiGet<KnowledgeSearchHit[]>(`/api/v1/projects/${projectId}/knowledge/search?${params.toString()}`, token)
}

/** Admin-only: turns on the Knowledge Center ingestion pipeline for this workspace. */
export function enableKnowledge(projectId: string, token: string): Promise<{ knowledgeEnabled: boolean }> {
  dropSharedReads(projectId)
  return apiPatch<{ knowledgeEnabled: boolean }>(
    `/api/v1/projects/${projectId}/settings`,
    { knowledgeEnabled: true },
    token,
  ).finally(() => dropSharedReads(projectId)) as Promise<{ knowledgeEnabled: boolean }>
}

/** Admin-only: how long a lane accumulates sources before KnowledgeIngestScheduler dispatches it. */
export function getKnowledgeIngestIntervalMinutes(projectId: string, token: string): Promise<number> {
  return apiGet<{ knowledgeIngestIntervalMinutes: number }>(`/api/v1/projects/${projectId}/settings`, token).then(
    (settings) => settings.knowledgeIngestIntervalMinutes,
  )
}

/** Admin-only: sets how long a lane accumulates sources before dispatch (see docs/knowledge.md). */
export function updateKnowledgeIngestIntervalMinutes(
  projectId: string,
  minutes: number,
  token: string,
): Promise<{ knowledgeIngestIntervalMinutes: number }> {
  return apiPatch<{ knowledgeIngestIntervalMinutes: number }>(
    `/api/v1/projects/${projectId}/settings`,
    { knowledgeIngestIntervalMinutes: minutes },
    token,
  ) as Promise<{ knowledgeIngestIntervalMinutes: number }>
}

/** ADMIN-only ops recovery: resets every DEAD source in the project back to PENDING for the scheduler
 *  to re-claim. Returns the number of sources reset. */
export function retryDeadKnowledgeSources(projectId: string, token: string): Promise<{ retried: number }> {
  return apiPost<{ retried: number }>(`/api/v1/projects/${projectId}/knowledge/sources/retry`, {}, token)
}

// ── Ingestion inbox (sources) ───────────────────────────────────────────────

export type KnowledgeSourceStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'SKIPPED' | 'DEAD'

export interface KnowledgeSourceCounts {
  pending: number
  processing: number
  processed: number
  skipped: number
  dead: number
  /** False when Knowledge is switched off for the workspace (submits return 409). */
  knowledgeEnabled?: boolean
  /** True when the knowledge-librarian workflow is disabled; sources wait until it is resumed. */
  librarianPaused?: boolean
}

/** Cheap per-status inbox summary — for the pipeline strip's badge/count row. */
export function getKnowledgeSourceCounts(projectId: string, token: string): Promise<KnowledgeSourceCounts> {
  return apiGet<KnowledgeSourceCounts>(`/api/v1/projects/${projectId}/knowledge/sources/counts`, token)
}

export const MANUAL_NOTE_SOURCE_TYPE = 'conductor.manual.note'

export interface SubmitKnowledgeSourceRequest {
  title: string
  payload: string
  sourceType: string
  /** Explicit ACTIVE domain slug; omit to let the registry route by sourceType. */
  domain?: string
  /** ISO timestamp of when the material was produced. */
  occurredAt?: string
  /** Idempotency key; the server dedups on it. Omit and the server derives one from the other fields. */
  dedupKey?: string
}

/** Submit by-value material to the ingestion inbox; the librarian files it into pages on its next run. */
export function submitKnowledgeSource(
  projectId: string,
  token: string,
  request: SubmitKnowledgeSourceRequest,
): Promise<{ sourceId: string; status: string }> {
  return apiPost<{ sourceId: string; status: string }>(
    `/api/v1/projects/${projectId}/knowledge/sources`,
    request,
    token,
  )
}

export interface KnowledgeSourceOrigin {
  kind?: string
  id?: string
}

export interface KnowledgeSourceDto {
  id: string
  projectId: string
  sourceType: string
  sourceRef?: string | null
  title?: string | null
  contentType?: string | null
  payload?: string | null
  payloadOffloaded: boolean
  metadata?: Record<string, unknown> | null
  origin?: KnowledgeSourceOrigin | null
  occurredAt?: string | null
  receivedAt: string
  status: KnowledgeSourceStatus
  attempts: number
  errorMessage?: string | null
  /** Set when status is SKIPPED — why the librarian judged this source not worth a page. Null for
   *  every other status. */
  skipReason?: string | null
  /** Set once retention has compacted this source's payload; null means it's still intact. */
  purgedAt?: string | null
  /** The domain lane this source was routed to at submit time. Null is the unclassified/generalist lane. */
  domain?: string | null
}

/** Browse the inbox filtered by status (default PENDING) — never resolves offloaded payload content. */
export function listKnowledgeSources(
  projectId: string,
  token: string,
  opts?: { status?: KnowledgeSourceStatus; domain?: string },
): Promise<KnowledgeSourceDto[]> {
  const status = opts?.status ?? 'PENDING'
  const params = new URLSearchParams({ status })
  if (opts?.domain) params.set('domain', opts.domain)
  return apiGet<KnowledgeSourceDto[]>(
    `/api/v1/projects/${projectId}/knowledge/sources?${params.toString()}`,
    token,
  )
}

export interface KnowledgePageDismissResult {
  path: string
  /** The dismissed page's new (tombstone) version. */
  version: number
  /** Path of the `_curation.md` page the dismissal reason was recorded on — name it in the success toast. */
  curationPagePath: string
  curationPageVersion: number
}

/**
 * "Not worth filing": deletes the page and records the reason as a dated rule on the `_curation.md`
 * that governs it, atomically (see docs/knowledge.md#curation). `baseVersion` is the version last read
 * for this page — a stale value 409s with a ready-to-show message ("This page changed since you opened
 * it — reload and try again"), so callers don't need to special-case the conflict body.
 */
export function dismissKnowledgePage(
  projectId: string,
  body: { path: string; baseVersion: number; reason: string },
  token: string,
): Promise<KnowledgePageDismissResult> {
  return apiPost<KnowledgePageDismissResult>(
    `/api/v1/projects/${projectId}/knowledge/pages/dismiss`,
    body,
    token,
  )
}

export function listKnowledgeRevisions(
  projectId: string,
  path: string,
  token: string,
): Promise<KnowledgePageRevisionView[]> {
  return apiGet<KnowledgePageRevisionView[]>(
    `/api/v1/projects/${projectId}/knowledge/revisions?path=${encodeURIComponent(path)}`,
    token,
  )
}

const revisionsPath = (projectId: string) => `/api/v1/projects/${projectId}/knowledge/revisions`

/** Old rows carry the actor kind as their byline; show it as a word, never a raw id. */
const LEGACY_BYLINES: Record<string, string> = {
  agent: 'Agent', librarian: 'Librarian', user: 'A person', workflow: 'Workflow',
}

function bylineOf(row: KnowledgePageRevisionView): string {
  const author = row.author?.trim()
  if (row.authorId) return author || 'Unknown'
  if (!author) return 'Conductor'
  return LEGACY_BYLINES[author.toLowerCase()] ?? author
}

function toSummary(row: KnowledgePageRevisionView): VersionSummary {
  return {
    number: row.version,
    contentHash: row.contentHash,
    sizeBytes: row.sizeBytes,
    author: { userId: row.authorId, label: bylineOf(row) },
    source: row.source ?? 'migration',
    name: row.name,
    restoredFrom: row.restoredFrom,
    unavailableReason: row.changeKind === 'DELETE' ? 'Deleted the page' : null,
    createdAt: row.createdAt,
  }
}

/** One page of a wiki page's revisions, newest first. `limit` is always sent: without paging parameters the server returns a bare array. */
export async function listKnowledgeRevisionPage(
  projectId: string, path: string, token: string, cursor?: string | null, namedOnly = false,
): Promise<{ versions: VersionSummary[]; nextCursor?: string | null }> {
  const query = `?path=${encodeURIComponent(path)}&limit=50${namedOnly ? '&named=true' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
  const page = await apiGet<{ revisions: KnowledgePageRevisionView[]; nextCursor?: string | null }>(
    `${revisionsPath(projectId)}${query}`, token)
  const versions = page.revisions.map(toSummary)
  // History is only opened on a live page, so a DELETE at its head means the page was restored from the trash.
  if (!cursor && !namedOnly && page.revisions[0]?.changeKind === 'DELETE') {
    versions[0] = { ...versions[0], unavailableReason: 'Deleted, then restored from the trash' }
  }
  return { versions, nextCursor: page.nextCursor }
}

/** The whole text of one revision (no offset or limit), frontmatter included. */
export async function readKnowledgeRevision(
  projectId: string, path: string, version: number, token: string,
): Promise<VersionContent> {
  const row = await apiGet<KnowledgePageRevisionView & { content?: string | null }>(
    `${revisionsPath(projectId)}/${version}?path=${encodeURIComponent(path)}`, token)
  return { version: toSummary(row), content: row.content ?? '' }
}

/** Saves a revision as a new version, against the page version the caller last saw; a stale one is a 409. */
export async function restoreKnowledgeRevision(
  projectId: string, path: string, version: number, baseVersion: number, token: string,
): Promise<RestoreResult> {
  const res = await apiPost<{ alreadyCurrent: boolean; revision?: KnowledgePageRevisionView | null }>(
    `${revisionsPath(projectId)}/${version}/restore?path=${encodeURIComponent(path)}`,
    { baseVersion },
    token,
  )
  return { alreadyCurrent: res.alreadyCurrent, version: res.revision ? toSummary(res.revision) : null }
}

/** Names, renames or clears (empty name) a revision. */
export async function nameKnowledgeRevision(
  projectId: string, path: string, version: number, name: string, token: string,
): Promise<VersionSummary> {
  return toSummary(await apiPut<KnowledgePageRevisionView>(
    `${revisionsPath(projectId)}/${version}/name?path=${encodeURIComponent(path)}`, { name }, token))
}

// ── Domains ──────────────────────────────────────────────────────────────────

export type KnowledgeDomainState = 'ACTIVE' | 'SUGGESTED' | 'DISMISSED'

export interface KnowledgeDomainDto {
  slug: string
  displayName: string
  description?: string | null
  pathPrefix: string
  schemaPagePath: string
  sourceTypePatterns: string[]
  owningAgentSlug?: string | null
  state: KnowledgeDomainState
  suggestionReason?: string | null
  pendingCount: number
  processingCount: number
  processedCount: number
}

/** Every domain row (ACTIVE, plus any SUGGESTED gap report or DISMISSED past suggestion), slug-ordered. */
export function listKnowledgeDomains(projectId: string, token: string): Promise<KnowledgeDomainDto[]> {
  return sharedRead(`${projectId}|domains`, () =>
    apiGet<KnowledgeDomainDto[]>(`/api/v1/projects/${projectId}/knowledge/domains`, token),
  )
}

export interface UpdateKnowledgeDomainRequest {
  displayName?: string
  description?: string
  sourceTypePatterns?: string[]
  /** Assigns this agent slug (must exist in the project). To clear an assignment, use clearOwningAgent instead. */
  owningAgentSlug?: string
  /** Set true to clear an existing owningAgentSlug assignment; takes precedence over owningAgentSlug. */
  clearOwningAgent?: boolean
  state?: KnowledgeDomainState
}

/** ADMIN-only partial update — omit a field to leave it unchanged (see UpdateKnowledgeDomainRequest). */
export function updateKnowledgeDomain(
  projectId: string,
  slug: string,
  request: UpdateKnowledgeDomainRequest,
  token: string,
): Promise<KnowledgeDomainDto> {
  dropSharedReads(projectId)
  return apiPatch<KnowledgeDomainDto>(
    `/api/v1/projects/${projectId}/knowledge/domains/${encodeURIComponent(slug)}`,
    request,
    token,
  ).finally(() => dropSharedReads(projectId)) as Promise<KnowledgeDomainDto>
}

/**
 * ADMIN-only. Creates (or reuses) the `knowledge-<slug>` specialist agent and assigns it as the
 * domain's owningAgentSlug. Idempotent — safe to call again if the agent already exists.
 */
export function createKnowledgeDomainSpecialist(
  projectId: string,
  slug: string,
  token: string,
): Promise<KnowledgeDomainDto> {
  dropSharedReads(projectId)
  return apiPost<KnowledgeDomainDto>(
    `/api/v1/projects/${projectId}/knowledge/domains/${encodeURIComponent(slug)}/specialist`,
    {},
    token,
  ).finally(() => dropSharedReads(projectId))
}

export interface CreateKnowledgeDomainRequest {
  slug: string
  displayName: string
  description?: string
  sourceTypePatterns?: string[]
  reason?: string
}

/** Raises a gap report — claim-or-return on slug, always lands (or returns) SUGGESTED for a new row. */
export function createKnowledgeDomain(
  projectId: string,
  request: CreateKnowledgeDomainRequest,
  token: string,
): Promise<KnowledgeDomainDto> {
  dropSharedReads(projectId)
  return apiPost<KnowledgeDomainDto>(`/api/v1/projects/${projectId}/knowledge/domains`, request, token).finally(
    () => dropSharedReads(projectId),
  )
}

// ── Pipeline (issue #342) ────────────────────────────────────────────────────
// Read-only observability over the source-to-wiki-page pipeline: a live per-stage health snapshot,
// and a per-item trace walk. See docs/knowledge.md#pipeline--tracing.

export type PipelineStage = 'WEBHOOKS' | 'FEEDS' | 'DIGESTS' | 'INBOX' | 'LIBRARIAN_RUNS' | 'PAGES_WRITTEN'

export interface PipelineStageHealth {
  stage: PipelineStage
  label: string
  /** Status-keyed counts; bucket names vary per stage (e.g. DIGESTS always has a `skipped` key). */
  counts: Record<string, number>
}

/**
 * A directed edge in the pipeline's actual data-flow graph (issue #342 correction) — data-driven, not
 * positional. WEBHOOKS and FEEDS are independent producer paths that both feed INBOX (FEEDS by way of
 * DIGESTS first); a diagram must render this real branching shape from `edges`, never infer an edge
 * from two stages being adjacent in some list. See `PipelineTopology` on the backend.
 */
export interface PipelineStageEdge {
  from: PipelineStage
  to: PipelineStage
}

export interface PipelineHealthDto {
  stages: PipelineStageHealth[]
  edges: PipelineStageEdge[]
}

export function getPipelineHealth(projectId: string, token: string): Promise<PipelineHealthDto> {
  return apiGet<PipelineHealthDto>(`/api/v1/projects/${projectId}/knowledge/pipeline/health`, token)
}

export interface PipelineTraceNode {
  stage: PipelineStage
  id: string
  status?: string | null
  occurredAt?: string | null
  label?: string | null
  /** Frontend-routable path, or null/absent if this node isn't linkable. */
  link?: string | null
  /** True when the underlying record no longer exists (purged by retention) — a terminal placeholder. */
  degraded: boolean
}

export interface PipelineTraceDto {
  nodes: PipelineTraceNode[]
}

/** Exactly one anchor identifies the item to trace. */
export type PipelineTraceAnchor =
  | { pageId: string }
  | { sourceId: string }
  | { feedId: string }
  | { webhookEventId: string }

export function getPipelineTrace(
  projectId: string,
  anchor: PipelineTraceAnchor,
  token: string,
): Promise<PipelineTraceDto> {
  const params = new URLSearchParams(anchor as Record<string, string>)
  return apiGet<PipelineTraceDto>(`/api/v1/projects/${projectId}/knowledge/pipeline/trace?${params.toString()}`, token)
}
