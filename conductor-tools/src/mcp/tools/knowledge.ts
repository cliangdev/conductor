import { Config } from '../config.js'
import { apiGet, apiPost, apiPostWithStatus } from '../api.js'

/**
 * Knowledge Center MCP tools. The wiki is a set of versioned Markdown pages ("index.md" / "log.md" are
 * virtual) filed from an inbox of submitted sources. Flow: submit_knowledge_source feeds the inbox,
 * search_knowledge/read_knowledge_pages orient the librarian, write_knowledge_pages files the result
 * (optionally marking the source sourceIds PROCESSED atomically).
 */

export interface KnowledgePageWrite {
  path: string
  content?: string
  baseVersion?: number
  delete?: boolean
}

export interface KnowledgePageConflict {
  path: string
  currentVersion: number
  currentContent: string
}

export interface KnowledgeSkippedSource {
  sourceId: string
  reason: string
}

export async function submitKnowledgeSource(
  params: {
    sourceType: string
    sourceRef?: string
    title?: string
    contentType?: string
    payload?: string
    occurredAt?: string
    dedupKey?: string
    metadata?: Record<string, unknown>
    domain?: string
  },
  config: Config
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { sourceType: params.sourceType }
  if (params.sourceRef !== undefined) body['sourceRef'] = params.sourceRef
  if (params.title !== undefined) body['title'] = params.title
  if (params.contentType !== undefined) body['contentType'] = params.contentType
  if (params.payload !== undefined) body['payload'] = params.payload
  if (params.occurredAt !== undefined) body['occurredAt'] = params.occurredAt
  if (params.dedupKey !== undefined) body['dedupKey'] = params.dedupKey
  if (params.metadata !== undefined) body['metadata'] = params.metadata
  if (params.domain !== undefined) body['domain'] = params.domain

  return apiPost<Record<string, unknown>>(
    `/api/v1/projects/${config.projectId}/knowledge/sources`,
    body,
    config
  )
}

const LIST_DEFAULT_LIMIT = 10
const LIST_MAX_LIMIT = 100

/** One inbox row in list mode: metadata only, never the payload (context budget). */
export interface KnowledgeSourceListItem {
  id: string
  title: string | null
  sourceType: string
  domain: string | null
  status: string
  receivedAt: string | null
  occurredAt: string | null
  /** Characters of inline payload, or null when it is offloaded to storage or already purged. */
  payloadSize: number | null
  payloadOffloaded: boolean
}

function toListItem(row: Record<string, unknown>): KnowledgeSourceListItem {
  const payload = row['payload']
  return {
    id: row['id'] as string,
    title: (row['title'] as string | null | undefined) ?? null,
    sourceType: row['sourceType'] as string,
    domain: (row['domain'] as string | null | undefined) ?? null,
    status: row['status'] as string,
    receivedAt: (row['receivedAt'] as string | null | undefined) ?? null,
    occurredAt: (row['occurredAt'] as string | null | undefined) ?? null,
    payloadSize: typeof payload === 'string' ? payload.length : null,
    payloadOffloaded: row['payloadOffloaded'] === true,
  }
}

/**
 * Two modes. With `ids`: fetch those sources in full, offloaded payload resolved inline. A returned
 * source with `payload: null` and `purgedAt` set means the backend's hourly retention sweep already
 * compacted it (its payload, and any offloaded GCS object, was reclaimed once it aged past the
 * processed-sources retention window); that's not the same as an empty/missing source.
 *
 * Without `ids` (absent or empty): list the inbox by `status` (default PENDING), optionally one
 * `domain`, oldest first, at most `limit` (default 10, clamped to 1..100). List rows carry metadata
 * only, so a long inbox never floods the context.
 */
