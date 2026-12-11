import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Command } from 'commander'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock('fs')
vi.mock('child_process')

const mockFs = vi.mocked(fs)
const realFs = await vi.importActual<typeof import('fs')>('fs')
const mockChildProcess = vi.mocked(await import('child_process'))

const DAEMON_CMD = '/usr/local/bin/node /usr/lib/node_modules/@cliangdev/conductor/dist/daemon/main.js'
const OLD_DAEMON_CMD = '/usr/local/bin/node /usr/lib/node_modules/@cliangdev/conductor/dist/daemon/watcher.js'
/** What `ps -p <pid> -o command=` answers: a command line, null (no such process), or an Error (cannot run). */
function psSays(answer: string | Error | null) {
  mockChildProcess.execFileSync.mockImplementation((() => {
    if (answer instanceof Error) throw answer
    if (answer === null) throw Object.assign(new Error('exit 1'), { status: 1, stdout: '' })
    return answer
  }) as never)
}

const mockReadConfig = vi.fn()
vi.mock('../lib/config.js', () => ({ readConfig: mockReadConfig }))

const mockConfig = {
  apiKey: 'test-key',
  projectId: 'proj_123',
  projectName: 'Test Project',
  email: 'test@example.com',
  apiUrl: 'http://localhost:8080',
  localPath: '/home/user/myproject',
}

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
const STATE_FILE = path.join(CONDUCTOR_DIR, 'daemon-state.json')
const { version: CLI_VERSION } = JSON.parse(realFs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as { version: string }
const runningState = {
  pid: 99999, startedAt: '2026-01-01T00:00:00Z', pollMode: 'idle', lastPollAt: null,
  consecutiveErrors: 0, eventsThisSession: 0, activeRuns: [], syncQueueSize: 0,
}
const PID_FILE = path.join(CONDUCTOR_DIR, 'daemon.pid')

function makeProgram() {
  const program = new Command()
  program.exitOverride()
  return program
}

// ─── T35: start command ───────────────────────────────────────────────────────

describe('conductor start', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    psSays(DAEMON_CMD)
    mockReadConfig.mockReturnValue(mockConfig)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('creates daemon.pid file with spawned process PID', async () => {
    vi.useFakeTimers()

    mockFs.existsSync.mockReturnValue(false)
    mockFs.mkdirSync.mockReturnValue(undefined)
    mockFs.openSync.mockReturnValue(3 as unknown as number)
    mockFs.writeFileSync.mockReturnValue(undefined)

    const fakeDaemon = {
      pid: 12345,
      unref: vi.fn(),
    }
    mockChildProcess.spawn.mockReturnValue(fakeDaemon as ReturnType<typeof import('child_process').spawn>)

    // Simulate process staying alive after the startup wait
    const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStart } = await import('../commands/start.js')
    const program = makeProgram()
    registerStart(program)

    const parsePromise = program.parseAsync(['node', 'conductor', 'start'])
    await vi.runAllTimersAsync()
    await parsePromise

    expect(mockFs.writeFileSync).toHaveBeenCalledWith(PID_FILE, '12345', { encoding: 'utf8', mode: 0o600 })
    expect(fakeDaemon.unref).toHaveBeenCalled()
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('12345'))

    killSpy.mockRestore()
    consoleSpy.mockRestore()
    vi.useRealTimers()
  })

  it('exits 78 when not authenticated', async () => {
    mockReadConfig.mockReturnValue(null)

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    const { registerStart } = await import('../commands/start.js')
    const program = makeProgram()
    registerStart(program)

    await program.parseAsync(['node', 'conductor', 'start'])

    expect(exitSpy).toHaveBeenCalledWith(78)

    consoleSpy.mockRestore()
    exitSpy.mockRestore()
  })

  it('skips spawn when daemon is already running', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockImplementation(((p: unknown) =>
      String(p).endsWith('daemon-state.json') ? JSON.stringify({ ...runningState, version: CLI_VERSION }) : '99999') as never)

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStart } = await import('../commands/start.js')
    const program = makeProgram()
    registerStart(program)

    await program.parseAsync(['node', 'conductor', 'start'])

    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('99999'))

    killSpy.mockRestore()
    consoleSpy.mockRestore()
  })

  it('when the pid cannot be identified, says so instead of "Daemon already running", and starts nothing', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue('99999' as never)
    psSays(new Error('ps: command not found'))
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')))

    const { registerStart } = await import('../commands/start.js')
    const program = makeProgram()
    registerStart(program)
    await program.parseAsync(['node', 'conductor', 'start'])

    const text = logs.join('\n')
    expect(text).not.toContain('Daemon already running')
    expect(text).toContain('A process with PID 99999 is running')
    expect(text).toContain('could not be verified as the Conductor runner')
    expect(text).toContain('daemon.pid')
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
    expect(killSpy).not.toHaveBeenCalledWith(99999, 'SIGTERM')
    killSpy.mockRestore()
  })

  it('removes stale pid file and starts daemon when previous process is gone', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue('88888')
    mockFs.unlinkSync.mockReturnValue(undefined)
    mockFs.mkdirSync.mockReturnValue(undefined)
    mockFs.openSync.mockReturnValue(3 as unknown as number)
    mockFs.writeFileSync.mockReturnValue(undefined)

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('ESRCH')
    })

    const fakeDaemon = { pid: 77777, unref: vi.fn() }
    mockChildProcess.spawn.mockReturnValue(fakeDaemon as ReturnType<typeof import('child_process').spawn>)

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStart } = await import('../commands/start.js')
    const program = makeProgram()
    registerStart(program)

    await program.parseAsync(['node', 'conductor', 'start'])

    expect(mockFs.unlinkSync).toHaveBeenCalledWith(PID_FILE)
    expect(mockFs.writeFileSync).toHaveBeenCalledWith(PID_FILE, '77777', { encoding: 'utf8', mode: 0o600 })

    killSpy.mockRestore()
    consoleSpy.mockRestore()
  })
})

