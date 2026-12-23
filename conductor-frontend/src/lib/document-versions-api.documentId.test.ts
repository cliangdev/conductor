import { describe, it, expect, vi, beforeEach } from 'vitest'

const apiPost = vi.fn()
const apiPut = vi.fn()
vi.mock('@/lib/api', () => ({ apiGet: vi.fn(), apiPost: (...a: unknown[]) => apiPost(...a), apiPut: (...a: unknown[]) => apiPut(...a) }))

import { nameWorkItemDocumentVersion, restoreWorkItemDocumentVersion } from './document-versions-api'

describe('version writes name the document they mean (COND-193)', () => {
  beforeEach(() => { apiPost.mockReset().mockResolvedValue({}); apiPut.mockReset().mockResolvedValue({}) })

  it('restore sends the document id with the base hash', async () => {
    await restoreWorkItemDocumentVersion('p', 'w', 'notes.md', 3, 'h1', 'tok', 'doc-1')
    expect(apiPost).toHaveBeenCalledWith('/api/v2/projects/p/work-items/w/documents/notes.md/versions/3/restore',
      { baseContentHash: 'h1', documentId: 'doc-1' }, 'tok')
  })

  it('naming a version sends the document id with the name', async () => {
    await nameWorkItemDocumentVersion('p', 'w', 'notes.md', 3, 'Final', 'tok', 'doc-1')
    expect(apiPut).toHaveBeenCalledWith('/api/v2/projects/p/work-items/w/documents/notes.md/versions/3/name',
      { name: 'Final', documentId: 'doc-1' }, 'tok')
  })
})
