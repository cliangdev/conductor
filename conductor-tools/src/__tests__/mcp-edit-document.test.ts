import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', () => ({
  apiPatch: vi.fn(),
  apiPutWithStatus: vi.fn(),
  apiPut: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}))

import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { editDocument, BASE_HASH_REQUIRED_MESSAGE } from '../mcp/tools/documents/edit.js'
import * as read from '../mcp/tools/documents/read.js'
import * as write from '../mcp/tools/documents/write.js'
import { DOCUMENT_HANDLERS, DOCUMENT_TOOLS, findDocumentHandler } from '../mcp/tools/documents/index.js'
import { apiPatch, apiGet, apiPost, apiPutWithStatus } from '../mcp/api.js'
import { conflictAsClearError } from '../mcp/tools/doc-conflict.js'
import type { Config } from '../mcp/config.js'

const mockedPatch = vi.mocked(apiPatch)
const mockedPutStatus = vi.mocked(apiPutWithStatus)
const config: Config = { apiKey: 'k', projectId: 'proj_test', projectName: 'T', email: 'u@x.test', apiUrl: 'http://localhost' }
const issueId = 'iss_1'
const edits = [{ oldText: 'March', newText: 'April' }]
const KEY_FORMAT = /^[A-Za-z0-9_-]{16,128}$/ // the backend's accepted form (openapi-v2 EditDocumentRequest.idempotencyKey)
const noWait = { sleep: async () => {} }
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
      { baseContentHash: 'h1', edits, idempotencyKey: expect.stringMatching(KEY_FORMAT) },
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
    expect(d.length).toBeLessThan(900)
  })

  it('TP-27 turns a 409 into the changed-since-you-read-it sentence with the filename and both hashes', async () => {
    const base = 'a'.repeat(64)
    const current = 'b'.repeat(64)
    mockedPatch.mockRejectedValue(
      Object.assign(new Error('Document changed since you read it — read it again before writing.'), {
        status: 409,
        currentContentHash: current,
      })
    )
    await expect(editDocument({ issueId, filename: 'prd.html', baseContentHash: base, edits }, config)).rejects.toThrow(
      new Error(`prd.html changed since you read it (you read ${base}, it is now ${current}). Read it again and redo the edit.`)
    )
    expect(mockedPatch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(apiGet)).not.toHaveBeenCalled()
  })

  it('TP-27 a 409 without a current hash never says undefined and still tells the agent to read again', async () => {
    mockedPatch.mockRejectedValue(apiError(409, 'Document changed since you read it'))
    const err = await editDocument({ issueId, filename: 'prd.html', baseContentHash: 'old', edits }, config).catch(
      (e: Error) => e
    )
    expect((err as Error).message).toBe(
      'prd.html changed since you read it (you read old; it may since have been deleted or recreated). Read it again and redo the edit.'
    )
    expect((err as Error).message).not.toMatch(/undefined/)
  })

  it('TP-141 a write_document 409 with no current hash says the document is gone when a base hash was sent', async () => {
    mockedPutStatus.mockRejectedValue(apiError(409, 'x'))
    const err = await write
      .writeDocument({ issueId, filename: 'a.md', content: 'x', baseContentHash: 'h'.repeat(64) }, config)
      .catch((e: Error) => e)
    expect((err as Error).message).toMatch(/no longer exists/)
    expect((err as Error).message).not.toMatch(/read it again/)
  })

  it('TP-141 a write_document 409 with no current hash says a create won when no base hash was sent', async () => {
    mockedPutStatus.mockRejectedValue(apiError(409, 'x'))
    const err = await write.writeDocument({ issueId, filename: 'a.md', content: 'x' }, config).catch((e: Error) => e)
    expect((err as Error).message).toMatch(/created that document at the same moment/)
  })

  it('TP-141 a write_document 409 that carries the current hash still says to read again', async () => {
    mockedPutStatus.mockRejectedValue(Object.assign(apiError(409, 'x'), { currentContentHash: 'c'.repeat(64) }))
    const err = await write
      .writeDocument({ issueId, filename: 'a.md', content: 'x', baseContentHash: 'h'.repeat(64) }, config)
      .catch((e: Error) => e)
    expect((err as Error).message).toMatch(/Document changed since you read it/)
  })

  it('TP-27 write_document keeps its own 409 wording', async () => {
    mockedPatch.mockRejectedValue(apiError(409, 'x'))
    expect(conflictAsClearError(apiError(409, 'x'))).toEqual(
      new Error('Document changed since you read it — read it again, redo your edit on the new content, then write once more.')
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

  it('says the edit may or may not have been saved when every attempt fails, and never queues anything offline', async () => {
    mockedPatch.mockRejectedValue(new TypeError('fetch failed'))
    const attempt = editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config, noWait)
    await expect(attempt).rejects.toThrow(/may or may not have been saved/i)
    await expect(attempt).rejects.toThrow(/read_document/)
    expect(mockedPatch).toHaveBeenCalledTimes(3)
    expect(vi.mocked(apiPost)).not.toHaveBeenCalled()
  })

  it('says the edit may or may not have been saved when the last attempt is still a 503', async () => {
    mockedPatch.mockRejectedValue(apiError(503, 'Service Unavailable'))
    const attempt = editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config, noWait)
    await expect(attempt).rejects.toThrow(/may or may not have been saved/i)
    await expect(attempt).rejects.toThrow(/read_document/)
    expect(mockedPatch).toHaveBeenCalledTimes(3)
    const keys = new Set(mockedPatch.mock.calls.map((c) => (c[1] as { idempotencyKey: string }).idempotencyKey))
    expect(keys.size).toBe(1)
  })

  it('TP-32 makes a key for each call and sends it as idempotencyKey', async () => {
    await editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config)
    await editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h2', edits }, config)

    const keys = mockedPatch.mock.calls.map((c) => (c[1] as { idempotencyKey: string }).idempotencyKey)
    expect(keys).toHaveLength(2)
    for (const key of keys) expect(key).toMatch(KEY_FORMAT)
    expect(keys[0]).not.toBe(keys[1])
  })

  it.each([
    ['a timeout', Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })],
    ['a dropped connection', new TypeError('fetch failed')],
    ['a gateway error', apiError(503, 'Service Unavailable')],
  ])('TP-32 retries after %s with the same key and returns the result of the attempt that got through', async (_n, failure) => {
    mockedPatch.mockReset()
    mockedPatch.mockRejectedValueOnce(failure).mockResolvedValueOnce({ contentHash: 'h2', replacements: 1, changes: '> 3 | April' })

    const result = await editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config, noWait)

    expect(result).toEqual({ contentHash: 'h2', replacements: 1, changes: '> 3 | April' })
    expect(mockedPatch).toHaveBeenCalledTimes(2)
    const [first, second] = mockedPatch.mock.calls.map((c) => c[1] as { idempotencyKey: string; baseContentHash: string })
    expect(second.idempotencyKey).toBe(first.idempotencyKey)
    expect(second.baseContentHash).toBe('h1') // the same request, not a re-based one
  })

  it('TP-32 does not retry an answer from the server: 409, 422 and 428 are final', async () => {
    for (const status of [409, 422, 428, 404]) {
      mockedPatch.mockReset()
      mockedPatch.mockRejectedValue(apiError(status, 'refused'))
      await expect(editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config, noWait)).rejects.toThrow()
      expect(mockedPatch).toHaveBeenCalledTimes(1)
    }
  })

  it('TP-22 refuses a missing base hash before sending anything, with the server 428 wording', async () => {
    const def = DOCUMENT_TOOLS.find((t) => t.name === 'edit_document')!
    expect(def.inputSchema.required).toContain('baseContentHash')
    for (const missing of ['', undefined as unknown as string]) {
      await expect(
        editDocument({ issueId, filename: 'prd.md', baseContentHash: missing, edits }, config)
      ).rejects.toThrow(BASE_HASH_REQUIRED_MESSAGE)
    }
    expect(mockedPatch).not.toHaveBeenCalled()
  })

  it('TP-22 uses the very sentence the backend sends with its 428', () => {
    const java = fileURLToPath(
      new URL(
        '../../../conductor-backend/src/main/java/com/conductor/exception/DocumentBaseHashRequiredException.java',
        import.meta.url
      )
    )
    if (!existsSync(java)) return // package installed outside the monorepo
    expect(readFileSync(java, 'utf8')).toContain(BASE_HASH_REQUIRED_MESSAGE)
  })

  it('advertises replaceAll and up to 50 edits, and sends replaceAll through unchanged', async () => {
    const def = DOCUMENT_TOOLS.find((t) => t.name === 'edit_document')!
    const item = (def.inputSchema.properties.edits as { items: { properties: Record<string, unknown> } }).items
    expect(Object.keys(item.properties)).toEqual(['oldText', 'newText', 'replaceAll'])
    expect(def.description).toMatch(/50 edits/)
    expect(def.description).toMatch(/all or nothing/i)
    expect(def.description).toMatch(/replaceAll/)

    const batch = [
      { oldText: 'a', newText: 'b', replaceAll: true },
      { oldText: 'c', newText: 'd' },
    ]
    await editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits: batch }, config)
    expect(mockedPatch.mock.calls[0][1]).toEqual({
      baseContentHash: 'h1',
      edits: batch,
      idempotencyKey: expect.stringMatching(KEY_FORMAT),
    })
  })

  it('relays a 422 naming the failing edit and the match count to the agent', async () => {
    const detail = 'edit 2 of 3: 3 matches were found; include more surrounding text so it matches exactly once, or set replaceAll to replace every match'
    mockedPatch.mockRejectedValue(apiError(422, detail))
    await expect(editDocument({ issueId, filename: 'prd.md', baseContentHash: 'h1', edits }, config)).rejects.toThrow(
      /edit 2 of 3: 3 matches/
    )
  })

  it('refuses empty edits before sending anything', async () => {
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
