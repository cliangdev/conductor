import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Config } from '../mcp/config.js'

vi.mock('../mcp/api.js', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiPostWithStatus: vi.fn(),
}))

import { apiGet, apiPost, apiPut } from '../mcp/api.js'
import {
  listKnowledgePageRevisions, readKnowledgePageRevision, compareKnowledgePageRevisions,
  restoreKnowledgePageRevision, nameKnowledgePageRevision, KNOWLEDGE_REVISION_TOOLS, findKnowledgeRevisionHandler,
} from '../mcp/tools/knowledge-revisions.js'
import { writeKnowledgePages } from '../mcp/tools/knowledge.js'
import { CONTENT_NOTICE, MAX_DIFF_CHARS } from '../mcp/tools/documents/versions.js'

const mockGet = vi.mocked(apiGet)
const mockPost = vi.mocked(apiPost)
const mockPut = vi.mocked(apiPut)

const config: Config = { apiKey: 'k', projectId: 'proj-1', projectName: 'P', email: 'e@x.test', apiUrl: 'https://api.test' }
const BASE = '/api/v1/projects/proj-1/knowledge/revisions'
const PATH = 'notes/plan.md'
const Q = `?path=${encodeURIComponent(PATH)}`

const row = (n: number, extra: Record<string, unknown> = {}) => ({
  version: n, changeKind: 'UPDATE', author: 'Ada', authorId: 'u1', source: 'web', contentHash: `hash-${n}`,
  sizeBytes: 10 * n, name: null, restoredFrom: null, createdAt: '2026-02-01T00:00:00Z', ...extra,
})

/** Serves each revision's detail by version number. */
function serve(contents: Record<number, string | null>) {
  mockGet.mockImplementation(async (url: string) => {
    const m = new RegExp(`^${BASE}/(\\d+)\\?path=`).exec(url)
    if (m) return { ...row(Number(m[1])), path: PATH, content: contents[Number(m[1])] }
    throw new Error(`unexpected GET ${url}`)
  })
}

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); mockPut.mockReset() })

describe('list_knowledge_page_revisions', () => {
  it('TP-65 asks for 50 per page and returns the metadata with nextCursor, never content', async () => {
    mockGet.mockResolvedValueOnce({ revisions: [row(51, { content: 'leak', name: 'Approved', restoredFrom: 3 }), row(50)], nextCursor: '50' })

    const out = await listKnowledgePageRevisions({ path: PATH }, config) as any

    expect(mockGet).toHaveBeenCalledWith(`${BASE}${Q}&limit=50`, config)
    expect(out.path).toBe(PATH)
    expect(out.nextCursor).toBe('50')
    expect(out.revisions[0]).toMatchObject({ version: 51, author: 'Ada', source: 'web', contentHash: 'hash-51', name: 'Approved', restoredFrom: 3 })
    expect(JSON.stringify(out)).not.toContain('leak')
  })

  it('passes the cursor and named filter on', async () => {
    mockGet.mockResolvedValueOnce({ revisions: [], nextCursor: null })

    const out = await listKnowledgePageRevisions({ path: PATH, cursor: '50', named: true }, config) as any

    expect(mockGet).toHaveBeenCalledWith(`${BASE}${Q}&limit=50&cursor=50&named=true`, config)
    expect(out.nextCursor).toBeNull()
  })

  it('requires a path', async () => {
    await expect(listKnowledgePageRevisions({ path: '' }, config)).rejects.toThrow('path is required')
  })
})

