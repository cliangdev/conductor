import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('../mcp/api.js', () => ({
  apiPost: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiPutWithStatus: vi.fn(),
  apiDelete: vi.fn(),
  isClientError: (err: unknown) => err instanceof Error && /API error 4\d\d\b/.test(err.message),
}))

vi.mock('../mcp/queue.js', () => ({
  queueChange: vi.fn().mockReturnValue(1),
}))

import { scaffoldDocument, writeDocument, deleteDocument } from '../mcp/tools/documents.js'
import { createWorkItem, getWorkItem, updateWorkItem, setWorkItemStatus } from '../mcp/tools/issues.js'
import { apiPost, apiGet, apiPatch, apiDelete, apiPutWithStatus } from '../mcp/api.js'
import { queueChange } from '../mcp/queue.js'
import type { Config } from '../mcp/config.js'

const mockedApiPost = vi.mocked(apiPost)
const mockedApiGet = vi.mocked(apiGet)
const mockedApiPut = vi.mocked(apiPutWithStatus)
const mockedApiPatch = vi.mocked(apiPatch)
const mockedApiDelete = vi.mocked(apiDelete)

let tmpRoot: string
let baseConfig: Config

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-mcp-paths-'))
  baseConfig = {
    apiKey: 'k',
    projectId: 'proj_test',
    projectName: 'Test',
    email: 'u@example.com',
    apiUrl: 'http://localhost:8080',
    localPath: tmpRoot,
  }
  mockedApiPost.mockReset()
  mockedApiGet.mockReset()
  mockedApiPut.mockReset()
  mockedApiPatch.mockReset()
  mockedApiDelete.mockReset()
  vi.mocked(queueChange).mockClear()
})

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('scaffoldDocument (deprecated alias of write_document)', () => {
  const issueId = 'iss_abc123'
  const notFound = Object.assign(new Error('API error 404'), { status: 404 })

  it('creates an empty document in Conductor and writes no local file or path', async () => {
    mockedApiGet.mockRejectedValueOnce(notFound)
    mockedApiPut.mockResolvedValueOnce({ data: { id: 'doc_1', contentHash: 'hash_1' }, status: 201 })

    const result = await scaffoldDocument({ issueId, filename: 'prd.md' }, baseConfig)

    expect(result['documentId']).toBe('doc_1')
    expect(result['contentHash']).toBe('hash_1')
    expect(result['message']).toMatch(/baseContentHash/)
    expect(result['message']).toMatch(/write_document/)
    expect(result['message']).toMatch(/no local file/i)
    for (const field of ['localPath', 'absolutePath']) expect(result).not.toHaveProperty(field)
    expect(fs.existsSync(path.join(tmpRoot, '.conductor'))).toBe(false)
  })

  it('leaves an existing document untouched and reports alreadyExists', async () => {
    mockedApiGet.mockResolvedValueOnce({ id: 'doc_old', filename: 'prd.md', contentHash: 'hash_old' })

    const result = await scaffoldDocument({ issueId, filename: 'prd.md' }, baseConfig)

    expect(result).toMatchObject({ alreadyExists: true, documentId: 'doc_old', contentHash: 'hash_old' })
    expect(result['message']).toMatch(/read_document/)
    expect(result['message']).toMatch(/write_document/)
    expect(result['message']).toMatch(/baseContentHash/)
    expect(mockedApiPut).not.toHaveBeenCalled()
    expect(mockedApiPost).not.toHaveBeenCalled()
  })

  it('creates .html documents as text/html and .md as text/markdown, with empty content and no base hash', async () => {
    mockedApiGet.mockRejectedValue(notFound)
    mockedApiPut.mockResolvedValue({ data: { id: 'doc_h' }, status: 201 })

    await scaffoldDocument({ issueId, filename: 'prd.html' }, baseConfig)
    await scaffoldDocument({ issueId, filename: 'prd.md' }, baseConfig)

    expect(mockedApiPut.mock.calls[0][1]).toEqual({ content: '', contentType: 'text/html' })
    expect(mockedApiPut.mock.calls[1][1]).toEqual({ content: '', contentType: 'text/markdown' })
  })

  it('throws when the backend is down instead of queueing a blind empty write', async () => {
    mockedApiGet.mockRejectedValueOnce(new Error('network down'))

    await expect(scaffoldDocument({ issueId, filename: 'prd.md' }, baseConfig)).rejects.toThrow(/network down/)
    expect(queueChange).not.toHaveBeenCalled()
    expect(mockedApiPut).not.toHaveBeenCalled()
  })
})

function listTree(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort()
}

