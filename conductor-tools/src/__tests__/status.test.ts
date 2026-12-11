import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import { Command } from 'commander'

vi.mock('../lib/config.js', () => ({
  readConfig: vi.fn(),
}))

vi.mock('fs')

const mockFs = vi.mocked(fs)

describe('status command', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('isDaemonRunning', () => {
    it('returns false when pid file does not exist', async () => {
      mockFs.readFileSync.mockImplementation(() => {
        throw new Error('ENOENT')
      })

      const { isDaemonRunning } = await import('../commands/status.js')
      expect(isDaemonRunning()).toBe(false)
    })

    it('returns false when pid file has invalid content', async () => {
      mockFs.readFileSync.mockReturnValue('not-a-number')

      const { isDaemonRunning } = await import('../commands/status.js')
      expect(isDaemonRunning()).toBe(false)
    })

    it('returns true when process is alive', async () => {
      mockFs.readFileSync.mockReturnValue('12345')
      const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true)

      const { isDaemonRunning } = await import('../commands/status.js')
      const result = isDaemonRunning()

      expect(result).toBe(true)
      expect(killSpy).toHaveBeenCalledWith(12345, 0)

      killSpy.mockRestore()
    })

    it('returns false when process does not exist', async () => {
      mockFs.readFileSync.mockReturnValue('99999')
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      })

      const { isDaemonRunning } = await import('../commands/status.js')
      expect(isDaemonRunning()).toBe(false)
    })
  })

  describe('getQueueCount', () => {
    it('returns 0 when queue file does not exist', async () => {
      mockFs.readFileSync.mockImplementation(() => {
        throw new Error('ENOENT')
      })

      const { getQueueCount } = await import('../commands/status.js')
      expect(getQueueCount()).toBe(0)
    })

    it('returns 0 when queue file is empty array', async () => {
      mockFs.readFileSync.mockReturnValue('[]')

      const { getQueueCount } = await import('../commands/status.js')
      expect(getQueueCount()).toBe(0)
    })

    it('returns count of items in queue', async () => {
      mockFs.readFileSync.mockReturnValue('[{"id":1},{"id":2},{"id":3}]')

      const { getQueueCount } = await import('../commands/status.js')
      expect(getQueueCount()).toBe(3)
    })

    it('returns 0 when queue file has invalid JSON', async () => {
      mockFs.readFileSync.mockReturnValue('invalid-json')

      const { getQueueCount } = await import('../commands/status.js')
      expect(getQueueCount()).toBe(0)
    })
  })

  describe('getLogFileSizeMb', () => {
    it('returns size in MB when log file exists', async () => {
      mockFs.statSync.mockReturnValue({ size: 5 * 1024 * 1024 } as fs.Stats)

      const { getLogFileSizeMb } = await import('../commands/status.js')
      expect(getLogFileSizeMb()).toBe(5)
    })

    it('returns null when log file does not exist', async () => {
      mockFs.statSync.mockImplementation(() => { throw new Error('ENOENT') })

      const { getLogFileSizeMb } = await import('../commands/status.js')
      expect(getLogFileSizeMb()).toBeNull()
    })

    it('rounds to 1 decimal place', async () => {
      mockFs.statSync.mockReturnValue({ size: 1.55 * 1024 * 1024 } as fs.Stats)

      const { getLogFileSizeMb } = await import('../commands/status.js')
      expect(getLogFileSizeMb()).toBe(1.6)
    })
  })
})

/**
 * TP-50 / AC-P0-11.3: `conductor status` shows the runner's state, the queued MCP call count and the unsent
 * local edits, and no document-sync queue. Temp HOME set before the module loads; pid identity is stubbed so
 * no real process is looked at or signalled.
 */