describe('read_knowledge_page_revision', () => {
  it('TP-65 honours offset and limit like read_document, and TP-95 carries the notice', async () => {
    serve({ 3: 'a\nb\nc\nd' })
    const out = await readKnowledgePageRevision({ path: PATH, version: 3, offset: 2, limit: 2 }, config) as any
    expect(out.content).toBe('     2\tb\n     3\tc')
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('returns a small revision whole and raw, with its metadata', async () => {
    serve({ 3: 'hello' })
    const out = await readKnowledgePageRevision({ path: PATH, version: 3 }, config) as any
    expect(out.content).toBe('hello')
    expect(out.revision).toMatchObject({ version: 3, contentHash: 'hash-3' })
    expect(out.revision.content).toBeUndefined()
    expect(out.partial).toBeUndefined()
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('TP-65 cuts a large revision at the cap with nextOffset, still with the notice', async () => {
    serve({ 3: Array.from({ length: 5_000 }, () => 'y'.repeat(100)).join('\n') })
    const out = await readKnowledgePageRevision({ path: PATH, version: 3 }, config) as any
    expect(out.partial).toBe(true)
    expect(out.nextOffset).toBeGreaterThan(1)
    expect(out.notice).toContain('PARTIAL')
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('rejects a bad version and explains a 404 without claiming the page is missing', async () => {
    await expect(readKnowledgePageRevision({ path: PATH, version: 0 }, config)).rejects.toThrow('version must be')
    mockGet.mockRejectedValueOnce(Object.assign(new Error('nope'), { status: 404 }))
    await expect(readKnowledgePageRevision({ path: PATH, version: 9 }, config)).rejects.toThrow(/not found.*Do not assume/)
  })
})

describe('compare_knowledge_page_revisions', () => {
  it('TP-65 returns a unified diff with counts, and TP-95 the notice', async () => {
    serve({ 3: 'one\ntwo\nthree\n', 9: 'one\n2\nthree\nfour\n' })
    const out = await compareKnowledgePageRevisions({ path: PATH, from: 3, to: 9 }, config) as any
    expect(out).toMatchObject({ path: PATH, compared: true, added: 2, removed: 1, truncated: false })
    expect(out.diff).toBe('--- version 3\n+++ version 9\n@@ -1,3 +1,4 @@\n one\n-two\n+2\n three\n+four\n')
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('TP-65 caps a diff over 50,000 characters with whole-diff counts and a truncation notice', async () => {
    const lines = (p: string) => Array.from({ length: 1_200 }, (_, i) => `${p} line ${i} ${'x'.repeat(40)}`).join('\n') + '\n'
    serve({ 3: lines('old'), 9: lines('new') })
    const out = await compareKnowledgePageRevisions({ path: PATH, from: 3, to: 9 }, config) as any
    expect(out.truncated).toBe(true)
    expect(out.diff.length).toBeLessThanOrEqual(MAX_DIFF_CHARS)
    expect(out.added).toBe(1_200)
    expect(out.removed).toBe(1_200)
    expect(out.notice).toMatch(/TRUNCATED.*read_knowledge_page_revision/)
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('reports a revision over 2 MB or without text instead of diffing', async () => {
    serve({ 1: 'x'.repeat(2 * 1024 * 1024 + 1), 2: 'y' })
    const big = await compareKnowledgePageRevisions({ path: PATH, from: 1, to: 2 }, config) as any
    expect(big.compared).toBe(false)
    expect(big.notice).toContain('2 MB')
    serve({ 1: null, 2: 'y' })
    const none = await compareKnowledgePageRevisions({ path: PATH, from: 1, to: 2 }, config) as any
    expect(none.compared).toBe(false)
  })
})

describe('restore_knowledge_page_revision', () => {
  it('TP-65 refuses without a base version and calls nothing', async () => {
    await expect(restoreKnowledgePageRevision({ path: PATH, version: 1, baseVersion: undefined as unknown as number }, config))
      .rejects.toThrow(/baseVersion is required/)
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('AC-P0-7.4 with the current version returns the new version number', async () => {
    mockPost.mockResolvedValue({ path: PATH, version: 3, contentHash: 'h1', alreadyCurrent: false, revision: row(3, { source: 'agent', restoredFrom: 1 }) })

    const out = await restoreKnowledgePageRevision({ path: PATH, version: 1, baseVersion: 2 }, config) as any

    expect(mockPost).toHaveBeenCalledWith(`${BASE}/1/restore${Q}`, { baseVersion: 2 }, config)
    expect(out).toMatchObject({ path: PATH, restoredFrom: 1, alreadyCurrent: false, newVersion: 3 })
    expect(out.revision).toMatchObject({ version: 3, source: 'agent', restoredFrom: 1 })
    expect(out.content).toBeUndefined()
  })

  it('reports alreadyCurrent with no new version', async () => {
    mockPost.mockResolvedValue({ path: PATH, version: 2, alreadyCurrent: true, revision: null })
    const out = await restoreKnowledgePageRevision({ path: PATH, version: 1, baseVersion: 2 }, config) as any
    expect(out).toMatchObject({ alreadyCurrent: true, newVersion: null, revision: null })
  })

  it('AC-P0-7.4 a stale version is a 409 that names the current version', async () => {
    mockPost.mockRejectedValue(Object.assign(new Error('conflict'), { status: 409, conflicts: [{ path: PATH, currentVersion: 5, currentContent: 'x' }] }))

    const err = await restoreKnowledgePageRevision({ path: PATH, version: 1, baseVersion: 2 }, config).catch(e => e)

    expect(err.status).toBe(409)
    expect(err.currentVersion).toBe(5)
    expect(err.message).toContain('baseVersion 5')
    expect(err.message).toContain('nothing was restored')
  })

  it('explains 403 and 404', async () => {
    mockPost.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 403 }))
    await expect(restoreKnowledgePageRevision({ path: PATH, version: 1, baseVersion: 2 }, config)).rejects.toThrow(/Editor role/)
    mockPost.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    await expect(restoreKnowledgePageRevision({ path: PATH, version: 1, baseVersion: 2 }, config)).rejects.toThrow(/not found/)
  })
})

describe('name_knowledge_page_revision', () => {
  it('PUTs the name and returns the revision metadata', async () => {
    mockPut.mockResolvedValue(row(1, { name: 'Approved' }))
    const out = await nameKnowledgePageRevision({ path: PATH, version: 1, name: 'Approved' }, config) as any
    expect(mockPut).toHaveBeenCalledWith(`${BASE}/1/name${Q}`, { name: 'Approved' }, config)
    expect(out.revision).toMatchObject({ version: 1, name: 'Approved' })
  })

  it('explains a 422, a 403 and a 404', async () => {
    mockPut.mockRejectedValueOnce(Object.assign(new Error('too long'), { status: 422 }))
    await expect(nameKnowledgePageRevision({ path: PATH, version: 1, name: 'x' }, config)).rejects.toThrow(/old name is unchanged/)
    mockPut.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 403 }))
    await expect(nameKnowledgePageRevision({ path: PATH, version: 1, name: 'x' }, config)).rejects.toThrow(/Editor role/)
    mockPut.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    await expect(nameKnowledgePageRevision({ path: PATH, version: 1, name: 'x' }, config)).rejects.toThrow(/not found/)
  })
})

describe('registration', () => {
  it('exposes list, read, compare, restore and name under their tool names', () => {
    expect(KNOWLEDGE_REVISION_TOOLS.map(t => t.name)).toEqual([
      'list_knowledge_page_revisions', 'read_knowledge_page_revision', 'compare_knowledge_page_revisions',
      'restore_knowledge_page_revision', 'name_knowledge_page_revision',
    ])
    for (const t of KNOWLEDGE_REVISION_TOOLS) expect(findKnowledgeRevisionHandler(t.name)).toBeTypeOf('function')
    expect(findKnowledgeRevisionHandler('constructor')).toBeUndefined()
  })
})

describe('write_knowledge_pages conflicts from a real ApiError', () => {
  it('reads the problem\'s conflicts field, since the error message is only the one-line detail', async () => {
    mockPost.mockRejectedValueOnce(Object.assign(new Error('Conflicting knowledge page writes: a.md'), {
      status: 409, conflicts: [{ path: 'a.md', currentVersion: 4, currentContent: '# Current' }],
    }))
    const out = await writeKnowledgePages({ writes: [{ path: 'a.md', content: 'x', baseVersion: 1 }] }, config) as any
    expect(out.conflict).toBe(true)
    expect(out.conflicts).toEqual([{ path: 'a.md', currentVersion: 4, currentContent: '# Current' }])
  })
})
