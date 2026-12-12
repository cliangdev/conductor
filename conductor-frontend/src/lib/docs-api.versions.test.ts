import { describe, it, expect, vi, beforeEach } from 'vitest'

const { apiGet, apiPost, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => ({ apiGet, apiPost, apiPut, apiPatch: vi.fn(), apiDelete: vi.fn() }))

import { listDocVersionPage, restoreDocVersion, nameDocVersion } from './docs-api'

const row = {
  id: 'v-uuid', versionNumber: 4, authorId: null, authorName: 'Claude', source: 'restore', restoredFrom: 2,
  name: 'Final', sizeBytes: 12, contentHash: 'h', createdAt: '2026-12-01T12:00:00Z',
}

describe('docs-api version calls', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lists with a limit (so the server pages) and maps rows to version summaries', async () => {
    apiGet.mockResolvedValue({ versions: [row], nextCursor: 'c2' })
    const page = await listDocVersionPage('p', 'd', 't', 'c1', true)
    expect(apiGet).toHaveBeenCalledWith('/api/v1/projects/p/docs/d/versions?limit=50&named=true&cursor=c1', 't')
    expect(page.nextCursor).toBe('c2')
    expect(page.versions[0]).toMatchObject({
      id: 'v-uuid', number: 4, author: { userId: null, label: 'Claude' }, source: 'restore', restoredFrom: 2, name: 'Final',
    })
  })

  it('restores with the base hash and identifies the web client', async () => {
    apiPost.mockResolvedValue({ alreadyCurrent: false, version: row })
    const result = await restoreDocVersion('p', 'd', 'v-uuid', 'hash9', 't')
    expect(apiPost).toHaveBeenCalledWith(
      '/api/v1/projects/p/docs/d/versions/v-uuid/restore', { baseContentHash: 'hash9' }, 't', { 'X-Conductor-Client': 'web' })
    expect(result.version?.number).toBe(4)
  })

  it('names a version by id', async () => {
    apiPut.mockResolvedValue(row)
    await nameDocVersion('p', 'd', 'v-uuid', 'Final', 't')
    expect(apiPut).toHaveBeenCalledWith('/api/v1/projects/p/docs/d/versions/v-uuid/name', { name: 'Final' }, 't')
  })
})