// ─── COND-131: a daemon left running across a manual `npm i -g` ───────────────

describe('conductor start with a daemon from an older install still running', () => {
  const OLD_PID = 41414
  const NEW_PID = 52525

  /** daemon.pid holds OLD_PID; the old daemon exits as soon as it is sent SIGTERM. */
  function oldDaemon(state: object | null) {
    let alive = true
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockImplementation(((p: unknown) => {
      if (String(p).endsWith('daemon.pid')) return String(OLD_PID)
      if (String(p).endsWith('daemon-state.json') && state) return JSON.stringify(state)
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }) as never)
    mockFs.unlinkSync.mockReturnValue(undefined)
    mockFs.mkdirSync.mockReturnValue(undefined)
    mockFs.openSync.mockReturnValue(3 as unknown as number)
    mockFs.writeFileSync.mockReturnValue(undefined)
    const kill = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      if (signal === 'SIGTERM' && pid === OLD_PID) alive = false
      if (!alive && pid === OLD_PID) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      return true
    }) as never)
    mockChildProcess.spawn.mockReturnValue({ pid: NEW_PID, unref: vi.fn() } as unknown as ReturnType<typeof import('child_process').spawn>)
    return kill
  }

  async function runStart(): Promise<string> {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { registerStart } = await import('../commands/start.js')
    const program = makeProgram()
    registerStart(program)
    const done = program.parseAsync(['node', 'conductor', 'start'])
    await vi.runAllTimersAsync()
    await done
    return log.mock.calls.flat().join('\n')
  }

  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    vi.useFakeTimers()
    psSays(OLD_DAEMON_CMD)
    mockReadConfig.mockReturnValue(mockConfig)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('stops a daemon whose state file has no version (the old file watcher) and starts the new one from daemon/main.js', async () => {
    const kill = oldDaemon({ ...runningState, pid: OLD_PID })
    const output = await runStart()

    expect(kill).toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(mockChildProcess.spawn).toHaveBeenCalledTimes(1)
    const [, args] = mockChildProcess.spawn.mock.calls[0] as unknown as [string, string[]]
    expect(path.basename(args[0])).toBe('main.js')
    expect(path.basename(path.dirname(args[0]))).toBe('daemon')
    expect(mockFs.writeFileSync).toHaveBeenCalledWith(PID_FILE, String(NEW_PID), { encoding: 'utf8', mode: 0o600 })
    expect(output).not.toContain('already running')
  })

  it('stops a daemon that reports another version', async () => {
    const kill = oldDaemon({ ...runningState, pid: OLD_PID, version: '0.0.1' })
    await runStart()
    expect(kill).toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(mockChildProcess.spawn).toHaveBeenCalledTimes(1)
  })

  it('leaves a daemon of this version alone and reports it as running', async () => {
    const kill = oldDaemon({ ...runningState, pid: OLD_PID, version: CLI_VERSION })
    const output = await runStart()
    expect(kill).not.toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
    expect(output).toContain(`already running (PID ${OLD_PID})`)
  })

  it('leaves an old daemon running, and says so, while a job is in flight', async () => {
    const kill = oldDaemon({
      ...runningState, pid: OLD_PID,
      activeRuns: [{ runId: 'r1', issueTitle: 't', jobName: 'j', status: 'running', startedAt: '2026-01-01T00:00:00Z' }],
    })
    const output = await runStart()
    expect(kill).not.toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
    expect(output).toMatch(/old version/)
    expect(output).toContain('conductor stop && conductor start')
  })

  it('never signals a live pid that is not a daemon (a leftover pid file after a reboot): the files are replaced and a new daemon starts', async () => {
    psSays('/Applications/Editor.app/Contents/MacOS/Editor --some-flag')
    const kill = oldDaemon({ ...runningState, pid: OLD_PID })
    const output = await runStart()

    expect(kill).not.toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM' || c[1] === 'SIGKILL')).toEqual([])
    expect(mockFs.unlinkSync).toHaveBeenCalledWith(PID_FILE)
    expect(mockFs.unlinkSync).toHaveBeenCalledWith(STATE_FILE)
    expect(mockChildProcess.spawn).toHaveBeenCalledTimes(1)
    expect(mockFs.writeFileSync).toHaveBeenCalledWith(PID_FILE, String(NEW_PID), { encoding: 'utf8', mode: 0o600 })
    expect(output).not.toContain('already running')
  })

  it('asks the process list for the pid as an argument, never through a shell', async () => {
    oldDaemon({ ...runningState, pid: OLD_PID })
    await runStart()
    expect(mockChildProcess.execFileSync).toHaveBeenCalledWith('ps', ['-p', String(OLD_PID), '-o', 'command='], expect.anything())
    expect(mockChildProcess.execSync.mock.calls.filter((c) => String(c[0]).includes(String(OLD_PID)))).toEqual([])
  })

  it('signals only the daemon whose command line matches, and only that pid', async () => {
    const kill = oldDaemon({ ...runningState, pid: OLD_PID })
    await runStart()
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([[OLD_PID, 'SIGTERM']])
  })

  it('does not signal and says what to do when the process list is unavailable', async () => {
    psSays(Object.assign(new Error('spawn ps ENOENT'), { code: 'ENOENT' }))
    const kill = oldDaemon({ ...runningState, pid: OLD_PID })
    const output = await runStart()
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([])
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
    expect(mockFs.unlinkSync).not.toHaveBeenCalled()
    expect(output).toContain('could not be verified as the Conductor runner')
    expect(output).not.toContain('already running')
    expect(output).toContain('daemon.pid')
  })

  it('does not take a state file written by another pid as proof about this daemon', async () => {
    const kill = oldDaemon({ ...runningState, pid: 777 })
    await runStart()
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([])
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
  })

  it('replaces a daemon that is only OLDER: 0.9.0 is older than 0.71.0, compared as numbers', async () => {
    const kill = oldDaemon({ ...runningState, pid: OLD_PID, version: '0.9.0' })
    await runStart()
    expect(kill).toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(mockChildProcess.spawn).toHaveBeenCalledTimes(1)
  })

  it('leaves a NEWER daemon (another install at a higher version) running and says so', async () => {
    const kill = oldDaemon({ ...runningState, pid: OLD_PID, version: '99.0.0' })
    const output = await runStart()
    expect(kill.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([])
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
    expect(output).toContain('newer than this install')
  })

  it('leaves a daemon with no state file alone: it is still starting', async () => {
    const kill = oldDaemon(null)
    await runStart()
    expect(kill).not.toHaveBeenCalledWith(OLD_PID, 'SIGTERM')
    expect(mockChildProcess.spawn).not.toHaveBeenCalled()
  })
})

