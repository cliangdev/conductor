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

import { apiGet, apiPut } from '../mcp/api.js'
import { writeProjectDoc } from '../mcp/tools/project-docs.js'
import { CLI_VERSION, CLIENT_HEADER_VALUE, compareVersions } from '../lib/version.js'

const config: Config = { apiKey: 'k', projectId: 'proj-1', projectName: 'P', email: 'e@x.test', apiUrl: 'https://api.test' }
const BASE = '/api/v1/projects/proj-1/docs'

function statusError(status: number): Error {
  return Object.assign(new Error(`API error ${status}`), { status })
}

describe('write_project_doc base hash', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(apiGet).mockImplementation(async (url: string) => {
      if (url === `${BASE}/folders`) return [] as never
      return [{ id: 'doc-2', folderId: null, title: 'Notes' }] as never
    })
  })

  it('sends the base hash it was given', async () => {
    vi.mocked(apiPut).mockResolvedValue({ id: 'doc-2' } as never)

    await writeProjectDoc({ path: 'Notes', content: 'updated', baseContentHash: 'h1' }, config)

    expect(apiPut).toHaveBeenCalledWith(`${BASE}/doc-2`, { content: 'updated', baseContentHash: 'h1' }, config)
  })

  it('explains a 428 as read-then-write with the hash, and nothing is reported saved', async () => {
    vi.mocked(apiPut).mockRejectedValue(statusError(428))

    await expect(writeProjectDoc({ path: 'Notes', content: 'x' }, config)).rejects.toThrow(
      /read_project_doc.*baseContentHash/s
    )
  })

  it('explains a 409 as changed-since-read', async () => {
    vi.mocked(apiPut).mockRejectedValue(statusError(409))

    await expect(writeProjectDoc({ path: 'Notes', content: 'x', baseContentHash: 'old' }, config)).rejects.toThrow(
      /changed since you read it/
    )
  })

  it('lets other errors through unchanged', async () => {
    vi.mocked(apiPut).mockRejectedValue(statusError(500))

    await expect(writeProjectDoc({ path: 'Notes', content: 'x', baseContentHash: 'h' }, config)).rejects.toThrow(
      'API error 500'
    )
  })

  it('identifies itself as a client the server holds to the base hash (0.73.0 or later)', () => {
    expect(CLIENT_HEADER_VALUE).toBe(`cli/${CLI_VERSION}`)
    expect(compareVersions(CLI_VERSION, '0.73.0')).toBeGreaterThanOrEqual(0)
  })
})
