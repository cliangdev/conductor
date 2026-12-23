import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', async () => {
  const actual = await vi.importActual<typeof import('../mcp/api.js')>('../mcp/api.js')
  return { ...actual, apiGet: vi.fn(), apiPost: vi.fn() }
})

import { handler, definition } from '../mcp/tools/documents/rename.js'
import { DOCUMENT_TOOLS, findDocumentHandler } from '../mcp/tools/documents/index.js'
import { apiGet, apiPost, ApiError } from '../mcp/api.js'
import type { Config } from '../mcp/config.js'

const mockGet = vi.mocked(apiGet)
const mockPost = vi.mocked(apiPost)
const config = { apiKey: 'k', projectId: 'p1', apiUrl: 'http://x' } as Config
const docs = '/api/v2/projects/p1/work-items/COND-9/documents'

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset() })

describe('rename_document', () => {
  it('TP-35 finds the document by its current filename, calls the rename route and returns the new filename', async () => {
    mockGet.mockResolvedValue({ id: 'doc-1' })
    mockPost.mockResolvedValue({ id: 'doc-1', filename: 'notes.md' })

    const out = await handler({ issueId: 'COND-9', filename: 'old name.md', newFilename: 'notes.md' }, config)

    expect(mockGet).toHaveBeenCalledWith(`${docs}/by-filename/old%20name.md`, config)
    expect(mockPost).toHaveBeenCalledWith(`${docs}/doc-1/rename`, { filename: 'notes.md' }, config)
    expect(out).toEqual({ filename: 'notes.md' })
  })

  it('TP-35 an unknown filename says so, and nothing is renamed', async () => {
    mockGet.mockRejectedValue(new ApiError(404, 'Document not found'))

    await expect(handler({ issueId: 'COND-9', filename: 'nope.md', newFilename: 'x.md' }, config))
      .rejects.toThrow('No document named nope.md on COND-9')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('names the Work Item by its display id when the argument is a UUID', async () => {
    const uuid = '0b294345-33bd-4431-b3a4-73c12b11a9aa'
    mockGet.mockImplementation(async (path: string) => {
      if (path.includes('/by-filename/')) throw new ApiError(404, 'Document not found')
      return { id: uuid, displayId: 'COND-167' }
    })

    await expect(handler({ issueId: uuid, filename: 'nope.md', newFilename: 'x.md' }, config))
      .rejects.toThrow('No document named nope.md on COND-167')
    expect(mockGet).toHaveBeenCalledWith(`/api/v2/projects/p1/work-items/${uuid}`, config)
  })

  it('falls back to the id it was given when the Work Item lookup fails too', async () => {
    mockGet.mockRejectedValue(new ApiError(404, 'nf'))

    await expect(handler({ issueId: 'abc-uuid', filename: 'nope.md', newFilename: 'x.md' }, config))
      .rejects.toThrow('No document named nope.md on abc-uuid')
  })

  it('a 404 from the rename itself reads the same way', async () => {
    mockGet.mockImplementation(async (path: string) => (path.includes('/by-filename/') ? { id: 'doc-1' } : { displayId: 'COND-9' }))
    mockPost.mockRejectedValue(new ApiError(404, 'Document not found'))

    await expect(handler({ issueId: 'COND-9', filename: 'a.md', newFilename: 'x.md' }, config))
      .rejects.toThrow('No document named a.md on COND-9')
  })

  it('turns 409, 422 and 403 into clear tool errors', async () => {
    mockGet.mockResolvedValue({ id: 'doc-1' })

    mockPost.mockRejectedValueOnce(new ApiError(409, 'That name is taken'))
    await expect(handler({ issueId: 'COND-9', filename: 'a.md', newFilename: 'b.md' }, config))
      .rejects.toThrow(/b\.md is taken.*nothing was renamed/i)

    mockPost.mockRejectedValueOnce(new ApiError(422, 'Keep the .md extension.'))
    await expect(handler({ issueId: 'COND-9', filename: 'a.md', newFilename: 'b.html' }, config))
      .rejects.toThrow('Keep the .md extension.')

    mockPost.mockRejectedValueOnce(new ApiError(403, 'no'))
    await expect(handler({ issueId: 'COND-9', filename: 'a.md', newFilename: 'b.md' }, config))
      .rejects.toThrow(/Editor/)
  })

  it('is registered with the document tools and requires the three parameters', () => {
    expect(DOCUMENT_TOOLS.map((t) => t.name)).toContain('rename_document')
    expect(findDocumentHandler('rename_document')).toBe(handler)
    expect(definition.inputSchema.required).toEqual(['issueId', 'filename', 'newFilename'])
    expect(definition.description).toContain('read_document')
  })
})