export async function readKnowledgeSources(
  params: { ids?: string[]; status?: string; domain?: string; limit?: number },
  config: Config
): Promise<unknown[]> {
  const base = `/api/v1/projects/${config.projectId}/knowledge/sources`
  const query = new URLSearchParams()
  if (params.ids && params.ids.length > 0) {
    query.set('ids', params.ids.join(','))
    const raw = await apiGet<unknown[]>(`${base}?${query.toString()}`, config)
    return Array.isArray(raw) ? raw : []
  }
  query.set('status', params.status ?? 'PENDING')
  if (params.domain) query.set('domain', params.domain)
  const limit = Math.min(Math.max(Math.trunc(params.limit ?? LIST_DEFAULT_LIMIT), 1), LIST_MAX_LIMIT)
  query.set('limit', String(limit))
  const raw = await apiGet<Record<string, unknown>[]>(`${base}?${query.toString()}`, config)
  return Array.isArray(raw) ? raw.map(toListItem) : []
}

export async function searchKnowledge(
  params: { q: string; type?: string; pathPrefix?: string; limit?: number },
  config: Config
): Promise<unknown[]> {
  const query = new URLSearchParams()
  query.set('q', params.q)
  if (params.type !== undefined) query.set('type', params.type)
  if (params.pathPrefix !== undefined) query.set('pathPrefix', params.pathPrefix)
  if (params.limit !== undefined) query.set('limit', String(params.limit))
  const raw = await apiGet<unknown[]>(
    `/api/v1/projects/${config.projectId}/knowledge/search?${query.toString()}`,
    config
  )
  return Array.isArray(raw) ? raw : []
}

export async function readKnowledgePages(
  params: { paths: string[] },
  config: Config
): Promise<unknown[]> {
  const query = new URLSearchParams()
  query.set('paths', params.paths.join(','))
  const raw = await apiGet<unknown[]>(
    `/api/v1/projects/${config.projectId}/knowledge/pages?${query.toString()}`,
    config
  )
  return Array.isArray(raw) ? raw : []
}

/**
 * The backend reports a stale-write conflict as 409 problem+json with a `conflicts` array. `api.ts`
 * folds the response body into the thrown Error's message as `API error 409: <body>` — parse that back
 * out so the conflict can be handed to the caller as data, not an exception (docs/mcp-tool-guidelines.md
 * ยง "no false promises": the agent needs the currentVersion/currentContent to act, not just a failure).
 */
function parseConflictBody(err: unknown): KnowledgePageConflict[] | null {
  if (!(err instanceof Error)) return null
  // An ApiError carries the problem's `conflicts` as a field; the message is only its one-line detail.
  const direct = (err as { conflicts?: unknown }).conflicts
  if (Array.isArray(direct)) return direct as KnowledgePageConflict[]
  const match = err.message.match(/^API error 409: ([\s\S]*)$/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[1]) as Record<string, unknown>
    const conflicts = parsed['conflicts']
    return Array.isArray(conflicts) ? (conflicts as KnowledgePageConflict[]) : null
  } catch {
    return null
  }
}

export interface KnowledgeDomainSummary {
  slug: string
  displayName: string
  description?: string | null
  pathPrefix: string
  schemaPagePath: string
  sourceTypePatterns: string[]
  state: string
  owningAgentSlug?: string | null
}

/** Registry rows only — matches the agent-tool-provider's `list_knowledge_domains` shape on the other
 *  runtime (counts/suggestionReason are REST-only extras, not part of either tool's result). */
export async function listKnowledgeDomains(config: Config): Promise<KnowledgeDomainSummary[]> {
  const raw = await apiGet<Record<string, unknown>[]>(
    `/api/v1/projects/${config.projectId}/knowledge/domains`,
    config
  )
  if (!Array.isArray(raw)) return []
  return raw.map((d) => ({
    slug: d['slug'] as string,
    displayName: d['displayName'] as string,
    description: (d['description'] as string | null | undefined) ?? null,
    pathPrefix: d['pathPrefix'] as string,
    schemaPagePath: d['schemaPagePath'] as string,
    sourceTypePatterns: Array.isArray(d['sourceTypePatterns']) ? (d['sourceTypePatterns'] as string[]) : [],
    state: d['state'] as string,
    owningAgentSlug: (d['owningAgentSlug'] as string | null | undefined) ?? null,
  }))
}

