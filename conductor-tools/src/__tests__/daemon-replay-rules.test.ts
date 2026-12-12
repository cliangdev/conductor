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

// ─── COND-131 fix round: each entry is saved as it settles; orderly shutdown ─────────────────────────────

/** A fetch whose Nth call (1-based) waits until `release` is called; the others answer 200 at once. */
function holdCall(n: number) {
  let calls = 0
  let release!: (status?: number) => void
  const gate = new Promise<number>((resolve) => { release = (s = 200) => resolve(s) })
  vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
    calls++
    requests.push(`${init?.method} ${url}`)
    const code = calls === n ? await gate : 200
    return new Response('{}', { status: code })
  }) as never)
  return { release, reached: async () => { while (calls < n) await new Promise((r) => setTimeout(r, 5)) } }
}
const queued = () => (fs.existsSync(queueFile()) ? (JSON.parse(fs.readFileSync(queueFile(), 'utf8')) as Array<{ path: string }>) : null)
const ageLock = () => {
  const lock = `${queueFile()}.lock`
  const old = new Date(Date.now() - 10 * 60_000)
  fs.utimesSync(lock, old, old)
}

type Who = 'daemon' | 'mcp'
async function startReplay(who: Who): Promise<{ done: Promise<void> }> {
  vi.resetModules()
  if (who === 'daemon') {
    const { replayQueue } = await import('../daemon/main.js')
    return { done: replayQueue(() => config as never) }
  }
  const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
  return { done: replayQueuedMcpCalls(() => config as never) }
}

describe.each<Who>(['daemon', 'mcp'])('the %s replay saves each entry as soon as it is settled', (who) => {
  it('holds exactly the unsent entries (plus anything appended meanwhile) while the third send is in flight', async () => {
    writeQueue([call(1), call(2), call(3)])
    const third = holdCall(3)
    const running = (await startReplay(who)).done
    await third.reached()

    expect(requests).toHaveLength(3)
    expect(queued()?.map((e) => e.path)).toEqual([`${P}/iss_3`])

    // another process appends while the third send is out
    fs.writeFileSync(queueFile(), JSON.stringify([call(3), call(4)], null, 2))
    third.release(200)
    await running
    expect(queued()?.map((e) => e.path)).toEqual([`${P}/iss_4`])
  })

  it('a replay killed there and run again sends only the third (after the dead replayer\'s lock goes stale)', async () => {
    writeQueue([call(1), call(2), call(3)])
    const third = holdCall(3)
    const killed = (await startReplay(who)).done
    await third.reached()
    expect(requests).toHaveLength(3)

    // the process dies here: its lock stays behind, its queue file is what it last wrote
    ageLock()
    requests = []
    status = 200
    vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
      requests.push(`${init?.method} ${url}`)
      return new Response('{}', { status: 200 })
    }) as never)
    await (await startReplay(who)).done

    expect(requests).toEqual([`PATCH ${API}${P}/iss_3`])
    expect(fs.existsSync(queueFile())).toBe(false)
    third.release(200)
    await killed
  })

  it('persists a failed entry\'s attempt count at once and keeps going', async () => {
    writeQueue([call(1), call(2)])
    let n = 0
    vi.mocked(fetch).mockImplementation((async () => new Response('x', { status: ++n === 1 ? 503 : 200 })) as never)
    await (await startReplay(who)).done
    expect(queued()).toEqual([expect.objectContaining({ path: `${P}/iss_1`, attempts: 1 })])
  })
})

describe('the daemon and the MCP server leave the same file behind a replay stopped mid-way', () => {
  async function midReplay(who: Who) {
    fs.rmSync(path.join(home, '.conductor'), { recursive: true, force: true })
    requests = []
    writeQueue([call(1), call(2), call(3)])
    const third = holdCall(3)
    const running = (await startReplay(who)).done
    await third.reached()
    const file = fs.readFileSync(queueFile(), 'utf8')
    third.release(200)
    await running
    return { file, requests: [...requests] }
  }
  it('same requests, same bytes', async () => {
    expect(await midReplay('daemon')).toEqual(await midReplay('mcp'))
  })
})

