import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** COND-136 / TP-135: files that hold queued bodies or ids are owner-only. Temp HOME; nothing starts a daemon. */

const posix = process.platform !== 'win32'
const API = 'https://api.modes.test'
let home: string
let repo: string

const dir = () => path.join(home, '.conductor')
const mode = (p: string) => fs.statSync(p).mode & 0o777
const names = (d: string, prefix: string) => fs.readdirSync(d).filter((n) => n.startsWith(prefix))

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-modes-')))
  repo = path.join(home, 'repo')
  fs.mkdirSync(repo)
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.spyOn(process, 'umask').mockReturnValue(0o022) // a typical umask would otherwise make 0644/0755 look right
  vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never)
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe.skipIf(!posix)('TP-135 owner-only local files', () => {
  it('the queue is 0600 and its folder 0700 when queueChange creates them', async () => {
    const { queueChange } = await import('../mcp/queue.js')
    queueChange({ method: 'POST', path: '/api/v2/x', body: { a: 1 }, timestamp: 't' })
    expect(mode(path.join(dir(), 'sync-queue.json'))).toBe(0o600)
    expect(mode(dir())).toBe(0o700)
    expect(names(dir(), 'sync-queue.json.')).toEqual([]) // no temp file left behind
  })

  it('a queue that was 0644 becomes 0600 when it is rewritten through the atomic writer', async () => {
    fs.mkdirSync(dir())
    const file = path.join(dir(), 'sync-queue.json')
    fs.writeFileSync(file, '[]', { mode: 0o644 })
    fs.chmodSync(file, 0o644)
    const { queueChange } = await import('../mcp/queue.js')
    queueChange({ method: 'POST', path: '/api/v2/x', timestamp: 't' })
    expect(mode(file)).toBe(0o600)
  })

  it('writeQueueFile and the queue lock are owner-only', async () => {
    const { writeQueueFile, acquireLock } = await import('../lib/queue-replay.js')
    const file = path.join(dir(), 'sync-queue.json')
    writeQueueFile(file, [{ method: 'POST', path: '/api/v2/x', timestamp: 't' }])
    expect(mode(file)).toBe(0o600)
    expect(mode(dir())).toBe(0o700)
    expect(acquireLock(`${file}.lock`)).not.toBeNull()
    expect(mode(`${file}.lock`)).toBe(0o600)
  })

  it('a queue file moved aside as unreadable is 0600 even when it was 0644', async () => {
    fs.mkdirSync(dir())
    const file = path.join(dir(), 'sync-queue.json')
    fs.writeFileSync(file, '{not json', { mode: 0o644 })
    fs.chmodSync(file, 0o644)
    const { queueChange } = await import('../mcp/queue.js')
    queueChange({ method: 'POST', path: '/api/v2/x', timestamp: 't' }, [])
    const aside = names(dir(), 'sync-queue.json.unreadable-')
    expect(aside).toHaveLength(1)
    expect(mode(path.join(dir(), aside[0]!))).toBe(0o600)
  })

  it('unsent files, their folders, the index and .gitignore are owner-only; .gitignore holds *', async () => {
    fs.mkdirSync(dir())
    fs.writeFileSync(path.join(dir(), 'sync-queue.json'), JSON.stringify([
      { method: 'PUT', path: '/api/v2/projects/p1/work-items/iss_1/documents/prd.md', body: { content: 'hello' }, timestamp: '2026-01-01T00:00:00Z' },
    ]))
    const { runQueueUpgrade } = await import('../lib/upgrade-documents.js')
    const config = { apiKey: 'k', apiUrl: API, projectId: 'p1', localPath: repo }
    expect(await runQueueUpgrade(() => config, () => undefined)).toBe(true)

    const unsent = path.join(repo, '.conductor', 'unsent')
    const saved = path.join(unsent, 'iss_1', 'prd.md')
    expect(fs.readFileSync(saved, 'utf8')).toBe('hello')
    expect(mode(saved)).toBe(0o600)
    expect(mode(path.join(unsent, 'iss_1'))).toBe(0o700)
    expect(mode(unsent)).toBe(0o700)
    expect(fs.readFileSync(path.join(unsent, '.gitignore'), 'utf8').trim()).toBe('*')
    expect(mode(path.join(dir(), 'unsent-index.json'))).toBe(0o600)
  })

  it('the unsent folder under ~/.conductor (no linked repo) gets the same treatment', async () => {
    fs.mkdirSync(dir())
    fs.writeFileSync(path.join(dir(), 'sync-queue.json'), JSON.stringify([{ method: 'POST', path: '@evil.com/x', timestamp: 't' }]))
    const { runQueueUpgrade } = await import('../lib/upgrade-documents.js')
    await runQueueUpgrade(() => ({ apiKey: 'k', apiUrl: API, projectId: 'p1' }), () => undefined)
    const root = path.join(dir(), 'unsent')
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').trim()).toBe('*')
    const [file] = fs.readdirSync(path.join(root, 'unknown', 'unknown'))
    expect(mode(path.join(root, 'unknown', 'unknown', file!))).toBe(0o600)
  })

  it('daemon-state.json is 0600 in a 0700 folder', async () => {
    const { writeDaemonState, STATE_FILE_PATH } = await import('../daemon/state.js')
    writeDaemonState({ pid: 1, startedAt: 't', pollMode: 'idle', lastPollAt: null, consecutiveErrors: 0, eventsThisSession: 0, activeRuns: [], syncQueueSize: 0 })
    expect(mode(STATE_FILE_PATH)).toBe(0o600)
    expect(mode(dir())).toBe(0o700)
  })

  it('daemon.pid is 0600', async () => {
    fs.mkdirSync(dir())
    const { writePidFile, PID_FILE } = await import('../commands/start.js')
    writePidFile(4242)
    expect(fs.readFileSync(PID_FILE, 'utf8')).toBe('4242')
    expect(mode(PID_FILE)).toBe(0o600)
  })

  describe('files and folders an older CLI already made keep no loose mode', () => {
    const loose = (p: string, m: number, isDir = false) => {
      if (isDir) fs.mkdirSync(p, { recursive: true })
      else fs.writeFileSync(p, '')
      fs.chmodSync(p, m)
    }

    it('daemon-state.json at 0644 in a 0755 ~/.conductor becomes 0600 / 0700', async () => {
      loose(dir(), 0o755, true)
      loose(path.join(dir(), 'daemon-state.json'), 0o644)
      const { writeDaemonState, STATE_FILE_PATH } = await import('../daemon/state.js')
      writeDaemonState({ pid: 1, startedAt: 't', pollMode: 'idle', lastPollAt: null, consecutiveErrors: 0, eventsThisSession: 0, activeRuns: [], syncQueueSize: 0 })
      expect(mode(STATE_FILE_PATH)).toBe(0o600)
      expect(mode(dir())).toBe(0o700)
    })

    it('daemon.pid at 0644 becomes 0600', async () => {
      loose(dir(), 0o755, true)
      loose(path.join(dir(), 'daemon.pid'), 0o644)
      const { writePidFile, PID_FILE } = await import('../commands/start.js')
      writePidFile(7)
      expect(mode(PID_FILE)).toBe(0o600)
    })

    it('a 0755 ~/.conductor holding the queue becomes 0700 when a change is queued', async () => {
      loose(dir(), 0o755, true)
      const { queueChange } = await import('../mcp/queue.js')
      queueChange({ method: 'POST', path: '/api/v2/x', timestamp: 't' })
      expect(mode(dir())).toBe(0o700)
    })

    it('an existing 0755 unsent/ and issue folder become 0700 when a file is saved there', async () => {
      const unsent = path.join(repo, '.conductor', 'unsent')
      loose(unsent, 0o755, true)
      loose(path.join(unsent, 'iss_1'), 0o755, true)
      fs.mkdirSync(dir(), { recursive: true })
      fs.writeFileSync(path.join(dir(), 'sync-queue.json'), JSON.stringify([
        { method: 'PUT', path: '/api/v2/projects/p1/work-items/iss_1/documents/prd.md', body: { content: 'hi' }, timestamp: '2026-01-01T00:00:00Z' },
      ]))
      const { runQueueUpgrade } = await import('../lib/upgrade-documents.js')
      await runQueueUpgrade(() => ({ apiKey: 'k', apiUrl: API, projectId: 'p1', localPath: repo }), () => undefined)
      expect(mode(unsent)).toBe(0o700)
      expect(mode(path.join(unsent, 'iss_1'))).toBe(0o700)
    })
  })
})
