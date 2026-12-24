import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', async () => {
  const actual = await vi.importActual<typeof import('../mcp/api.js')>('../mcp/api.js')
  return { ...actual, apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn(), apiPatch: vi.fn(), apiPutWithStatus: vi.fn() }
})

import { handler as renameHandler } from '../mcp/tools/documents/rename.js'
import { handler as deleteHandler } from '../mcp/tools/documents/delete.js'
import { handler as readHandler } from '../mcp/tools/documents/read.js'
import { handler as scaffoldHandler } from '../mcp/tools/documents/scaffold.js'
import { handler as writeHandler } from '../mcp/tools/documents/write.js'
import { handler as editHandler } from '../mcp/tools/documents/edit.js'
import { apiGet, apiPost, apiDelete, apiPatch, apiPutWithStatus, ApiError } from '../mcp/api.js'
import type { Config } from '../mcp/config.js'

const mockGet = vi.mocked(apiGet)
const mockPost = vi.mocked(apiPost)
const mockDelete = vi.mocked(apiDelete)
const mockPatch = vi.mocked(apiPatch)
const mockPut = vi.mocked(apiPutWithStatus)
const config = { apiKey: 'k', projectId: 'p1', apiUrl: 'http://x' } as Config
const docs = '/api/v2/projects/p1/work-items/COND-9/documents'

/** The server's 409 for a past name: the current filename and the renamed document's hash (so a client before 0.79.0 still says "changed"). */
function renamedConflict(): ApiError {
  return new ApiError(409, 'This document was renamed to log.md', { currentFilename: 'log.md', currentContentHash: 'renamed-hash' })
}

beforeEach(() => {
  for (const m of [mockGet, mockPost, mockDelete, mockPatch, mockPut]) m.mockReset()
})

describe('rename_document with a past name', () => {
  it('refuses when the lookup came back under another name, and renames nothing', async () => {
    mockGet.mockResolvedValue({ id: 'doc-1', filename: 'meeting-notes.md' })

    await expect(renameHandler({ issueId: 'COND-9', filename: 'notes.md', newFilename: 'x.md' }, config))
      .rejects.toThrow('notes.md is now called meeting-notes.md. Nothing was renamed.')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('still renames when the lookup returns the name that was asked for', async () => {
    mockGet.mockResolvedValue({ id: 'doc-1', filename: 'notes.md' })
    mockPost.mockResolvedValue({ id: 'doc-1', filename: 'x.md' })

    await expect(renameHandler({ issueId: 'COND-9', filename: 'notes.md', newFilename: 'x.md' }, config))
      .resolves.toEqual({ filename: 'x.md' })
    expect(mockPost).toHaveBeenCalledWith(`${docs}/doc-1/rename`, { filename: 'x.md' }, config)
  })
})

describe('delete_document with a past name', () => {
  it('looks nothing up by filename and deletes only the id it was given', async () => {
    mockDelete.mockResolvedValue(undefined)

    await deleteHandler({ issueId: 'COND-9', documentId: 'doc-1', filename: 'notes.md' }, config)

    expect(mockGet).not.toHaveBeenCalled()
    expect(mockDelete).toHaveBeenCalledTimes(1)
    expect(mockDelete).toHaveBeenCalledWith(`${docs}/doc-1`, config)
  })

  it('a past name passed as the documentId is the server\'s 404, so nothing is deleted', async () => {
    mockDelete.mockRejectedValue(new ApiError(404, 'Document not found'))

    await expect(deleteHandler({ issueId: 'COND-9', documentId: 'notes.md' }, config)).rejects.toThrow('Document not found')
    expect(mockDelete).toHaveBeenCalledWith(`${docs}/notes.md`, config)
  })
})

describe('read_document with a past name', () => {
  it('shows the current filename and says which name was asked for', async () => {
    mockGet.mockResolvedValue({ id: 'd1', filename: 'log.md', contentType: 'text/markdown', content: 'hi', contentHash: 'h1' })

    const out = await readHandler({ issueId: 'COND-9', filename: 'notes.md' }, config)

    expect(out).toMatchObject({ documentId: 'd1', filename: 'log.md', renamedFrom: 'notes.md', content: 'hi' })
  })

  it('adds nothing when the name is current', async () => {
    mockGet.mockResolvedValue({ id: 'd1', filename: 'log.md', contentType: 'text/markdown', content: 'hi', contentHash: 'h1' })

    const out = await readHandler({ issueId: 'COND-9', filename: 'log.md' }, config)

    expect(out).not.toHaveProperty('renamedFrom')
  })
})

describe('scaffold_document with a past name', () => {
  it('creates a new document instead of reporting the renamed one as already there', async () => {
    mockGet.mockResolvedValue({ id: 'doc-1', filename: 'log.md', contentHash: 'h' })
    mockPut.mockResolvedValue({ data: { id: 'doc-2', contentHash: null }, status: 201 })

    const out = await scaffoldHandler({ issueId: 'COND-9', filename: 'notes.md' }, config)

    expect(out).not.toHaveProperty('alreadyExists')
    expect(out['documentId']).toBe('doc-2')
    expect(mockPut).toHaveBeenCalledTimes(1)
    expect(mockPut.mock.calls[0][1]).not.toHaveProperty('baseContentHash')
  })
})

describe('write_document and edit_document at a past name', () => {
  it('write_document names the current filename and says nothing was written', async () => {
    mockPut.mockRejectedValue(renamedConflict())

    await expect(writeHandler({ issueId: 'COND-9', filename: 'notes.md', content: 'x', baseContentHash: 'h' }, config))
      .rejects.toThrow(/notes\.md was renamed to log\.md.*nothing was written.*read_document.*log\.md/s)
  })

  it('edit_document names the current filename and says nothing was saved', async () => {
    mockPatch.mockRejectedValue(renamedConflict())

    await expect(editHandler({
      issueId: 'COND-9', filename: 'notes.md', baseContentHash: 'h',
      edits: [{ oldText: 'a', newText: 'b' }],
    }, config)).rejects.toThrow(/notes\.md was renamed to log\.md.*nothing was saved.*log\.md/s)
  })
})