describe('MCP work item tools write no local files', () => {
  it('create_work_item writes no file and returns no local path', async () => {
    mockedApiPost.mockResolvedValueOnce({ id: 'iss_xyz', displayId: 'COND-1', type: 'PRD', title: 'T', status: 'DRAFT' })
    const before = listTree(tmpRoot)

    const result = await createWorkItem({ type: 'PRD', title: 'Test PRD', workflow: 'ENGINEERING' }, baseConfig)

    expect(result).toMatchObject({ issueId: 'iss_xyz', displayId: 'COND-1', status: 'DRAFT' })
    for (const field of ['localPath', 'absolutePath', 'localContent']) expect(result).not.toHaveProperty(field)
    expect(listTree(tmpRoot)).toEqual(before)
    expect(fs.existsSync(path.join(tmpRoot, '.conductor'))).toBe(false)
  })

  it('create_work_item works with no linked repo and says the call is queued when offline', async () => {
    mockedApiPost.mockRejectedValueOnce(new Error('network down'))
    const unlinked: Config = { ...baseConfig, localPath: undefined, projects: undefined }

    const result = await createWorkItem({ type: 'PRD', title: 'T', workflow: 'ENGINEERING' }, unlinked)

    expect(result).not.toHaveProperty('error')
    expect(result['warning']).toMatch(/queued/i)
    expect(result).not.toHaveProperty('localPath')
    expect(vi.mocked(queueChange).mock.calls.at(-1)?.[0].method).toBe('POST')
  })

  it('update_work_item writes no issue.md and builds its request only from its params', async () => {
    const issueDir = path.join(tmpRoot, '.conductor', 'issues', 'iss_u')
    fs.mkdirSync(issueDir, { recursive: true })
    const issueMd = path.join(issueDir, 'issue.md')
    fs.writeFileSync(issueMd, '---\nid: iss_u\ntitle: Old title\n---\n\nSTALE LOCAL DESCRIPTION', 'utf8')
    const before = fs.statSync(issueMd).mtimeMs
    mockedApiPatch.mockResolvedValueOnce({})

    const result = await updateWorkItem({ issueId: 'iss_u', title: 'New title' }, baseConfig)

    expect(mockedApiPatch.mock.calls[0]![1]).toEqual({ title: 'New title' })
    expect(JSON.stringify(mockedApiPatch.mock.calls)).not.toContain('STALE LOCAL')
    expect(fs.readFileSync(issueMd, 'utf8')).toContain('title: Old title')
    expect(fs.statSync(issueMd).mtimeMs).toBe(before)
    expect(result).toEqual({ issueId: 'iss_u', title: 'New title' })
  })

  it('update_work_item with no local file creates none', async () => {
    mockedApiPatch.mockResolvedValueOnce({})
    await updateWorkItem({ issueId: 'iss_u2', description: 'D' }, baseConfig)
    expect(fs.existsSync(path.join(tmpRoot, '.conductor'))).toBe(false)
  })

  it('update_work_item queues the call offline without touching files', async () => {
    mockedApiPatch.mockRejectedValueOnce(new Error('network down'))
    const result = await updateWorkItem({ issueId: 'iss_u3', title: 'T' }, baseConfig)
    expect(result['warning']).toMatch(/queued/i)
    expect(fs.existsSync(path.join(tmpRoot, '.conductor'))).toBe(false)
  })

  it('set_work_item_status writes no issue.md', async () => {
    const issueDir = path.join(tmpRoot, '.conductor', 'issues', 'iss_s')
    fs.mkdirSync(issueDir, { recursive: true })
    const issueMd = path.join(issueDir, 'issue.md')
    fs.writeFileSync(issueMd, '---\nstatus: DRAFT\n---\n', 'utf8')
    mockedApiPatch.mockResolvedValueOnce({})

    const result = await setWorkItemStatus({ issueId: 'iss_s', status: 'DONE' }, baseConfig)

    expect(mockedApiPatch.mock.calls[0]![1]).toEqual({ status: 'DONE' })
    expect(result).toEqual({ issueId: 'iss_s', status: 'DONE' })
    expect(fs.readFileSync(issueMd, 'utf8')).toContain('status: DRAFT')
  })

  it('get_work_item returns the server view with no path fields and ignores a local issue.md', async () => {
    const issueDir = path.join(tmpRoot, '.conductor', 'issues', 'iss_local')
    fs.mkdirSync(issueDir, { recursive: true })
    fs.writeFileSync(path.join(issueDir, 'issue.md'), '---\nstatus: SCHEDULED\n---\n', 'utf8')
    mockedApiGet.mockResolvedValueOnce({ id: 'iss_local', status: 'PUBLISHED', title: 'Launch' })
    mockedApiGet.mockResolvedValueOnce([])

    const result = await getWorkItem({ issueId: 'iss_local' }, baseConfig)

    expect(result['status']).toBe('PUBLISHED')
    for (const field of ['localPath', 'absolutePath', 'localContent']) expect(result).not.toHaveProperty(field)
  })
})