// ─── T35: stop command ────────────────────────────────────────────────────────

describe('conductor stop', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    psSays(DAEMON_CMD)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends SIGTERM and removes pid file when daemon is running', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue('54321')
    mockFs.unlinkSync.mockReturnValue(undefined)

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStop } = await import('../commands/stop.js')
    const program = makeProgram()
    registerStop(program)

    await program.parseAsync(['node', 'conductor', 'stop'])

    expect(killSpy).toHaveBeenCalledWith(54321, 'SIGTERM')
    expect(mockFs.unlinkSync).toHaveBeenCalledWith(PID_FILE)
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('54321'))

    killSpy.mockRestore()
    consoleSpy.mockRestore()
  })

  it('never signals a live pid that is not a daemon: removes the stale pid file instead', async () => {
    psSays('/usr/bin/postgres -D /var/db')
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue('54321')
    mockFs.unlinkSync.mockReturnValue(undefined)
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStop } = await import('../commands/stop.js')
    const program = makeProgram()
    registerStop(program)
    await program.parseAsync(['node', 'conductor', 'stop'])

    expect(killSpy.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([])
    expect(mockFs.unlinkSync).toHaveBeenCalledWith(PID_FILE)
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('stale'))
  })

  it('does not signal, keeps the pid file and says what to do when the process list is unavailable', async () => {
    psSays(Object.assign(new Error('spawn ps ENOENT'), { code: 'ENOENT' }))
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue('54321')
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const exitCode = process.exitCode

    const { registerStop } = await import('../commands/stop.js')
    const program = makeProgram()
    registerStop(program)
    await program.parseAsync(['node', 'conductor', 'stop'])
    process.exitCode = exitCode

    expect(killSpy.mock.calls.filter((c) => c[1] === 'SIGTERM')).toEqual([])
    expect(mockFs.unlinkSync).not.toHaveBeenCalled()
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Could not verify'))
  })

  it('stops an old daemon by the pid in daemon.pid alone, whatever script it was started from', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockImplementation(((p: unknown) => {
      if (String(p).endsWith('daemon.pid')) return '54321'
      throw new Error('stop must not read anything else')
    }) as never)
    mockFs.unlinkSync.mockReturnValue(undefined)
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStop } = await import('../commands/stop.js')
    const program = makeProgram()
    registerStop(program)
    await program.parseAsync(['node', 'conductor', 'stop'])

    expect(killSpy).toHaveBeenCalledWith(54321, 'SIGTERM')
    expect(mockFs.unlinkSync).toHaveBeenCalledWith(PID_FILE)
  })

  it('removes stale pid file when process no longer exists', async () => {
    mockFs.existsSync.mockReturnValue(true)
    mockFs.readFileSync.mockReturnValue('54321')
    mockFs.unlinkSync.mockReturnValue(undefined)

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('ESRCH')
    })
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStop } = await import('../commands/stop.js')
    const program = makeProgram()
    registerStop(program)

    await program.parseAsync(['node', 'conductor', 'stop'])

    expect(mockFs.unlinkSync).toHaveBeenCalledWith(PID_FILE)
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('stale'))

    killSpy.mockRestore()
    consoleSpy.mockRestore()
  })

  it('prints message when daemon is not running', async () => {
    mockFs.existsSync.mockReturnValue(false)

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const { registerStop } = await import('../commands/stop.js')
    const program = makeProgram()
    registerStop(program)

    await program.parseAsync(['node', 'conductor', 'stop'])

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('not running'))

    consoleSpy.mockRestore()
  })
})