describe('TP-50 conductor status output', async () => {
  const realFs = await vi.importActual<typeof import('fs')>('fs')
  const os = await import('os')
  const path = await import('path')

  let home: string
  let out: string[]
  let identity: 'daemon' | 'not-running' | 'not-daemon' | 'unknown'
  let killSpy: ReturnType<typeof vi.spyOn>

  const dir = () => path.join(home, '.conductor')
  const put = (name: string, content: string) => {
    realFs.mkdirSync(dir(), { recursive: true })
    realFs.writeFileSync(path.join(dir(), name), content, 'utf8')
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.resetModules()
    vi.doUnmock('fs')
    home = realFs.mkdtempSync(path.join(os.tmpdir(), 'conductor-status-home-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    out = []
    identity = 'not-running'
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')))
    vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { out.push(String(s)); return true }) as never)
    killSpy = vi.spyOn(process, 'kill').mockImplementation((() => true) as never)
    vi.doMock('../lib/daemon-process.js', async () => {
      const actual = await vi.importActual<typeof import('../lib/daemon-process.js')>('../lib/daemon-process.js')
      return { ...actual, identifyDaemon: () => identity }
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.doUnmock('../lib/daemon-process.js')
    vi.restoreAllMocks()
    realFs.rmSync(home, { recursive: true, force: true })
  })

  async function run(...args: string[]): Promise<string> {
    const { registerStatus } = await import('../commands/status.js')
    const program = new Command()
    program.exitOverride()
    registerStatus(program)
    await program.parseAsync(['node', 'conductor', 'status', ...args])
    return out.join('\n')
  }

  it('says the runner is running, with pid, version and jobs in flight, and never signals it', async () => {
    identity = 'daemon'
    put('daemon.pid', '4242')
    put('daemon-state.json', JSON.stringify({
      pid: 4242, version: '0.71.0', startedAt: '2026-12-10T00:00:00Z', pollMode: 'idle', lastPollAt: null,
      consecutiveErrors: 0, eventsThisSession: 0, syncQueueSize: 0,
      activeRuns: [{ runId: 'r1', issueTitle: 't', jobName: 'j', status: 'running', startedAt: 'x' }, { runId: 'r0', issueTitle: 't', jobName: 'j', status: 'completed', startedAt: 'x' }],
    }))
    const text = await run()
    expect(text).toContain('Runner: running (PID 4242, version 0.71.0, 1 job in flight)')
    expect(killSpy).not.toHaveBeenCalled()
  })

  it('says not running when there is no pid file, and leaves a stale pid file alone', async () => {
    expect(await run()).toContain('Runner: not running')
    out.length = 0
    identity = 'not-daemon'
    put('daemon.pid', '777')
    expect(await run()).toContain('Runner: not running')
    expect(realFs.existsSync(path.join(dir(), 'daemon.pid'))).toBe(true)
  })

  it('says it could not verify the process when its identity is unknown', async () => {
    identity = 'unknown'
    put('daemon.pid', '555')
    const text = await run()
    expect(text).toMatch(/Runner: could not verify \(PID 555 /)
    expect(text).not.toContain('Runner: running')
    expect(text).not.toContain('Runner: not running')
  })

  it('shows the number of queued MCP calls and no document or sync queue', async () => {
    const P = '/api/v2/projects/p/work-items'
    put('sync-queue.json', JSON.stringify([
      { method: 'POST', path: P, body: {}, timestamp: 't1', source: 'mcp' },
      { method: 'PATCH', path: `${P}/i1`, body: { status: 'DONE' }, timestamp: 't2', source: 'mcp' },
    ]))
    const text = await run()
    expect(text).toContain('Queued MCP calls: 2')
    expect(text).not.toMatch(/sync queue|document queue/i)
  })

  it('shows 0 queued MCP calls when there is no queue file', async () => {
    expect(await run()).toContain('Queued MCP calls: 0')
  })

  it('does not count old document-sync entries as MCP calls', async () => {
    const P = '/api/v2/projects/p/work-items'
    put('sync-queue.json', JSON.stringify([
      { method: 'PUT', path: `${P}/i1/documents/prd.md`, body: {}, timestamp: 't1' },
      { method: 'POST', path: P, body: {}, timestamp: 't2', source: 'mcp' },
    ]))
    expect(await run()).toContain('Queued MCP calls: 1')
  })

  it('reports an unparsable queue as could not be read (never 0), without quoting its content', async () => {
    put('sync-queue.json', '[{"method":"POST","body":{"secret":"HUNTER2')
    const text = await run()
    expect(text).toMatch(/Queued MCP calls: could not be read/)
    expect(text).not.toContain('HUNTER2')
    expect(text).not.toContain('Queued MCP calls: 0')
    expect(realFs.readFileSync(path.join(dir(), 'sync-queue.json'), 'utf8')).toContain('HUNTER2')
  })

  it('lists queue files an earlier write moved aside as unreadable', async () => {
    put('sync-queue.json.unreadable-20261210T101500Z', 'garbage')
    const text = await run()
    expect(text).toContain(path.join(dir(), 'sync-queue.json.unreadable-20261210T101500Z'))
  })

  it('says none when there are no unsent edits', async () => {
    expect(await run()).toContain('Unsent local edits: none')
  })

  it('lists each unsent edit with where the file is and why', async () => {
    const saved = path.join(dir(), 'unsent', 'p1', 'iss_1', 'prd.html')
    realFs.mkdirSync(path.dirname(saved), { recursive: true })
    realFs.writeFileSync(saved, 'x')
    put('unsent-index.json', JSON.stringify({
      version: 1,
      queued: [{ projectId: 'p1', issueId: 'iss_1', filename: 'prd.html', path: saved, reason: 'queued write from the old sync, kept here and not sent' }],
      differing: [],
    }))
    const text = await run()
    expect(text).toContain('Unsent local edits: 1')
    expect(text).toContain(saved)
    expect(text).toContain('iss_1')
    expect(text).toContain('queued write from the old sync')
  })

  it('shows no document sync queue line in any state', async () => {
    const text = await run()
    expect(text).not.toMatch(/sync queue/i)
    expect(text).not.toMatch(/watcher/i)
  })

  it('--json carries runner, queuedMcpCalls, unreadableQueueFiles and unsentEdits, and no syncQueue', async () => {
    identity = 'daemon'
    put('daemon.pid', '4242')
    put('sync-queue.json', JSON.stringify([{ method: 'POST', path: '/api/v2/x', timestamp: 't', source: 'mcp' }]))
    const parsed = JSON.parse(await run('--json')) as Record<string, any>
    expect(parsed.runner).toMatchObject({ state: 'running', pid: 4242 })
    expect(parsed.queuedMcpCalls).toEqual({ count: 1 })
    expect(parsed.unsentEdits).toEqual([])
    expect(parsed.unreadableQueueFiles).toEqual([])
    expect(parsed.syncQueue).toBeUndefined()
    expect(parsed.daemon).toBeUndefined()
    expect(typeof parsed.log.path).toBe('string')
  })

  it('--json reports an unreadable queue with count null', async () => {
    put('sync-queue.json', 'nope{')
    const parsed = JSON.parse(await run('--json')) as Record<string, any>
    expect(parsed.queuedMcpCalls.count).toBeNull()
    expect(parsed.queuedMcpCalls.error).toMatch(/could not be read/)
  })
})
