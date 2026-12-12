import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Config } from '../mcp/config.js'

vi.mock('../mcp/api.js', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
  apiPostFile: vi.fn(),
}))
vi.mock('node:fs/promises', () => ({ readFile: vi.fn() }))

import { apiGet } from '../mcp/api.js'
import { listProjectDocs } from '../mcp/tools/project-docs.js'

const config: Config = {
  apiKey: 'k',
  projectId: 'proj-1',
  projectName: 'P',
  email: 'e@x.test',
  apiUrl: 'https://api.test',
}

const BASE = '/api/v1/projects/proj-1/docs'
const mockGet = apiGet as ReturnType<typeof vi.fn>

function routeGet(routes: Record<string, unknown>) {
  mockGet.mockImplementation((url: string) => {
    if (url in routes) return Promise.resolve(routes[url])
    return Promise.reject(new Error(`API error 404: unexpected GET ${url}`))
  })
}

const FOLDERS = [{ id: 'f-plans', parentId: null, name: 'Plans' }]

describe('list_project_docs search kinds', () => {
  beforeEach(() => vi.clearAllMocks())

  it('returns Work Item document results when kind is work_item_document', async () => {
    routeGet({
      [`${BASE}/search?q=idempotency&kind=work_item_document`]: [
        { id: 'd1', title: 'prd.md', snippet: '...idempotency...', kind: 'work_item_document',
          location: 'PRJ-12 / prd.md', workItemId: 'wi-1', displayId: 'PRJ-12', filename: 'prd.md' },
      ],
      [`${BASE}/folders`]: FOLDERS,
    })

    const result = await listProjectDocs({ query: 'idempotency', kind: 'work_item_document' }, config)

    expect(result['matches']).toEqual([
      { kind: 'work_item_document', workItem: 'PRJ-12', filename: 'prd.md', location: 'PRJ-12 / prd.md',
        snippet: '...idempotency...' },
    ])
  })

  it('searches every kind by default and names each hit by kind and location', async () => {
    routeGet({
      [`${BASE}/search?q=idempotency&kind=all`]: [
        { id: 'doc-1', title: 'Retries', folderId: 'f-plans', snippet: 'a', kind: 'project_doc' },
        { id: 'd1', title: 'prd.md', snippet: 'b', kind: 'work_item_document', displayId: 'PRJ-12',
          filename: 'prd.md', location: 'PRJ-12 / prd.md' },
        { id: 'pg1', title: 'Payments', snippet: 'c', kind: 'wiki_page', path: 'notes/payments.md' },
      ],
      [`${BASE}/folders`]: FOLDERS,
    })

    const result = await listProjectDocs({ query: 'idempotency' }, config)

    expect(result['matches']).toEqual([
      { kind: 'project_doc', docId: 'doc-1', path: 'Plans/Retries', snippet: 'a' },
      { kind: 'work_item_document', workItem: 'PRJ-12', filename: 'prd.md', location: 'PRJ-12 / prd.md', snippet: 'b' },
      { kind: 'wiki_page', wikiPath: 'notes/payments.md', title: 'Payments', snippet: 'c' },
    ])
  })

  it('rejects an unknown kind before calling the API', async () => {
    await expect(listProjectDocs({ query: 'x', kind: 'nope' }, config)).rejects.toThrow(/kind must be one of/)
    expect(mockGet).not.toHaveBeenCalled()
  })
})
