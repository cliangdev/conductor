import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', async () => {
  const actual = await vi.importActual<typeof import('../mcp/api.js')>('../mcp/api.js')
  return { ...actual, apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }
})

import {
  compareHandler, restoreHandler, nameHandler, listHandler, CONTENT_NOTICE, MAX_DIFF_CHARS,
} from '../mcp/tools/documents/versions.js'
import { apiGet, apiPost, apiPut, ApiError } from '../mcp/api.js'
import { diffLines, toLines, MAX_EDIT_DISTANCE } from '../lib/line-diff.js'
import type { Config } from '../mcp/config.js'

const mockGet = vi.mocked(apiGet)
const mockPost = vi.mocked(apiPost)
const mockPut = vi.mocked(apiPut)
const config = { apiKey: 'k', projectId: 'p1', apiUrl: 'http://x' } as Config
const base = '/api/v2/projects/p1/work-items/w1/documents/a.md/versions'

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); mockPut.mockReset() })

function serveVersions(contents: Record<number, string | null>) {
  mockGet.mockImplementation(async (path: string) => {
    const n = Number(path.split('/').pop())
    return { version: { number: n }, content: contents[n] }
  })
}

describe('compare_document_versions', () => {
  it('returns a unified diff with added and removed counts and the data notice', async () => {
    serveVersions({ 3: 'one\ntwo\nthree\n', 9: 'one\n2\nthree\nfour\n' })

    const out = await compareHandler({ issueId: 'w1', filename: 'a.md', from: 3, to: 9 }, config) as any

    expect(mockGet).toHaveBeenCalledWith(`${base}/3`, config)
    expect(mockGet).toHaveBeenCalledWith(`${base}/9`, config)
    expect(out).toMatchObject({ compared: true, added: 2, removed: 1, truncated: false })
    expect(out.diff).toBe('--- version 3\n+++ version 9\n@@ -1,3 +1,4 @@\n one\n-two\n+2\n three\n+four\n')
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('TP-34 caps a diff over 50,000 characters, with whole-diff counts and a truncation notice', async () => {
    const lines = (p: string) => Array.from({ length: 1_200 }, (_, i) => `${p} line ${i} ${'x'.repeat(40)}`).join('\n') + '\n'
    serveVersions({ 3: lines('old'), 9: lines('new') })

    const out = await compareHandler({ issueId: 'w1', filename: 'a.md', from: 3, to: 9 }, config) as any

    expect(out.truncated).toBe(true)
    expect(out.diff.length).toBeLessThanOrEqual(MAX_DIFF_CHARS)
    expect(out.diff.length).toBeGreaterThan(MAX_DIFF_CHARS - 200)
    expect(out.added).toBe(1_200)
    expect(out.removed).toBe(1_200)
    expect(out.notice).toMatch(/TRUNCATED.*first/)
    expect(out.notice).toContain(CONTENT_NOTICE)
  })

  it('reports two versions with no text, or over 2 MB, instead of diffing', async () => {
    serveVersions({ 1: null, 2: 'x' })
    const binary = await compareHandler({ issueId: 'w1', filename: 'a.md', from: 1, to: 2 }, config) as any
    expect(binary).toMatchObject({ compared: false })
    expect(binary.notice).toMatch(/Version 1 .*no readable text/)

    serveVersions({ 1: 'a'.repeat(2 * 1024 * 1024 + 1), 2: 'b' })
    const big = await compareHandler({ issueId: 'w1', filename: 'a.md', from: 1, to: 2 }, config) as any
    expect(big).toMatchObject({ compared: false })
    expect(big.notice).toMatch(/over 2 MB/)
  })

  it('does not stall on two unrelated large versions: too different to diff, with line counts', async () => {
    const mk = (p: string) => Array.from({ length: 30_000 }, (_, i) => `${p}${i}`).join('\n')
    serveVersions({ 1: mk('a'), 2: mk('b') })
    const started = Date.now()

    const out = await compareHandler({ issueId: 'w1', filename: 'a.md', from: 1, to: 2 }, config) as any

    expect(out.compared).toBe(false)
    expect(out.notice).toMatch(/Too different.*30000 lines.*30000 lines/)
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('explains an unknown version and rejects bad numbers', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('nf'), { status: 404 }))
    await expect(compareHandler({ issueId: 'w1', filename: 'a.md', from: 3, to: 9 }, config)).rejects.toThrow(/Version 3 .* not found/)
    await expect(compareHandler({ issueId: 'w1', filename: 'a.md', from: 0, to: 9 }, config)).rejects.toThrow('from must be')
  })
})

describe('line diff', () => {
  it('handles empty sides, identical text and a cap-sized difference', () => {
    expect(diffLines([], [])).toMatchObject({ tooDifferent: false, added: 0, removed: 0 })
    expect(diffLines([], ['a'])).toMatchObject({ added: 1, removed: 0 })
    expect(diffLines(['a', 'b'], ['a', 'b'])).toMatchObject({ added: 0, removed: 0 })
    const many = Array.from({ length: MAX_EDIT_DISTANCE }, (_, i) => `l${i}`)
    expect(diffLines(many, []).tooDifferent).toBe(false)
    expect(diffLines([...many, 'extra'], []).tooDifferent).toBe(true)
    expect(toLines('a\nb\n')).toEqual(['a', 'b'])
  })
})

describe('line diff correctness', () => {
  it('its ops rebuild both sides for random edits', () => {
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    for (let round = 0; round < 40; round++) {
      const from = Array.from({ length: rnd(40) }, () => `l${rnd(8)}`)
      const to = Array.from({ length: rnd(40) }, () => `l${rnd(8)}`)
      const d = diffLines(from, to)
      if (d.tooDifferent) throw new Error('unexpected')
      expect(d.ops.filter(o => o.kind !== '+').map(o => o.line)).toEqual(from)
      expect(d.ops.filter(o => o.kind !== '-').map(o => o.line)).toEqual(to)
    }
  })
})

describe('restore_document_version', () => {
  it('TP-35 passes a 409 through with the current hash and restores nothing', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(409, 'Document changed', { currentContentHash: 'cur-hash' }))

    const err = await restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: 'stale' }, config)
      .catch(e => e)

    expect(err.message).toMatch(/nothing was restored/)
    expect(err.message).toContain('cur-hash')
    expect(err.status).toBe(409)
    expect(err.currentContentHash).toBe('cur-hash')
    expect(mockPost).toHaveBeenCalledWith(`${base}/3/restore`, { baseContentHash: 'stale' }, config)
  })

  it('TP-175 a 409 that names a renamed document says so, not "changed, retry with this hash" at the old name', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(409, 'This document was renamed to log.md',
      { currentFilename: 'log.md', currentContentHash: 'renamed-hash' }))

    const err = await restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: 'old' }, config)
      .catch(e => e)

    expect(err.message).toContain('a.md was renamed to log.md')
    expect(err.message).toContain('nothing was restored')
    expect(err.message).not.toContain('renamed-hash')
    expect(err.status).toBe(409)
    expect(err.currentFilename).toBe('log.md')
  })

  it('TP-35 with the current hash returns the new version number', async () => {
    mockPost.mockResolvedValueOnce({ version: { number: 10, source: 'agent', restoredFrom: 3 }, alreadyCurrent: false })

    const out = await restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: 'cur-hash' }, config) as any

    expect(out).toMatchObject({ newVersion: 10, restoredFrom: 3, alreadyCurrent: false })
  })

  it('says so when the content is already current, and requires the hash', async () => {
    mockPost.mockResolvedValueOnce({ alreadyCurrent: true })
    const out = await restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: 'h' }, config) as any
    expect(out).toMatchObject({ alreadyCurrent: true, newVersion: null })
    await expect(restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: '' }, config)).rejects.toThrow(/baseContentHash is required/)
    expect(mockPost).toHaveBeenCalledTimes(1)
  })

  it('explains 403 and 404 plainly', async () => {
    mockPost.mockRejectedValueOnce(new ApiError(403, 'no'))
    await expect(restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: 'h' }, config)).rejects.toThrow(/Editor role/)
    mockPost.mockRejectedValueOnce(new ApiError(404, 'no'))
    await expect(restoreHandler({ issueId: 'w1', filename: 'a.md', version: 3, baseContentHash: 'h' }, config)).rejects.toThrow(/Version 3 .* not found/)
  })
})