/**
 * Claim-or-return gap report. `created` distinguishes a brand-new SUGGESTED row (true, backend 201)
 * from an existing row of any state returned as-is (false, backend 200) — the caller should treat a
 * `state: "DISMISSED"` result as "already declined, don't call again for this slug".
 */
export async function suggestKnowledgeDomain(
  params: {
    slug: string
    displayName: string
    reason: string
    description?: string
    sourceTypePatterns?: string[]
  },
  config: Config
): Promise<{ slug: string; state: string; created: boolean }> {
  const body: Record<string, unknown> = {
    slug: params.slug,
    displayName: params.displayName,
    reason: params.reason,
  }
  if (params.description !== undefined) body['description'] = params.description
  if (params.sourceTypePatterns !== undefined) body['sourceTypePatterns'] = params.sourceTypePatterns

  const { data, status } = await apiPostWithStatus<Record<string, unknown>>(
    `/api/v1/projects/${config.projectId}/knowledge/domains`,
    body,
    config
  )
  return { slug: data['slug'] as string, state: data['state'] as string, created: status === 201 }
}

export async function writeKnowledgePages(
  params: { writes: KnowledgePageWrite[]; sourceIds?: string[]; skipped?: KnowledgeSkippedSource[] },
  config: Config
): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { writes: params.writes }
  if (params.sourceIds !== undefined) body['sourceIds'] = params.sourceIds
  if (params.skipped !== undefined) body['skipped'] = params.skipped

  try {
    return await apiPost<Record<string, unknown>>(
      `/api/v1/projects/${config.projectId}/knowledge/pages/batch-write`,
      body,
      config
    )
  } catch (err) {
    const conflicts = parseConflictBody(err)
    if (conflicts) {
      return {
        conflict: true,
        conflicts,
        message:
          'Version conflict on one or more pages — re-read them with read_knowledge_pages, merge your ' +
          'changes into the returned content, and retry write_knowledge_pages once with the returned ' +
          'currentVersion as baseVersion.',
      }
    }
    throw err
  }
}

export interface KnowledgeStatus {
  pending: number
  processing: number
  processed: number
  skipped: number
  dead: number
  /** False when Knowledge is switched off for the workspace (submits are rejected with 409). */
  enabled: boolean
  /** True when the knowledge-librarian workflow is disabled: sources wait until it is resumed. */
  librarianPaused: boolean
  summary: string
}

/** Inbox counts plus a one-line plain summary. dead = "needs attention", skipped = "not filed". */
export async function getKnowledgeStatus(config: Config): Promise<KnowledgeStatus> {
  const raw = await apiGet<Record<string, unknown>>(
    `/api/v1/projects/${config.projectId}/knowledge/sources/counts`,
    config
  )
  const n = (k: string): number => (typeof raw?.[k] === 'number' ? (raw[k] as number) : 0)
  const counts = {
    pending: n('pending'),
    processing: n('processing'),
    processed: n('processed'),
    skipped: n('skipped'),
    dead: n('dead'),
  }
  // Absent flags (an older backend) are treated as on / not paused, so the tool degrades to counts only.
  const enabled = raw?.['knowledgeEnabled'] !== false
  const librarianPaused = raw?.['librarianPaused'] === true
  const parts: string[] = []
  if (!enabled) parts.push('Knowledge is off')
  if (enabled && librarianPaused) parts.push('librarian paused — nothing will be filed until it is resumed')
  if (counts.pending) parts.push(`${counts.pending} waiting`)
  if (counts.processing) parts.push(`${counts.processing} filing`)
  if (counts.dead) parts.push(`${counts.dead} needs attention`)
  if (counts.skipped) parts.push(`${counts.skipped} not filed`)
  if (counts.processed) parts.push(`${counts.processed} filed`)
  return { ...counts, enabled, librarianPaused, summary: parts.length ? parts.join(', ') : 'Inbox is empty' }
}
