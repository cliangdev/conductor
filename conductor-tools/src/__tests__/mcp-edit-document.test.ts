import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', () => ({
  apiPatch: vi.fn(),
  apiPutWithStatus: vi.fn(),
  apiPut: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}))

import { editDocument } from '../mcp/tools/documents/edit.js'
import * as read from '../mcp/tools/documents/read.js'
import * as write from '../mcp/tools/documents/write.js'
import { DOCUMENT_HANDLERS, DOCUMENT_TOOLS, findDocumentHandler } from '../mcp/tools/documents/index.js'
import { apiPatch } from '../mcp/api.js'
import type { Config } from '../mcp/config.js'

const mockedPatch = vi.mocked(apiPatch)
const config: Config = { apiKey: 'k', projectId: 'proj_test', projectName: 'T', email: 'u@x.test', apiUrl: 'http://localhost' }
const issueId = 'iss_1'
const edits = [{ oldText: 'March', newText: 'April' }]
const apiError = (status: number, message: string) => Object.assign(new Error(message), { status })

beforeEach(() => {
  mockedPatch.mockReset()
  mockedPatch.mockResolvedValue({ contentHash: 'h2', replacements: 1, changes: '> 3 | April' })
})

describe('edit_document', () => {
  it('TP-18 sends issue, filename, base hash and edits to the PATCH and returns the new hash', async () => {
    const result = await editDocument({ issueId, filename: 'my plan.md', baseContentHash: 'h1', edits }, config)

    expect(mockedPatch).toHaveBeenCalledTimes(1)
    expect(mockedPatch).toHaveBeenCalledWith(
      `/api/v2/projects/proj_test/work-items/${issueId}/documents/my%20plan.md`,
      { baseContentHash: 'h1', edits },
      config
    )
    expect(result).toEqual({ contentHash: 'h2', replacements: 1, changes: '> 3 | April' })
  })

  it('is registered with the document tools and requires the base hash and the edits', () => {
    const def = DOCUMENT_TOOLS.find((t) => t.name === 'edit_document')!
    expect(def).toBeDefined()
    expect(def.inputSchema.required).toEqual(['issueId', 'filename', 'baseContentHash', 'edits'])
    expect(findDocumentHandler('edit_document')).toBe(DOCUMENT_HANDLERS['edit_document'])
  })

  it('describes exact, once-only matching, read-first and chaining on the new hash', () => {
    const d = DOCUMENT_TOOLS.find((t) => t.name === 'edit_document')!.description
    expect(d).toMatch(/exactly/i)
    expect(d).toMatch(/once/i)
    expect(d).toMatch(/read_document/)
    expect(d).toMatch(/contentHash/)
    expect(d.length).toBeLessThan(700)
  })

  it('maps a 409 to the clear re-read error', async () => {
    mockedPatch.mockRejectedValue(apiError(409, 'Document changed since you read it'))
    await expect(editDocument({ issueId, filename: 'prd.md', baseContentHash: 'old', edits }, config)).rejects.toThrow(
      /changed since you read it — read it again/
    )
  })

  it.each([
    [422, 'no match for edit 1 of 1'],
    [428, 'This document already exists. Read it first, then send its contentHash as baseContentHash.'],
    [404, 'Document not found'],
  ])('passes the server detail of a %i through as the message', async (status, detail) => {
    mockedPatch.mockRejectedValue(apiError(status, detail))
    await expect(editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config)).rejects.toThrow(
      detail
    )
  })

  it('says nothing was saved when the network fails, and never queues anything offline', async () => {
    mockedPatch.mockRejectedValue(new TypeError('fetch failed'))
    const attempt = editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config)
    await expect(attempt).rejects.toThrow(/nothing was saved/i)
    expect(mockedPatch).toHaveBeenCalledTimes(1)
  })

  it('refuses a missing base hash or empty edits before sending anything', async () => {
    await expect(editDocument({ issueId, filename: 'prd.md', baseContentHash: '', edits }, config)).rejects.toThrow(
      /baseContentHash/
    )
    await expect(
      editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits: [] }, config)
    ).rejects.toThrow(/edits/)
    expect(mockedPatch).not.toHaveBeenCalled()
  })
})

describe('document tool descriptions', () => {
  it('read_document says the line-number prefix is not part of the text and must not go in oldText', () => {
    expect(read.definition.description).toMatch(/not part of the document/i)
    expect(read.definition.description).toMatch(/oldText/)
  })

  it('write_document says the hash is required to overwrite and not needed to create', () => {
    const d = (write.definition.inputSchema.properties.baseContentHash as { description: string }).description
    expect(d).toMatch(/required to overwrite/i)
    expect(d).toMatch(/not needed to create|to create/i)
  })
})
