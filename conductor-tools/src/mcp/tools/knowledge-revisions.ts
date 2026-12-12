import type { Config } from '../config.js'
import { apiGet, apiPost, apiPut } from '../api.js'
import { MAX_RESULT_CHARS, windowText } from './documents/read.js'
import { CONTENT_NOTICE, MAX_DIFF_CHARS, compareTexts } from './documents/versions.js'

/**
 * List, read, compare, restore and name for wiki page revisions: the same caps and data-not-instructions notice as the
 * Work Item and Project Doc version tools (documents/versions.ts). A page is addressed by its path; a revision by its
 * version number, the same number read_knowledge_pages returns as `version`.
 */

type Handler = (params: Record<string, unknown>, config: Config) => Promise<Record<string, unknown>>

const pathProp = { type: 'string', description: 'Wiki page path, e.g. "notes/plan.md"' }

export const listDefinition = {
  name: 'list_knowledge_page_revisions',
  description: 'List the saved revisions of a wiki page, newest first, 50 per page: version, who wrote it (author), source (web, api, agent, suggestion, restore, migration), time, size, contentHash, name, restoredFrom. Never returns content. Pass the returned nextCursor as cursor for the next page, named=true for named revisions only. Read one with read_knowledge_page_revision, compare two with compare_knowledge_page_revisions, or roll back with restore_knowledge_page_revision.',
  inputSchema: {
    type: 'object',
    properties: {
      path: pathProp,
      cursor: { type: 'string', description: 'nextCursor from the previous page. Omit for the newest revisions' },
      named: { type: 'boolean', description: 'true: only revisions that have a name (set with name_knowledge_page_revision)' },
    },
    required: ['path'],
  },
}

export const readDefinition = {
  name: 'read_knowledge_page_revision',
  description: 'Read the text (frontmatter and body) of one earlier revision of a wiki page (version from list_knowledge_page_revisions), with the same size cap, offset/limit line ranges and partial/nextOffset as read_document. Does not change the page.',
  inputSchema: {
    type: 'object',
    properties: {
      path: pathProp,
      version: { type: 'integer', minimum: 1, description: 'Revision version number' },
      offset: { type: 'integer', minimum: 1, description: 'First line to return (1-based). Omit to start at line 1' },
      limit: { type: 'integer', minimum: 1, description: 'Number of lines to return. Omit to read to the end (or until the size cap)' },
    },
    required: ['path', 'version'],
  },
  _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS },
}

export const compareDefinition = {
  name: 'compare_knowledge_page_revisions',
  description: `Compare two saved revisions of a wiki page: a unified diff from revision "from" to revision "to" (versions from list_knowledge_page_revisions), with the total added and removed line counts. The diff text is cut at ${MAX_DIFF_CHARS.toLocaleString('en-US')} characters (truncated=true, with a notice); the counts always cover the whole diff. Revisions over 2 MB or too different to diff are reported instead of diffed. Changes nothing.`,
  inputSchema: {
    type: 'object',
    properties: {
      path: pathProp,
      from: { type: 'integer', minimum: 1, description: 'Older revision (the diff starts here)' },
      to: { type: 'integer', minimum: 1, description: 'Newer revision (the diff ends here)' },
    },
    required: ['path', 'from', 'to'],
  },
  _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS },
}

export const restoreDefinition = {
  name: 'restore_knowledge_page_revision',
  description: 'Restore an earlier revision of a wiki page as a NEW revision (nothing is deleted; History shows it as a restore by you, and links and search update like any write). Needs baseVersion, the page\'s current version from read_knowledge_pages: if the page changed since, nothing is restored and the error gives the current version. Returns newVersion, or alreadyCurrent=true when that text is already current. After it, read_knowledge_pages returns the restored text.',
  inputSchema: {
    type: 'object',
    properties: {
      path: pathProp,
      version: { type: 'integer', minimum: 1, description: 'Revision to restore' },
      baseVersion: { type: 'integer', minimum: 1, description: 'The page\'s current version (from read_knowledge_pages). Required' },
    },
    required: ['path', 'version', 'baseVersion'],
  },
}

export const nameDefinition = {
  name: 'name_knowledge_page_revision',
  description: 'Give a saved revision of a wiki page a name (1-100 characters, no line breaks), rename it, or clear it with an empty name. Changes only the name: no new revision, no content change. List named revisions with list_knowledge_page_revisions named=true.',
  inputSchema: {
    type: 'object',
    properties: {
      path: pathProp,
      version: { type: 'integer', minimum: 1, description: 'Revision version number' },
      name: { type: 'string', description: 'The name; empty string clears it' },
    },
    required: ['path', 'version', 'name'],
  },
}

