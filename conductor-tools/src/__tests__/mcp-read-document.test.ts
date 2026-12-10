import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', () => ({
  apiGet: vi.fn(),
}))

import { handler } from '../mcp/tools/documents/read.js'
import { apiGet } from '../mcp/api.js'
import type { Config } from '../mcp/config.js'

const mockGet = vi.mocked(apiGet)
const config = { apiKey: 'k', projectId: 'p1', apiUrl: 'http://x' } as Config

beforeEach(() => mockGet.mockReset())

describe('read_document', () => {
  it('makes exactly one HTTP request, to the by-filename endpoint with the filename encoded', async () => {
    mockGet.mockResolvedValueOnce({ id: 'd1', filename: 'my notes.md', contentType: 'text/markdown', content: 'hi', contentHash: 'h1' })

    await handler({ issueId: 'w1', filename: 'my notes.md' }, config)

    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(mockGet).toHaveBeenCalledWith(
      '/api/v2/projects/p1/work-items/w1/documents/by-filename/my%20notes.md',
      config
    )
  })

  it('returns the content and hash the server has now, not a cached copy', async () => {
    mockGet.mockResolvedValueOnce({ id: 'd1', filename: 'prd.md', contentType: 'text/markdown', content: 'v1', contentHash: 'h1', updatedAt: 't1' })
    mockGet.mockResolvedValueOnce({ id: 'd1', filename: 'prd.md', contentType: 'text/markdown', content: 'v2 from web app', contentHash: 'h2', updatedAt: 't2' })

    await handler({ issueId: 'w1', filename: 'prd.md' }, config)
    const second = await handler({ issueId: 'w1', filename: 'prd.md' }, config)

    expect(second).toMatchObject({ content: 'v2 from web app', contentHash: 'h2', updatedAt: 't2' })
  })

  it('reads a 404 as document not found, without a second request', async () => {
    mockGet.mockRejectedValueOnce(Object.assign(new Error('Document not found'), { status: 404 }))

    await expect(handler({ issueId: 'w1', filename: 'nope.md' }, config)).rejects.toThrow(/"nope.md" was not found.*wrong or not accessible.*older than this CLI/)
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('explains a document with no readable text', async () => {
    mockGet.mockResolvedValueOnce({ id: 'd1', filename: 'a.png', contentType: 'image/png', content: null })
    await expect(handler({ issueId: 'w1', filename: 'a.png' }, config)).rejects.toThrow('no readable text')
  })
})