// ─── T40: offline queue ───────────────────────────────────────────────────────

// The replay takes a lock file holding a token and re-reads it to confirm ownership, so these tests give the
// lock path its own contents and serve the queue reads from a sequence (the last value repeats).
function queueFs(...reads: string[]) {
  let token = ''
  let i = 0
  mockFs.writeFileSync.mockImplementation(((p: unknown, data: unknown) => {
    if (String(p).endsWith('.lock')) token = String(data)
  }) as never)
  mockFs.readFileSync.mockImplementation(((p: unknown) =>
    String(p).endsWith('.lock') ? token : reads[Math.min(i++, reads.length - 1)]) as never)
}
const queueWrites = () => mockFs.writeFileSync.mock.calls.filter((c) => !String(c[0]).endsWith('.lock'))

describe('queueChange and replayQueue', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('replayQueue replays items and removes successful ones', async () => {
    const pendingEntry = {
      method: 'POST',
      path: '/api/v2/projects/proj_123/work-items/iss_abc/comments/spec.md',
      body: { content: 'hello', filename: 'spec.md' },
      timestamp: '2026-01-01T00:00:00Z',
    }

    queueFs(JSON.stringify([pendingEntry]))
    mockFs.unlinkSync.mockReturnValue(undefined)
    mockFs.mkdirSync.mockReturnValue(undefined)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    })
    vi.stubGlobal('fetch', mockFetch)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    // Successful replay → queue file deleted
    expect(mockFs.rmSync).toHaveBeenCalledWith(path.join(os.homedir(), '.conductor', 'sync-queue.json'), { force: true })
    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:8080/api/v2/projects/proj_123/work-items/iss_abc/comments/spec.md',
      expect.objectContaining({ method: 'POST' })
    )

    vi.unstubAllGlobals()
  })

  it('replayQueue keeps failed items in sync-queue.json', async () => {
    const pendingEntry = {
      method: 'POST',
      path: '/api/v2/projects/proj_123/work-items/iss_abc/comments/spec.md',
      body: { content: 'hello', filename: 'spec.md' },
      timestamp: '2026-01-01T00:00:00Z',
    }

    queueFs(JSON.stringify([pendingEntry]))
    mockFs.mkdirSync.mockReturnValue(undefined)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
      statusText: 'Service Unavailable',
    })
    vi.stubGlobal('fetch', mockFetch)

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    // Failed replay → queue file rewritten with remaining entries
    // Written to a temp file and renamed over the queue, so a reader never sees it half-written
    expect(queueWrites()).toEqual([
      [expect.stringMatching(/sync-queue\.json\.\d+\.tmp$/), expect.stringContaining('spec.md'), { encoding: 'utf8', mode: 0o600 }],
    ])
    expect(mockFs.renameSync).toHaveBeenCalledWith(expect.stringMatching(/sync-queue\.json\.\d+\.tmp$/), path.join(os.homedir(), '.conductor', 'sync-queue.json'))

    consoleSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('replayQueue sends no document write, delete or task upload (COND-121, AC-P0-10.3)', async () => {
    const base = '/api/v2/projects/proj_123/work-items/iss_abc'
    const queued = [
      { method: 'PUT', path: `${base}/documents/spec.md`, body: { content: 'x' }, timestamp: '2026-01-01T00:00:00Z', attempts: 0 },
      { method: 'DELETE', path: `${base}/documents/old.md`, timestamp: '2026-01-01T00:00:01Z', attempts: 0 },
      { method: 'PUT', path: `${base}/tasks`, body: { tasks: [] }, timestamp: '2026-01-01T00:00:02Z', attempts: 0 },
    ]
    queueFs(JSON.stringify(queued))
    mockFs.mkdirSync.mockReturnValue(undefined)
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    vi.stubGlobal('fetch', mockFetch)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    expect(mockFetch).not.toHaveBeenCalled()
    expect(queueWrites()).toEqual([])
    expect(mockFs.rmSync).not.toHaveBeenCalled()

    vi.unstubAllGlobals()
  })

  it('replayQueue does nothing when queue is empty', async () => {
    mockFs.readFileSync.mockImplementation(() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    })

    const mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    expect(mockFetch).not.toHaveBeenCalled()

    vi.unstubAllGlobals()
  })

  it('replayQueue abandons an entry after MAX_REPLAY_ATTEMPTS', async () => {
    const deadEntry = {
      method: 'POST',
      path: '/api/v2/projects/proj_123/work-items/local_999/comments/prd.md',
      body: { content: 'x' },
      timestamp: '2026-01-01T00:00:00Z',
      attempts: 4, // one below the cap
    }
    queueFs(JSON.stringify([deadEntry]))
    mockFs.unlinkSync.mockReturnValue(undefined)
    mockFs.mkdirSync.mockReturnValue(undefined)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: false, status: 503, text: async () => 'Unavailable', statusText: 'Unavailable',
    })
    vi.stubGlobal('fetch', mockFetch)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    // attempts hit 5 → dropped → queue empty → removed, not rewritten
    expect(mockFs.rmSync).toHaveBeenCalledWith(path.join(os.homedir(), '.conductor', 'sync-queue.json'), { force: true })
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Abandoning'))

    consoleSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('replayQueue bumps attempts on a recoverable failure instead of abandoning', async () => {
    const entry = {
      method: 'POST',
      path: '/api/v2/projects/proj_123/work-items/iss_abc/comments/spec.md',
      body: { content: 'x' },
      timestamp: '2026-01-01T00:00:00Z',
      attempts: 0,
    }
    queueFs(JSON.stringify([entry]))
    mockFs.mkdirSync.mockReturnValue(undefined)

    const mockFetch = vi.fn().mockResolvedValue({
      ok: false, status: 503, text: async () => 'Unavailable', statusText: 'Unavailable',
    })
    vi.stubGlobal('fetch', mockFetch)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    const written = JSON.parse(queueWrites()[0][1] as string)
    expect(written).toHaveLength(1)
    expect(written[0].attempts).toBe(1)

    consoleSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('replayQueue preserves entries appended during the drain (race-safe merge)', async () => {
    const original = {
      method: 'POST',
      path: '/api/v2/projects/proj_123/work-items/iss_abc/comments/spec.md',
      body: { content: 'x' },
      timestamp: '2026-01-01T00:00:00Z',
      attempts: 0,
    }
    const appendedDuringDrain = {
      method: 'POST',
      path: '/api/v2/projects/proj_123/work-items/iss_new/comments/prd.md',
      body: { content: 'y' },
      timestamp: '2026-01-02T00:00:00Z',
      attempts: 0,
    }
    // First read (drain snapshot) sees only the original; the post-drain merge
    // read sees a second entry an MCP server appended meanwhile.
    // (The first two reads — before and under the replay lock — see only the original.)
    queueFs(JSON.stringify([original]), JSON.stringify([original]), JSON.stringify([original, appendedDuringDrain]))
    mockFs.unlinkSync.mockReturnValue(undefined)
    mockFs.mkdirSync.mockReturnValue(undefined)

    const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    vi.stubGlobal('fetch', mockFetch)

    const { replayQueue } = await import('../daemon/main.js')
    await replayQueue(() => mockConfig)

    // original drained successfully, but the concurrently-appended entry survives
    const written = JSON.parse(queueWrites().at(-1)![1] as string)
    expect(written).toHaveLength(1)
    expect(written[0].path).toContain('iss_new')

    vi.unstubAllGlobals()
  })
})

