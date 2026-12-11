import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/**
 * COND-131: the daemon and the MCP server replay the one queue file the same way. Real filesystem under a
 * temp HOME; fetch is stubbed. Nothing here starts a daemon.
 */

const API = 'https://api.replay-rules.test'
const P = '/api/v2/projects/proj_1/work-items'

let home: string
let requests: string[]
let status: number

const queueFile = () => path.join(home, '.conductor', 'sync-queue.json')
const call = (n: number, extra: Record<string, unknown> = {}) => ({
  method: 'PATCH', path: `${P}/iss_${n}`, body: { status: 'Done' }, timestamp: `2026-01-01T00:00:0${n}Z`, source: 'mcp', ...extra,
})
const writeQueue = (entries: unknown[]) => {
  fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
  fs.writeFileSync(queueFile(), JSON.stringify(entries, null, 2), 'utf8')
}
const config = { apiKey: 'k', apiUrl: API, projectId: 'proj_1' }

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-replay-rules-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  requests = []
  status = 200
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    requests.push(`${init?.method} ${url}`)
    return new Response(status >= 400 ? 'no' : '{}', { status })
  }))
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never)
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('an unparsable queue file (an MCP server is mid-write)', () => {
  it('is left byte for byte as it is, sends nothing, and is replayed on the next tick once it parses', async () => {
    const full = JSON.stringify([call(1), call(2)], null, 2)
    const truncated = full.slice(0, full.length - 40)
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    fs.writeFileSync(queueFile(), truncated, 'utf8')

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => config as never)

    expect(requests).toEqual([])
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe(truncated)

    fs.writeFileSync(queueFile(), full, 'utf8')
    await replayQueue(() => config as never)
    expect(requests).toEqual([`PATCH ${API}${P}/iss_1`, `PATCH ${API}${P}/iss_2`])
    expect(fs.existsSync(queueFile())).toBe(false)
  })

  it('is not wiped when it turns unparsable while the replay is sending: the file is left as the writer left it', async () => {
    const full = JSON.stringify([call(1), call(2)], null, 2)
    const truncated = full.slice(0, 30)
    writeQueue([call(1), call(2)])
    vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
      requests.push(`${init?.method} ${url}`)
      fs.writeFileSync(queueFile(), truncated, 'utf8')
      return new Response('{}', { status: 200 })
    }) as never)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => config as never)

    expect(fs.existsSync(queueFile())).toBe(true)
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe(truncated)
  })

  it('also covers JSON that is not an array', async () => {
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    fs.writeFileSync(queueFile(), '{"not":"an array"}', 'utf8')
    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => config as never)
    expect(requests).toEqual([])
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe('{"not":"an array"}')
  })
})

describe('the daemon and the MCP server treat a failed replay the same way', () => {
  const outcomes: Array<[number, string]> = [
    [400, 'rejected: dropped at once'], [404, 'rejected: dropped at once'], [409, 'rejected: dropped at once'],
    [401, 'login: kept, counted, replay stops'], [403, 'login: kept, counted, replay stops'],
    [408, 'not now: kept, counted'], [429, 'not now: kept, counted'],
    [500, 'outage: kept, counted'], [503, 'outage: kept, counted'],
  ]

  async function afterReplay(who: 'daemon' | 'mcp', httpStatus: number) {
    fs.rmSync(path.join(home, '.conductor'), { recursive: true, force: true })
    requests = []
    status = httpStatus
    writeQueue([call(1), call(2, { attempts: 4 })])
    vi.resetModules()
    if (who === 'daemon') {
      const { replayQueue } = await import('../daemon/main.js')
      await replayQueue(() => config as never)
    } else {
      const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
      await replayQueuedMcpCalls(() => config as never)
    }
    const queue = fs.existsSync(queueFile()) ? JSON.parse(fs.readFileSync(queueFile(), 'utf8')) : null
    return { queue, requests: [...requests] }
  }

  it.each(outcomes)('status %i (%s): identical requests and identical queue left behind', async (httpStatus) => {
    const daemon = await afterReplay('daemon', httpStatus)
    const mcp = await afterReplay('mcp', httpStatus)
    expect(daemon).toEqual(mcp)
  })

  it('a 404 drops the entry at once; a 503 keeps it with the attempt counted; a 401 keeps it and stops the replay', async () => {
    expect((await afterReplay('daemon', 404)).queue).toBeNull()
    expect((await afterReplay('daemon', 503)).queue).toEqual([
      expect.objectContaining({ path: `${P}/iss_1`, attempts: 1 }),
    ])
    const login = await afterReplay('daemon', 401)
    expect(login.requests).toHaveLength(1)
    expect(login.queue).toEqual([
      expect.objectContaining({ path: `${P}/iss_1`, attempts: 1 }),
      expect.objectContaining({ path: `${P}/iss_2`, attempts: 4 }),
    ])
  })
})