describe('the daemon shuts down in order on SIGTERM', () => {
  it('lets the send in flight finish and its write land, sends nothing more, releases the lock, then exits', async () => {
    writeQueue([call(1), call(2), call(3)])
    const first = holdCall(1)
    vi.resetModules()
    const main = await import('../daemon/main.js')
    const running = main.replayQueue(() => config as never)
    await first.reached()
    expect(fs.existsSync(`${queueFile()}.lock`)).toBe(true)

    const shutdown = main.requestShutdown(5_000)
    first.release(200)
    await shutdown
    await running

    expect(requests).toEqual([`PATCH ${API}${P}/iss_1`])
    expect(queued()?.map((e) => e.path)).toEqual([`${P}/iss_2`, `${P}/iss_3`])
    expect(fs.existsSync(`${queueFile()}.lock`)).toBe(false)

    await main.replayQueue(() => config as never)
    expect(requests).toHaveLength(1)
  })

  it('waits only a bounded time for a send that never finishes', async () => {
    writeQueue([call(1)])
    const first = holdCall(1)
    vi.resetModules()
    const main = await import('../daemon/main.js')
    const running = main.replayQueue(() => config as never)
    await first.reached()
    const started = Date.now()
    await main.requestShutdown(100)
    expect(Date.now() - started).toBeLessThan(2_000)
    first.release(200)
    await running
  })

  it('the SIGTERM handler waits for that, removes the state file and exits 0', async () => {
    fs.mkdirSync(path.join(home, '.conductor'), { recursive: true })
    fs.writeFileSync(path.join(home, '.conductor', 'daemon-state.json'), '{}')
    let handler: (() => void) | undefined
    vi.spyOn(process, 'on').mockImplementation(((event: string, fn: () => void) => {
      if (event === 'SIGTERM') handler = fn
      return process
    }) as never)
    vi.resetModules()
    const main = await import('../daemon/main.js')
    const exit = vi.fn()
    main.installSigtermHandler(exit)
    handler!()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(fs.existsSync(path.join(home, '.conductor', 'daemon-state.json'))).toBe(false)
  })
})

describe('queueChange (the MCP offline queue) on an unparsable file', () => {
  const asides = () => fs.readdirSync(path.join(home, '.conductor')).filter((f) => f.startsWith('sync-queue.json.unreadable-'))

  it('moves the file aside byte for byte, queues the change in a fresh file, and says where the old one went', async () => {
    const damaged = '[{"method":"PATCH","path":"/api/v2/x","timestamp":"t","source":"mcp"},'
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    fs.writeFileSync(queueFile(), damaged)
    const { queueChange } = await import('../mcp/queue.js')
    const notes: string[] = []
    expect(queueChange({ method: 'POST', path: '/api/v2/y', timestamp: 't2' }, notes)).toBe(1)
    expect(asides()).toHaveLength(1)
    expect(asides()[0]).toMatch(/^sync-queue\.json\.unreadable-\d{8}T\d{6}Z$/)
    expect(fs.readFileSync(path.join(home, '.conductor', asides()[0]), 'utf8')).toBe(damaged)
    expect(queued()?.map((e) => e.path)).toEqual(['/api/v2/y'])
    expect(notes.join(' ')).toContain(path.join(home, '.conductor', asides()[0]))
    expect(fs.readdirSync(path.join(home, '.conductor')).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('does the same for JSON that is not an array, and never reuses an aside name', async () => {
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    const { queueChange } = await import('../mcp/queue.js')
    fs.writeFileSync(queueFile(), '{"a":1}')
    queueChange({ method: 'POST', path: '/api/v2/y', timestamp: 't2' }, [])
    fs.writeFileSync(queueFile(), '{"b":2}')
    queueChange({ method: 'POST', path: '/api/v2/z', timestamp: 't3' }, [])
    const contents = asides().map((f) => fs.readFileSync(path.join(home, '.conductor', f), 'utf8')).sort()
    expect(contents).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('a failure to read for another reason throws, without quoting any file content, and moves nothing', async () => {
    fs.mkdirSync(queueFile(), { recursive: true }) // a directory where the file should be: EISDIR
    const { queueChange } = await import('../mcp/queue.js')
    let message = ''
    try {
      queueChange({ method: 'POST', path: '/api/v2/y', timestamp: 't2' })
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toMatch(/NOT queued/)
    expect(message).toContain('EISDIR')
    expect(asides()).toEqual([])
  })

  it('the replayers log a fixed phrase, not the JSON parser message with a fragment of the file', async () => {
    const errors: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => { errors.push(String(s)); return true }) as never)
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    fs.writeFileSync(queueFile(), '[{"method":"POST","body":{"token":"HUNTER2')
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
    await replayQueuedMcpCalls(() => config as never)
    const { readQueueFileStrict } = await import('../lib/queue-replay.js')
    expect(() => readQueueFileStrict(queueFile())).toThrow('not valid JSON')
    expect(errors.join('')).not.toContain('HUNTER2')
    expect(fs.readFileSync(queueFile(), 'utf8')).toContain('HUNTER2')
    expect(asides()).toEqual([])
  })

  it('a tool that queues offline puts the moved-aside path in its warning', async () => {
    fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
    fs.writeFileSync(queueFile(), 'oops{')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const { setWorkItemStatus } = await import('../mcp/tools/issues.js')
    const result = await setWorkItemStatus({ issueId: 'iss_1', status: 'DONE' } as never, config as never)
    expect(result['warning']).toContain('change queued')
    expect(result['warning']).toContain(path.join(home, '.conductor', asides()[0]))
    expect(result['queueSize']).toBe(1)
  })

  it('still appends to a valid queue, and creates the file when there is none', async () => {
    const { queueChange } = await import('../mcp/queue.js')
    expect(queueChange({ method: 'POST', path: '/api/v2/a', timestamp: 't1' })).toBe(1)
    expect(queueChange({ method: 'POST', path: '/api/v2/b', timestamp: 't2' })).toBe(2)
    expect(queued()?.map((e) => e.path)).toEqual(['/api/v2/a', '/api/v2/b'])
  })
})

// ─── COND-136: a stored call can only reach the configured API origin, under /api/vN/ ───────────────────

const UNSAFE_PATHS = [
  '@evil.com/x', '.evil.com/x', '//evil.com/x', 'https://evil.com/x', '/other/x',
  '/api/v2//evil.com/x', '/api/v2/x@evil.com', '/api/x', '/api/v2', 'http://evil.com/api/v2/x', '/api/v2/x\\@evil.com',
]
const unsentRoot = () => path.join(home, '.conductor', 'unsent')
const unsentFiles = (): string[] => {
  const out: string[] = []
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name)))
  }
  walk(unsentRoot())
  return out
}