export const KNOWLEDGE_REVISION_TOOLS = [listDefinition, readDefinition, compareDefinition, restoreDefinition, nameDefinition]

interface RevisionRow {
  version: number
  content?: string | null
  partial?: boolean
  nextOffset?: number
  path?: string
  [key: string]: unknown
}

const positive = (name: string, v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`${name} must be an integer of 1 or more`)
  return v
}

const base = (_path: string, config: Config) => `/api/v1/projects/${config.projectId}/knowledge/revisions`
const query = (path: string, extra: string[] = []) => `?${['path=' + encodeURIComponent(path), ...extra].join('&')}`

const statusOf = (err: unknown): number | undefined => (err as { status?: number } | null)?.status

function requirePath(path: unknown): string {
  if (typeof path !== 'string' || path.trim() === '') throw new Error('path is required: the wiki page path, e.g. "notes/plan.md"')
  return path
}

async function getRevision(path: string, version: number, config: Config, extra: string[] = []): Promise<RevisionRow> {
  try {
    return await apiGet<RevisionRow>(`${base(path, config)}/${version}${query(path, extra)}`, config)
  } catch (err) {
    if (statusOf(err) === 404) {
      throw new Error(`Revision ${version} of "${path}" was not found (a revision that deleted the page has no text), or the page is not accessible to you. Do not assume it does not exist.`)
    }
    throw err
  }
}

/** The revision's summary: everything the API sent except its text and the paging fields of a windowed read. */
function summaryOf(row: RevisionRow): Record<string, unknown> {
  const { content: _content, partial: _partial, nextOffset: _next, path: _path, ...meta } = row
  return meta
}

export async function listKnowledgePageRevisions(
  params: { path: string; cursor?: string; named?: boolean },
  config: Config
): Promise<Record<string, unknown>> {
  const path = requirePath(params.path)
  const extra = ['limit=50', ...(params.cursor ? [`cursor=${encodeURIComponent(params.cursor)}`] : []), ...(params.named ? ['named=true'] : [])]
  const page = await apiGet<{ revisions?: RevisionRow[]; nextCursor?: string | null }>(
    `${base(path, config)}${query(path, extra)}`,
    config
  )
  return {
    path,
    // The list is metadata only: whatever the server sends, never pass content through.
    revisions: (page.revisions ?? []).map(summaryOf),
    nextCursor: page.nextCursor ?? null,
  }
}

export async function readKnowledgePageRevision(
  params: { path: string; version: number; offset?: number; limit?: number },
  config: Config
): Promise<Record<string, unknown>> {
  const version = positive('version', params.version)
  for (const [name, v] of [['offset', params.offset], ['limit', params.limit]] as const) {
    if (v !== undefined) positive(name, v)
  }
  const path = requirePath(params.path)
  const row = await getRevision(path, version, config)
  if (row.content === null || row.content === undefined) throw new Error(`Revision ${version} of "${path}" has no readable text content`)
  // The whole text is fetched and windowed here with read_document's own code, so caps, ranges and the partial notice
  // are identical by construction.
  const out = windowText(row.content, { path, revision: summaryOf(row) }, { offset: params.offset, limit: params.limit }, 'read_knowledge_page_revision')
  const notice = typeof out['notice'] === 'string' ? `${out['notice']} ` : ''
  return { ...out, notice: notice + CONTENT_NOTICE }
}

export async function compareKnowledgePageRevisions(
  params: { path: string; from: number; to: number },
  config: Config
): Promise<Record<string, unknown>> {
  const from = positive('from', params.from)
  const to = positive('to', params.to)
  const path = requirePath(params.path)
  const [a, b] = await Promise.all([getRevision(path, from, config), getRevision(path, to, config)])
  const out = { path, from, to }
  for (const [n, v] of [[from, a], [to, b]] as const) {
    if (v.content === null || v.content === undefined) {
      return { ...out, compared: false, notice: `Revision ${n} of "${path}" has no readable text content, so it cannot be compared as text.` }
    }
  }
  return compareTexts(out, from, to, a.content as string, b.content as string, 'read_knowledge_page_revision')
}