describe('deleteDocument', () => {
  it('moves the document to the trash in Conductor only and leaves a local file alone', async () => {
    const issueDir = path.join(tmpRoot, '.conductor', 'issues', 'iss_d')
    fs.mkdirSync(issueDir, { recursive: true })
    const file = path.join(issueDir, 'prd.md')
    fs.writeFileSync(file, 'keep me', 'utf8')
    mockedApiDelete.mockResolvedValueOnce(undefined)

    const result = await deleteDocument({ issueId: 'iss_d', documentId: 'doc_1', filename: 'prd.md' }, baseConfig)

    expect(mockedApiDelete).toHaveBeenCalledWith('/api/v2/projects/proj_test/work-items/iss_d/documents/doc_1', baseConfig)
    expect(result).toMatchObject({ success: true, trashed: true, restorableDays: 30 })
    expect(String(result.message)).toMatch(/trash/i)
    expect(String(result.message)).toMatch(/30 days/)
    expect(fs.readFileSync(file, 'utf8')).toBe('keep me')
  })

  it('works without a filename and still propagates an API error (e.g. 404)', async () => {
    mockedApiDelete.mockRejectedValueOnce(new Error('API error 404: not found'))
    await expect(deleteDocument({ issueId: 'iss_d', documentId: 'nope' }, baseConfig)).rejects.toThrow(/404/)
  })
})

describe('writeDocument', () => {
  const issueId = 'iss_write'

  it('PUTs content to the v2 documents-by-filename endpoint and writes no local mirror', async () => {
    mockedApiPut.mockResolvedValueOnce({ data: { id: 'doc_1', contentHash: 'h1' }, status: 201 })

    const result = await writeDocument(
      { issueId, filename: 'prd.md', content: '# Hello', contentType: 'text/markdown' },
      baseConfig
    )

    expect(mockedApiPut).toHaveBeenCalledWith(
      `/api/v2/projects/proj_test/work-items/${issueId}/documents/prd.md`,
      { content: '# Hello', contentType: 'text/markdown' },
      baseConfig
    )
    expect(result).toEqual({ documentId: 'doc_1', contentHash: 'h1', created: true })

    expect(fs.existsSync(path.join(tmpRoot, '.conductor', 'issues', issueId, 'prd.md'))).toBe(false)
  })

  it('defaults contentType from the filename when not provided', async () => {
    mockedApiPut.mockResolvedValueOnce({ data: { id: 'doc_2' }, status: 200 })

    await writeDocument({ issueId, filename: 'notes.md', content: 'notes' }, baseConfig)

    expect(mockedApiPut).toHaveBeenCalledWith(
      `/api/v2/projects/proj_test/work-items/${issueId}/documents/notes.md`,
      { content: 'notes', contentType: 'text/markdown' },
      baseConfig
    )
  })

  it('sends text/html for an .html filename when contentType is omitted', async () => {
    mockedApiPut.mockResolvedValueOnce({ data: { id: 'doc_4' }, status: 200 })

    await writeDocument({ issueId, filename: 'prd.html', content: '<p>hi</p>' }, baseConfig)

    expect(mockedApiPut).toHaveBeenCalledWith(
      `/api/v2/projects/proj_test/work-items/${issueId}/documents/prd.html`,
      { content: '<p>hi</p>', contentType: 'text/html' },
      baseConfig
    )
  })

  it('keeps an explicit contentType over the filename default', async () => {
    mockedApiPut.mockResolvedValueOnce({ data: { id: 'doc_5' }, status: 200 })

    await writeDocument(
      { issueId, filename: 'x.html', content: 'c', contentType: 'text/plain' },
      baseConfig
    )

    expect(mockedApiPut.mock.calls[0][1]).toEqual({ content: 'c', contentType: 'text/plain' })
  })

  it('succeeds headlessly when there is no local project directory (no localPath configured)', async () => {
    mockedApiPut.mockResolvedValueOnce({ data: { id: 'doc_3' }, status: 200 })
    const headlessConfig: Config = { ...baseConfig, localPath: undefined, projects: undefined }

    const result = await writeDocument(
      { issueId, filename: 'prd.md', content: 'headless content' },
      headlessConfig
    )

    expect(result).toMatchObject({ documentId: 'doc_3' })
  })
})