describe.each<Who>(['daemon', 'mcp'])('TP-134 the %s replay refuses stored calls that could leave the API', (who) => {
  async function runWhole(): Promise<void> {
    vi.resetModules()
    if (who === 'daemon') {
      const { replayAfterUpgrade } = await import('../daemon/main.js')
      await replayAfterUpgrade(() => config as never)
    } else {
      const { runQueueUpgrade } = await import('../lib/upgrade-documents.js')
      const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
      await runQueueUpgrade(() => config as never, () => undefined)
      await replayQueuedMcpCalls(() => config as never)
    }
  }

  it.each(UNSAFE_PATHS)('%s is never sent, and is moved to unsent/ with its reason', async (bad) => {
    writeQueue([{ method: 'POST', path: bad, body: { secret: 'S' }, timestamp: '2026-01-01T00:00:01Z', source: 'mcp' }, call(2)])

    await runWhole()

    expect(requests).toEqual([`PATCH ${API}${P}/iss_2`])
    expect(requests.join(' ')).not.toContain('evil.com')
    expect(fs.existsSync(queueFile())).toBe(false)
    const files = unsentFiles()
    expect(files.some((f) => f.endsWith('.json') && fs.readFileSync(f, 'utf8').includes(JSON.stringify(bad).slice(1, -1)))).toBe(true)
    const { listUnsentDocuments } = await import('../lib/upgrade-documents.js')
    expect(listUnsentDocuments().map((u) => u.reason).join(' ')).toContain('unsafe path')
  })

  it.each(UNSAFE_PATHS)('%s stays unsent and is never fetched even when the upgrade step has not run', async (bad) => {
    writeQueue([{ method: 'POST', path: bad, timestamp: 't', source: 'mcp' }])
    await (await startReplay(who)).done
    expect(requests).toEqual([])
  })

  it('a normal /api/v2/ call (query string included) still replays', async () => {
    writeQueue([call(1, { path: `${P}/iss_1?since=2026-01-01T00:00:00Z` })])
    await runWhole()
    expect(requests).toEqual([`PATCH ${API}${P}/iss_1?since=2026-01-01T00:00:00Z`])
    expect(unsentFiles()).toEqual([])
  })
})

describe('TP-134 the URL built right before a send must keep the configured origin', () => {
  it('builds the URL for a safe path and refuses one that changes the origin, or an unusable API URL', async () => {
    const { buildReplayUrl } = await import('../lib/queue-replay.js')
    expect(buildReplayUrl(API, `${P}/iss_1`)).toBe(`${API}${P}/iss_1`)
    expect(() => buildReplayUrl(API, '@evil.com/x')).toThrow(/unsafe path/)
    expect(() => buildReplayUrl('not a url', `${P}/iss_1`)).toThrow()
    // a configured API URL that itself ends in userinfo-style text must not let the path re-point the host
    expect(() => buildReplayUrl('https://api.replay-rules.test@', `${P}/x`)).toThrow()
  })
})

describe('TP-134 status does not count refused entries as queued calls', () => {
  it('leaves them out of the queued-call count', async () => {
    writeQueue([{ method: 'POST', path: '@evil.com/x', timestamp: 't' }, call(1)])
    const { readQueuedMcpCalls } = await import('../commands/status.js')
    expect(readQueuedMcpCalls()).toEqual({ count: 1 })
  })
})
