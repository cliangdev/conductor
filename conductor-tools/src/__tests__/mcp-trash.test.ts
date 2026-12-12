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

import { apiDelete } from '../mcp/api.js'
import { deleteProjectDoc } from '../mcp/tools/project-docs.js'

const config: Config = {
  apiKey: 'k',
  projectId: 'proj-1',
  projectName: 'P',
  email: 'e@x.test',
  apiUrl: 'https://api.test',
}

describe('delete_project_doc (trash)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(apiDelete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
  })

  it('reports the doc is in the trash and restorable for 30 days', async () => {
    const result = await deleteProjectDoc({ docId: 'doc-9' }, config)

    expect(apiDelete).toHaveBeenCalledWith('/api/v1/projects/proj-1/docs/doc-9', config)
    expect(result.docId).toBe('doc-9')
    expect(result.deleted).toBe(true)
    expect(result.trashed).toBe(true)
    expect(result.restorableDays).toBe(30)
    expect(String(result.message)).toMatch(/trash/i)
    expect(String(result.message)).toMatch(/30 days/)
  })
})