// ─── T4.6: log rotation ───────────────────────────────────────────────────────

describe('rotateDaemonLogIfNeeded', () => {
  const CONDUCTOR_DIR_HOME = path.join(os.homedir(), '.conductor')
  const LOG_FILE = path.join(CONDUCTOR_DIR_HOME, 'daemon.log')
  const LOG_FILE_ROTATED = path.join(CONDUCTOR_DIR_HOME, 'daemon.log.1')

  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
  })

  it('renames daemon.log to daemon.log.1 when size >= 5 MB', async () => {
    mockFs.statSync.mockReturnValue({ size: 5 * 1024 * 1024 } as fs.Stats)
    mockFs.renameSync.mockReturnValue(undefined)

    const { rotateDaemonLogIfNeeded } = await import('../daemon/main.js')
    rotateDaemonLogIfNeeded()

    expect(mockFs.renameSync).toHaveBeenCalledWith(LOG_FILE, LOG_FILE_ROTATED)
  })

  it('does not rotate when log file is below 5 MB', async () => {
    mockFs.statSync.mockReturnValue({ size: 4 * 1024 * 1024 } as fs.Stats)
    mockFs.renameSync.mockReturnValue(undefined)

    const { rotateDaemonLogIfNeeded } = await import('../daemon/main.js')
    rotateDaemonLogIfNeeded()

    expect(mockFs.renameSync).not.toHaveBeenCalled()
  })

  it('does not throw when log file does not exist', async () => {
    mockFs.statSync.mockImplementation(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })

    const { rotateDaemonLogIfNeeded } = await import('../daemon/main.js')
    expect(() => rotateDaemonLogIfNeeded()).not.toThrow()
  })

  it('rotates at exactly 5 MB boundary', async () => {
    mockFs.statSync.mockReturnValue({ size: 5 * 1024 * 1024 } as fs.Stats)
    mockFs.renameSync.mockReturnValue(undefined)

    const { rotateDaemonLogIfNeeded } = await import('../daemon/main.js')
    rotateDaemonLogIfNeeded()

    expect(mockFs.renameSync).toHaveBeenCalledTimes(1)
    expect(mockFs.renameSync).toHaveBeenCalledWith(LOG_FILE, LOG_FILE_ROTATED)
  })
})