describe('name_document_version', () => {
  it('TP-38 names a version, then list named:true asks for named versions only', async () => {
    mockPut.mockResolvedValueOnce({ number: 3, name: 'Final' })
    const named = await nameHandler({ issueId: 'w1', filename: 'a.md', version: 3, name: 'Final' }, config) as any
    expect(mockPut).toHaveBeenCalledWith(`${base}/3/name`, { name: 'Final' }, config)
    expect(named.version.name).toBe('Final')

    mockGet.mockResolvedValueOnce({ versions: [{ number: 3, name: 'Final' }], nextCursor: null })
    const listed = await listHandler({ issueId: 'w1', filename: 'a.md', named: true }, config) as any
    expect(mockGet).toHaveBeenCalledWith(`${base}?named=true`, config)
    expect(listed.versions).toEqual([{ number: 3, name: 'Final' }])

    mockGet.mockResolvedValueOnce({ versions: [], nextCursor: null })
    await listHandler({ issueId: 'w1', filename: 'a.md', named: true, cursor: 'c1' }, config)
    expect(mockGet).toHaveBeenLastCalledWith(`${base}?cursor=c1&named=true`, config)
  })

  it('an empty name clears it', async () => {
    mockPut.mockResolvedValueOnce({ number: 3, name: null })
    await nameHandler({ issueId: 'w1', filename: 'a.md', version: 3, name: '' }, config)
    expect(mockPut).toHaveBeenCalledWith(`${base}/3/name`, { name: '' }, config)
  })

  it('explains 422 and 403 plainly', async () => {
    mockPut.mockRejectedValueOnce(new ApiError(422, 'A version name is at most 100 characters.'))
    await expect(nameHandler({ issueId: 'w1', filename: 'a.md', version: 3, name: 'x' }, config))
      .rejects.toThrow(/old name is unchanged: A version name is at most 100 characters/)
    mockPut.mockRejectedValueOnce(new ApiError(403, 'no'))
    await expect(nameHandler({ issueId: 'w1', filename: 'a.md', version: 3, name: 'x' }, config)).rejects.toThrow(/Editor role/)
  })
})
