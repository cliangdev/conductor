import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Config } from '../mcp/config.js'
import { apiGet, ApiError, isClientError } from '../mcp/api.js'

const config: Config = {
  apiKey: 'k',
  projectId: 'proj-1',
  projectName: 'P',
  email: 'e@x.test',
  apiUrl: 'https://api.test',
  localPath: '/tmp/proj',
}

function jsonResponse(status: number, statusText: string, body: unknown) {
  return {
    ok: false,
    status,
    statusText,
    text: async () => JSON.stringify(body),
  }
}

function textResponse(status: number, statusText: string, body: string) {
  return {
    ok: false,
    status,
    statusText,
    text: async () => body,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('api error parsing', () => {
  it('keeps currentContentHash from a document 409 on the ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(409, 'Conflict', { title: 'Conflict', status: 409, detail: 'changed', currentContentHash: 'c'.repeat(64) })
      )
    )
    await expect(apiGet('/x', config)).rejects.toMatchObject({ status: 409, currentContentHash: 'c'.repeat(64) })
  })

  it('turns a 422 RFC 7807 problem into an ApiError whose message is the detail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(422, 'Unprocessable Content', {
          type: 'about:blank',
          title: 'Unprocessable Content',
          status: 422,
          detail: 'scheduledFor must be in the future',
          code: 'SCHEDULE_IN_PAST',
        })
      )
    )

    await expect(apiGet('/x', config)).rejects.toMatchObject({
      message: 'scheduledFor must be in the future',
      status: 422,
      code: 'SCHEDULE_IN_PAST',
      title: 'Unprocessable Content',
    })

    try {
      await apiGet('/x', config)
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      expect(isClientError(err)).toBe(true)
    }
  })

  it('falls back to the title when a problem body has no detail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(422, 'Unprocessable Content', {
          type: 'about:blank',
          title: 'Unprocessable Content',
          status: 422,
        })
      )
    )

    await expect(apiGet('/x', config)).rejects.toMatchObject({ message: 'Unprocessable Content' })
  })

  it('falls back to the raw text for a 404 with a plain-text body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(textResponse(404, 'Not Found', 'work item not found')))

    await expect(apiGet('/x', config)).rejects.toMatchObject({
      message: 'work item not found',
      status: 404,
    })

    try {
      await apiGet('/x', config)
    } catch (err) {
      expect(isClientError(err)).toBe(true)
    }
  })

  it('falls back to status + statusText for a 500 with no body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(textResponse(500, 'Internal Server Error', '')))

    await expect(apiGet('/x', config)).rejects.toMatchObject({
      message: '500 Internal Server Error',
      status: 500,
    })

    try {
      await apiGet('/x', config)
    } catch (err) {
      expect(isClientError(err)).toBe(false)
    }
  })
})

describe('X-Conductor-Client', () => {
  it('is sent on every JSON request as cli/<package version>, so the server holds this client to the base hash', async () => {
    const { apiPutWithStatus } = await import('../mcp/api.js')
    const pkg = JSON.parse((await import('node:fs')).readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await apiPutWithStatus('/api/v2/x', { content: 'c' }, config)
    } finally {
      vi.unstubAllGlobals()
    }
    const headers = (fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers
    expect(headers['X-Conductor-Client']).toBe(`cli/${pkg.version}`)
    expect(headers['X-Conductor-Client']).toMatch(/^cli\/\d+\.\d+\.\d+/)
  })
})
