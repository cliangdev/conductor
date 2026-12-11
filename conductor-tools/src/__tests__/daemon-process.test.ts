import { describe, it, expect } from 'vitest'
import { identifyDaemon, readPidFile } from '../lib/daemon-process.js'
import { compareVersions } from '../lib/version.js'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** The identity rule behind every signal sent to the pid in daemon.pid. Nothing here touches a real process. */

const alive = () => true
const gone = () => false
const id = (command: string | null | Error, extra: Parameters<typeof identifyDaemon>[1] = {}) =>
  identifyDaemon(4242, {
    platform: 'linux',
    isAlive: alive,
    commandLine: () => { if (command instanceof Error) throw command; return command },
    ...extra,
  })

describe('identifyDaemon', () => {
  it.each([
    ['this version', '/usr/local/bin/node /usr/lib/node_modules/@cliangdev/conductor/dist/daemon/main.js'],
    ['the old file watcher', '/usr/local/bin/node /usr/lib/node_modules/@cliangdev/conductor/dist/daemon/watcher.js'],
    ['a path with spaces', '/Users/Some One/My Apps/node /Users/Some One/.nvm/lib/node_modules/@cliangdev/conductor/dist/daemon/main.js'],
    ['a dev run through tsx', 'node --import tsx /work/conductor/conductor-tools/src/daemon/main.ts'],
    ['a Windows path', 'C:\\Program Files\\nodejs\\node.exe C:\\Users\\a\\AppData\\npm\\node_modules\\@cliangdev\\conductor\\dist\\daemon\\main.js'],
  ])('is a daemon: %s', (_n, command) => {
    expect(id(command)).toBe('daemon')
  })

  it.each([
    ['an editor', '/Applications/Editor.app/Contents/MacOS/Editor'],
    ['a database', '/usr/bin/postgres -D /var/lib/postgres'],
    ['another node script', 'node /home/a/app/server.js'],
    ['a file that only mentions the script', 'vim notes-about-daemon-main.js'],
  ])('is not a daemon: %s', (_n, command) => {
    expect(id(command)).toBe('not-daemon')
  })

  it('is not running when the pid is gone, or ps finds nothing', () => {
    expect(id('x', { isAlive: gone })).toBe('not-running')
    expect(id(null)).toBe('not-running')
  })

  it('is unknown when the process list cannot be read, so nothing may be signalled', () => {
    expect(id(Object.assign(new Error('spawn ps ENOENT'), { code: 'ENOENT' }))).toBe('unknown')
  })

  it('is unknown on Windows (no ps), whatever the command line would say', () => {
    expect(id('node daemon/main.js', { platform: 'win32' })).toBe('unknown')
  })

  it('treats a pid that is not a positive integer as not running', () => {
    expect(identifyDaemon(0, { isAlive: alive })).toBe('not-running')
    expect(identifyDaemon(Number.NaN, { isAlive: alive })).toBe('not-running')
    expect(identifyDaemon(-5, { isAlive: alive })).toBe('not-running')
  })
})

describe('readPidFile', () => {
  it('reads only a clean positive integer', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-pid-'))
    const file = path.join(dir, 'daemon.pid')
    try {
      fs.writeFileSync(file, '1234\n')
      expect(readPidFile(file)).toBe(1234)
      for (const bad of ['12abc', '1; rm -rf /', '-4', '0', '', '12 34']) {
        fs.writeFileSync(file, bad)
        expect(readPidFile(file)).toBeNull()
      }
      expect(readPidFile(path.join(dir, 'missing'))).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('compareVersions', () => {
  it('orders numerically, not as strings', () => {
    expect(compareVersions('0.9.0', '0.71.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '0.71.9')).toBeGreaterThan(0)
    expect(compareVersions('0.71.0', '0.71.0')).toBe(0)
    expect(compareVersions('v0.71.0-beta.1', '0.71.0')).toBe(0)
  })
  it('is null for anything that is not a version', () => {
    expect(compareVersions('dev', '0.71.0')).toBeNull()
    expect(compareVersions('0.71.0', '')).toBeNull()
  })
})
