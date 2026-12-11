import { describe, it, expect, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { runUpgrade, runningDaemonPid } from '../commands/upgrade.js'

interface Daemon { running: boolean; jobs: number; exitsAfterPolls?: number; identity?: 'daemon' | 'not-running' | 'not-daemon' | 'unknown' }

async function run(spawnResult: { status: number | null; error?: Error }, installed: boolean, daemon: Daemon = { running: false, jobs: 0 }) {
  const events: string[] = []
  let polls = 0
  const out: string[] = []
  const err: string[] = []
  const clear = vi.fn()
  const spawn = vi.fn((_c: string, args: string[]) => { events.push(`spawn:${args[0]}`); return spawnResult })
  const code = await runUpgrade({
    spawn: spawn as never,
    log: (m) => out.push(m),
    errLog: (m) => err.push(m),
    clearCache: clear,
    pluginInstalled: () => installed,
    daemonPid: () => (daemon.running ? 4242 : null),
    identify: () => daemon.identity ?? 'daemon',
    terminate: () => { events.push('terminate') },
    isAlive: () => {
      const alive = daemon.exitsAfterPolls === undefined ? true : polls < daemon.exitsAfterPolls
      events.push(`alive:${alive}`)
      return alive
    },
    sleep: async () => { polls++; events.push('sleep') },
    removePidFile: () => { events.push('rmpid') },
    jobsInFlight: () => daemon.jobs,
    cwd: '/repo',
    home: '/home',
  })
  return { events, code, out: out.join('\n'), err: err.join('\n'), clear, spawn }
}

describe('conductor upgrade', () => {
  it('installs @latest with inherited stdio, clears the cache, and points at restart when the plugin is installed', async () => {
    const r = await run({ status: 0 }, true)
    expect(r.code).toBe(0)
    expect(r.spawn).toHaveBeenCalledWith(expect.stringMatching(/^npm/), ['i', '-g', '@cliangdev/conductor@latest'], { stdio: 'inherit' })
    expect(r.clear).toHaveBeenCalled()
    expect(r.out).toContain('Restart Claude Code')
  })

  it('tells the user to run init per repo when no plugin install is detected', async () => {
    const r = await run({ status: 0 }, false)
    expect(r.code).toBe(0)
    expect(r.out).toContain('Run `conductor init` in each repo that uses Conductor to update its Claude commands.')
  })

  it('explains EACCES without suggesting sudo', async () => {
    const r = await run({ status: null, error: Object.assign(new Error('x'), { code: 'EACCES' }) }, true)
    expect(r.code).toBe(1)
    expect(r.err).toContain('Permission denied')
    expect(r.err).toMatch(/nvm|prefix/)
    expect(r.err).toContain('without sudo')
    expect(r.clear).not.toHaveBeenCalled()
  })

  it('explains a non-zero npm exit', async () => {
    const r = await run({ status: 243 }, true)
    expect(r.code).toBe(243)
    expect(r.err).toContain('EACCES')
    expect(r.clear).not.toHaveBeenCalled()
  })

  it('explains npm missing', async () => {
    const r = await run({ status: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }) }, true)
    expect(r.code).toBe(1)
    expect(r.err).toContain('npm was not found')
  })

  it('TP-63: restarts a running daemon when no job is in flight, only after the old process is gone', async () => {
    const r = await run({ status: 0 }, true, { running: true, jobs: 0, exitsAfterPolls: 3 })
    const startAt = r.events.indexOf('spawn:start')
    expect(r.events).toContain('terminate')
    expect(startAt).toBeGreaterThan(r.events.lastIndexOf('alive:true'))
    expect(r.events.indexOf('terminate')).toBeLessThan(startAt)
    expect(r.events.filter((e) => e === 'sleep')).toHaveLength(3)
    expect(r.out).toContain('Daemon restarted')
  })

  it('does not start a second daemon when the old one never exits; prints the manual command', async () => {
    const r = await run({ status: 0 }, true, { running: true, jobs: 0 })
    expect(r.events).not.toContain('spawn:start')
    expect(r.err).toContain('conductor stop && conductor start')
    expect(r.code).toBe(0)
  })

  it('TP-64: leaves the daemon running with a job in flight and prints the restart command', async () => {
    const r = await run({ status: 0 }, true, { running: true, jobs: 1 })
    expect(r.spawn).toHaveBeenCalledTimes(1)
    expect(r.events).not.toContain('terminate')
    expect(r.out).toContain('conductor stop && conductor start')
    expect(r.code).toBe(0)
  })

  it('does nothing about the daemon when none is running', async () => {
    const r = await run({ status: 0 }, true, { running: false, jobs: 0 })
    expect(r.spawn).toHaveBeenCalledTimes(1)
  })

  it('never terminates a pid that is not a Conductor daemon: the stale pid file is removed and nothing is restarted', async () => {
    const r = await run({ status: 0 }, true, { running: true, jobs: 0, identity: 'not-daemon' })
    expect(r.events).not.toContain('terminate')
    expect(r.events).toContain('rmpid')
    expect(r.events).not.toContain('spawn:start')
  })

  it('treats a pid that is gone as a stale pid file and signals nothing', async () => {
    const r = await run({ status: 0 }, true, { running: true, jobs: 0, identity: 'not-running' })
    expect(r.events).not.toContain('terminate')
    expect(r.events).not.toContain('spawn:start')
  })

  it('does not signal and says what to do when the pid cannot be identified', async () => {
    const r = await run({ status: 0 }, true, { running: true, jobs: 0, identity: 'unknown' })
    expect(r.events).not.toContain('terminate')
    expect(r.events).not.toContain('rmpid')
    expect(r.err).toContain('Could not verify')
    expect(r.err).toContain('conductor start')
  })
})

describe('runningDaemonPid reads the pid file strictly', () => {
  const read = (content: string | null) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-upgrade-pid-'))
    const file = path.join(dir, 'daemon.pid')
    if (content !== null) fs.writeFileSync(file, content)
    vi.spyOn(process, 'kill').mockImplementation((() => true) as never)
    try {
      return runningDaemonPid(file)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  it('returns the pid of a file holding just a number', () => {
    expect(read('4242\n')).toBe(4242)
  })

  it.each(['12 34', '4242abc', '', '0', '-5'])('returns null for %j (parseInt would have accepted a prefix)', (content) => {
    expect(read(content)).toBeNull()
  })

  it('returns null when there is no file', () => {
    expect(read(null)).toBeNull()
  })
})
