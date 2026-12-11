import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/**
 * TP-109 (COND-131): what the daemon keeps. The workflow poller starts, trigger and job events reach the run
 * queue, and queued MCP calls are replayed (after the document upgrade step) at start and every 60 s.
 * Written against the code that still had the file watcher; it must pass unchanged once the watcher is gone.
 * Temp HOME, fetch stubbed, nothing external is started.
 */

vi.mock('chokidar', () => ({
  default: {
    watch: () => {
      const w: Record<string, unknown> = { add: vi.fn(), unwatch: vi.fn(), close: vi.fn().mockResolvedValue(undefined) }
      w.on = vi.fn(() => w)
      return w
    },
  },
}))

const startPoller = vi.fn()
vi.mock('../daemon/poller.js', () => ({ startPoller }))

const runQueues: Array<{ max: number; enqueue: ReturnType<typeof vi.fn>; enqueueJob: ReturnType<typeof vi.fn> }> = []
vi.mock('../daemon/run-queue.js', () => ({
  RunQueue: class {
    enqueue = vi.fn()
    enqueueJob = vi.fn()
    constructor(public max: number) {
      runQueues.push(this)
    }
  },
}))

const API = 'https://api.runner-start.test'
const P = '/api/v2/projects/proj_1/work-items'

let home: string
let repo: string
let requests: Array<{ method: string; url: string }>
let config: { apiKey: string; apiUrl: string; projectId: string; localPath: string; maxConcurrentRuns?: number }

const queueFile = () => path.join(home, '.conductor', 'sync-queue.json')
const writeQueue = (entries: unknown[]) => {
  fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
  fs.writeFileSync(queueFile(), JSON.stringify(entries, null, 2), 'utf8')
}
const readQueue = (): Array<Record<string, unknown>> => JSON.parse(fs.readFileSync(queueFile(), 'utf8'))
const mcpCall = (method: string, p: string, n: number) => ({
  method, path: p, body: { status: 'In Progress' }, timestamp: `2026-01-01T00:00:0${n}Z`, source: 'mcp',
})
const docPut = (p: string, n: number) => ({
  method: 'PUT', path: `${P}/iss_1/documents/${p}`, body: { content: 'x' }, timestamp: `2026-01-01T00:00:0${n}Z`, attempts: 0,
})

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-runner-start-home-'))
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-runner-start-repo-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  fs.mkdirSync(path.join(home, '.conductor'), { recursive: true })
  config = { apiKey: 'k', apiUrl: API, projectId: 'proj_1', localPath: repo, maxConcurrentRuns: 3 }
  requests = []
  runQueues.length = 0
  startPoller.mockClear()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    requests.push({ method: init?.method ?? 'GET', url: String(url) })
    return new Response('{}', { status: 200 })
  }))
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(process, 'on').mockImplementation((() => process) as never)
  vi.useFakeTimers()
  vi.resetModules()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(repo, { recursive: true, force: true })
})

async function startDaemon() {
  const { startDaemonLoops } = await import('../daemon/watcher.js')
  startDaemonLoops(() => config)
  await vi.advanceTimersByTimeAsync(0)
}

describe('the daemon starts the workflow poller', () => {
  it('calls startPoller once with the config getter and an event handler, and sizes the run queue from the config', async () => {
    await startDaemon()
    expect(startPoller).toHaveBeenCalledTimes(1)
    const [getter, handler] = startPoller.mock.calls[0]
    expect(getter()).toBe(config)
    expect(typeof handler).toBe('function')
    expect(runQueues).toHaveLength(1)
    expect(runQueues[0].max).toBe(3)
  })

  it('sends a workflow.trigger and a workflow.job event to the run queue with the payload flattened', async () => {
    await startDaemon()
    const handler = startPoller.mock.calls[0][1] as (events: unknown[]) => Promise<void>
    await handler([
      { eventId: 'e1', type: 'workflow.trigger', payload: { workflowId: 'w1', issueId: 'i1', eventId: 'ignored', type: 'ignored' } },
      { eventId: 'e2', type: 'workflow.job', payload: { jobRunId: 'j1', stepName: 's' } },
      { eventId: 'e3', type: 'something.else', payload: { x: 1 } },
    ])
    const queue = runQueues[0]
    expect(queue.enqueue).toHaveBeenCalledTimes(1)
    expect(queue.enqueue.mock.calls[0][0]).toEqual({ workflowId: 'w1', issueId: 'i1', eventId: 'e1', type: 'workflow.trigger' })
    expect(queue.enqueueJob).toHaveBeenCalledTimes(1)
    expect(queue.enqueueJob.mock.calls[0][0]).toEqual({ jobRunId: 'j1', stepName: 's', eventId: 'e2', type: 'workflow.job' })
  })
})

describe('the daemon replays the queued MCP calls', () => {
  it('sends a queued MCP call once at start and removes it from the queue', async () => {
    writeQueue([mcpCall('PATCH', `${P}/iss_1`, 1)])
    await startDaemon()
    expect(requests).toEqual([{ method: 'PATCH', url: `${API}${P}/iss_1` }])
    expect(fs.existsSync(queueFile())).toBe(false)
  })

  it('replays again on the 60 second cadence, and not before', async () => {
    await startDaemon()
    expect(requests).toEqual([])
    writeQueue([mcpCall('PATCH', `${P}/iss_2`, 1)])
    await vi.advanceTimersByTimeAsync(59_000)
    expect(requests).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(requests).toEqual([{ method: 'PATCH', url: `${API}${P}/iss_2` }])
    expect(fs.existsSync(queueFile())).toBe(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(requests).toHaveLength(1)
  })

  it('runs the document upgrade step first: a file-sync entry is never sent and leaves the queue', async () => {
    writeQueue([docPut('prd.html', 1), mcpCall('POST', P, 2)])
    await startDaemon()
    expect(requests).toEqual([{ method: 'POST', url: `${API}${P}` }])
    expect(fs.readFileSync(path.join(repo, '.conductor', 'unsent', 'iss_1', 'prd.html'), 'utf8')).toBe('x')
    expect(fs.existsSync(queueFile())).toBe(false)
  })

  it('keeps an MCP call that failed, with its attempt counted, for the next tick', async () => {
    vi.mocked(fetch).mockImplementation((async () => new Response('down', { status: 503 })) as never)
    writeQueue([mcpCall('PATCH', `${P}/iss_1`, 1)])
    await startDaemon()
    expect(readQueue()).toHaveLength(1)
    expect(readQueue()[0]).toMatchObject({ path: `${P}/iss_1`, attempts: 1 })
  })
})
