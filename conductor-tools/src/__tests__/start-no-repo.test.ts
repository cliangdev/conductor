import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const watchCalls: unknown[][] = []
vi.mock('chokidar', () => {
  const watcher = () => {
    const w: Record<string, unknown> = { add: vi.fn(), unwatch: vi.fn(), close: vi.fn().mockResolvedValue(undefined) }
    w.on = vi.fn(() => w)
    return w
  }
  return { default: { watch: (...args: unknown[]) => { watchCalls.push(args); return watcher() } } }
})
vi.mock('../daemon/state.js', () => ({
  readDaemonState: vi.fn(),
  writeDaemonState: vi.fn(),
  deleteDaemonState: vi.fn(),
}))
vi.mock('../daemon/watch-registry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../daemon/watch-registry.js')>()),
  writeWatchRegistry: vi.fn(),
  deleteWatchRegistry: vi.fn(),
}))

const noRepoConfig = {
  apiKey: 'k',
  projectId: 'proj_a',
  projectName: 'A',
  email: 'a@example.com',
  apiUrl: 'http://localhost:8080',
}

describe('conductor start with no linked repo', () => {
  let home: string
  beforeEach(() => {
    vi.resetModules()
    watchCalls.length = 0
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cond-start-'))
    vi.stubEnv('HOME', home)
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('stays up and polls for jobs', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [] }) })
    vi.stubGlobal('fetch', fetchMock)
    const { startDaemonLoops } = await import('../daemon/watcher.js')

    expect(() => startDaemonLoops(() => noRepoConfig)).not.toThrow()
    await vi.advanceTimersByTimeAsync(61_000)

    expect(exit).not.toHaveBeenCalled()
    const pollUrls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/daemon/events'))
    expect(pollUrls.length).toBeGreaterThanOrEqual(1)
    expect(pollUrls[0]).toBe('http://localhost:8080/api/v1/projects/proj_a/daemon/events')
  })
})