// ─── TP-47 (COND-131, AC-P0-5.3): the daemon watches no files ─────────────────
// These run against the real filesystem (temp HOME and repo): the file's top-level fs mock is switched off.

describe('TP-47: files under .conductor/issues send nothing and queue nothing', () => {
  const ISSUE = '3f2b1c0e-6a4d-4e55-9b0a-7c1d2e3f4a5b'
  let home: string
  let repo: string
  let requests: string[]

  beforeEach(() => {
    vi.doUnmock('fs')
    vi.doUnmock('child_process')
    vi.resetModules()
    vi.resetAllMocks()
    home = realFs.mkdtempSync(path.join(os.tmpdir(), 'conductor-tp47-home-'))
    repo = realFs.mkdtempSync(path.join(os.tmpdir(), 'conductor-tp47-repo-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    requests = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      requests.push(`${init?.method ?? 'GET'} ${url}`)
      return new Response('{}', { status: 200 })
    }))
    vi.doMock('../daemon/poller.js', () => ({ startPoller: vi.fn() }))
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(process, 'on').mockImplementation((() => process) as never)
  })

  afterEach(() => {
    vi.doUnmock('../daemon/poller.js')
    vi.doMock('fs')
    vi.doMock('child_process')
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    realFs.rmSync(home, { recursive: true, force: true })
    realFs.rmSync(repo, { recursive: true, force: true })
  })

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it('sends 0 requests and writes no queue when files are saved, changed and removed, in the repo and in the legacy home folder', async () => {
    const repoDir = path.join(repo, '.conductor', 'issues', ISSUE)
    const legacyDir = path.join(home, '.conductor', 'proj_123', 'issues', ISSUE)
    for (const dir of [repoDir, legacyDir]) realFs.mkdirSync(dir, { recursive: true })
    // Present before the daemon starts: the old start-up sync uploaded tasks.json and seeded issue.md statuses.
    realFs.writeFileSync(path.join(repoDir, 'tasks.json'), '{"tasks":[{"title":"t"}]}')
    realFs.writeFileSync(path.join(repoDir, 'issue.md'), '---\ntitle: T\nstatus: Draft\n---\nbody')

    const { startDaemonLoops } = await import('../daemon/main.js')
    startDaemonLoops(() => ({ ...mockConfig, localPath: repo, projects: { proj_123: { localPath: repo } } }) as never)
    await sleep(300)
    expect(requests).toEqual([])

    for (const dir of [repoDir, legacyDir]) {
      realFs.writeFileSync(path.join(dir, 'prd.html'), '<h1>new</h1>')
      realFs.writeFileSync(path.join(dir, 'issue.md'), '---\ntitle: T2\nstatus: Done\n---\nchanged')
      realFs.writeFileSync(path.join(dir, 'tasks.json'), '{"tasks":[]}')
    }
    await sleep(1200)
    for (const dir of [repoDir, legacyDir]) {
      realFs.writeFileSync(path.join(dir, 'prd.html'), '<h1>changed</h1>')
      realFs.rmSync(path.join(dir, 'prd.html'))
      realFs.rmSync(path.join(dir, 'tasks.json'))
    }
    await sleep(1200)

    expect(requests).toEqual([])
    expect(realFs.existsSync(path.join(home, '.conductor', 'sync-queue.json'))).toBe(false)
    // and nothing was deleted or rewritten by the daemon either
    expect(realFs.readFileSync(path.join(repoDir, 'issue.md'), 'utf8')).toContain('changed')
  })

  it('never imports a file watcher: no module the daemon loads refers to chokidar or fs.watch', () => {
    const srcRoot = path.resolve(process.cwd(), 'src')
    const seen = new Set<string>()
    const offenders: string[] = []
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      const text = realFs.readFileSync(file, 'utf8')
      if (/chokidar|fs\.watch|watchFile|\bwatch\(/.test(text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))) offenders.push(path.relative(srcRoot, file))
      for (const m of text.matchAll(/from '(\.[^']+)\.js'/g)) visit(path.resolve(path.dirname(file), `${m[1]}.ts`))
    }
    visit(path.join(srcRoot, 'daemon', 'main.ts'))
    expect(seen.size).toBeGreaterThan(5)
    expect(offenders).toEqual([])
    const pkg = JSON.parse(realFs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies)).not.toContain('chokidar')
    expect(realFs.existsSync(path.join(srcRoot, 'daemon', 'watcher.ts'))).toBe(false)
    expect(realFs.existsSync(path.join(srcRoot, 'daemon', 'watch-registry.ts'))).toBe(false)
  })
})