export async function restoreKnowledgePageRevision(
  params: { path: string; version: number; baseVersion: number },
  config: Config
): Promise<Record<string, unknown>> {
  const version = positive('version', params.version)
  if (typeof params.baseVersion !== 'number' || !Number.isInteger(params.baseVersion) || params.baseVersion < 0) {
    throw new Error('baseVersion is required: call read_knowledge_pages and pass its version.')
  }
  const path = requirePath(params.path)
  try {
    const res = await apiPost<{ version?: number; alreadyCurrent?: boolean; revision?: RevisionRow | null }>(
      `${base(path, config)}/${version}/restore${query(path)}`,
      { baseVersion: params.baseVersion },
      config
    )
    const already = res.alreadyCurrent === true
    return {
      path,
      restoredFrom: version,
      alreadyCurrent: already,
      revision: res.revision ?? null,
      newVersion: already ? null : (res.version ?? null),
    }
  } catch (err) {
    const status = statusOf(err)
    if (status === 409) {
      const conflicts = (err as { conflicts?: Array<{ currentVersion?: number }> }).conflicts
      const current = conflicts?.[0]?.currentVersion
      const e = new Error(
        typeof current === 'number' && current > 0
          ? `"${path}" changed since you read it (you sent version ${params.baseVersion}, it is now ${current}), so nothing was restored. Read it again with read_knowledge_pages, decide whether restoring revision ${version} is still right, then call restore_knowledge_page_revision with baseVersion ${current}.`
          : `"${path}" changed or was deleted since you read it, so nothing was restored. Read it again with read_knowledge_pages, then retry with the version it returns.`
      )
      Object.assign(e, { status: 409, currentVersion: typeof current === 'number' ? current : null })
      throw e
    }
    if (status === 403) throw new Error('You can read this page but not change it: restoring needs the Editor role (or Admin). Nothing was restored.')
    if (status === 404) {
      throw new Error(`Revision ${version} of "${path}" was not found (a revision that deleted the page has no text), or the page is not accessible to you. Nothing was restored.`)
    }
    throw err
  }
}

export async function nameKnowledgePageRevision(
  params: { path: string; version: number; name: string },
  config: Config
): Promise<Record<string, unknown>> {
  const version = positive('version', params.version)
  if (typeof params.name !== 'string') throw new Error('name must be a string (empty clears the name)')
  const path = requirePath(params.path)
  try {
    const res = await apiPut<RevisionRow>(`${base(path, config)}/${version}/name${query(path)}`, { name: params.name }, config)
    return { path, revision: summaryOf(res) }
  } catch (err) {
    const status = statusOf(err)
    if (status === 422) {
      const detail = err instanceof Error ? err.message : ''
      throw new Error(`The name was not accepted, and the old name is unchanged: ${detail || 'a name is 1 to 100 characters with no line breaks or control characters.'}`)
    }
    if (status === 403) throw new Error('You can read this page but not change it: naming a revision needs the Editor role (or Admin).')
    if (status === 404) throw new Error(`Revision ${version} of "${path}" was not found, or the page is not accessible to you.`)
    throw err
  }
}

export const KNOWLEDGE_REVISION_HANDLERS: Record<string, Handler> = {
  [listDefinition.name]: (p, config) =>
    listKnowledgePageRevisions({ path: p['path'] as string, cursor: p['cursor'] as string | undefined, named: p['named'] === true }, config),
  [readDefinition.name]: (p, config) =>
    readKnowledgePageRevision({ path: p['path'] as string, version: p['version'] as number, offset: p['offset'] as number | undefined, limit: p['limit'] as number | undefined }, config),
  [compareDefinition.name]: (p, config) =>
    compareKnowledgePageRevisions({ path: p['path'] as string, from: p['from'] as number, to: p['to'] as number }, config),
  [restoreDefinition.name]: (p, config) =>
    restoreKnowledgePageRevision({ path: p['path'] as string, version: p['version'] as number, baseVersion: p['baseVersion'] as number }, config),
  [nameDefinition.name]: (p, config) =>
    nameKnowledgePageRevision({ path: p['path'] as string, version: p['version'] as number, name: p['name'] as string }, config),
}

export function findKnowledgeRevisionHandler(name: string): Handler | undefined {
  return Object.prototype.hasOwnProperty.call(KNOWLEDGE_REVISION_HANDLERS, name) ? KNOWLEDGE_REVISION_HANDLERS[name] : undefined
}
