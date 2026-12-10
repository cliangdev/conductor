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
  beforeEach(() => {
    vi.resetModules()
    watchCalls.length = 0
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })
  afterEach(() => vi.restoreAllMocks())

  it('does not exit when no repo is linked', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { startWatcher } = await import('../daemon/watcher.js')
    startWatcher(() => noRepoConfig)
    expect(exit).not.toHaveBeenCalled()
    expect(err).not.toHaveBeenCalledWith(expect.stringContaining('conductor init'))
  })
})
