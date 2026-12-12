import * as fs from 'fs'
import { execFileSync } from 'child_process'

/**
 * Whether a pid from `~/.conductor/daemon.pid` is a Conductor daemon. Every command that signals that pid
 * (`start` replacing an old daemon, `stop`, `upgrade`'s restart) asks here first: after a reboot or a SIGKILL
 * the pid file outlives the daemon, and the number may now belong to an unrelated process of the same user.
 *
 * - `daemon`: alive, and its command line runs `daemon/main.js` (this version) or `daemon/watcher.js` (the
 *   old file watcher), or the same as `.ts` for a dev run. Only then may a caller signal it.
 * - `not-running`: no such process.
 * - `not-daemon`: alive and positively something else. The pid file is stale.
 * - `unknown`: the command line could not be read (Windows has no `ps`; `ps` missing or failing). Callers
 *   never signal, and never treat the pid file as stale, on this answer.
 *
 * The pid is parsed as an integer and handed to `ps` as an argument, never through a shell.
 */
export type DaemonIdentity = 'daemon' | 'not-running' | 'not-daemon' | 'unknown'

export interface IdentityDeps {
  platform: NodeJS.Platform
  isAlive: (pid: number) => boolean
  /** The process's command line; null when there is no such process. Throws when it cannot be read. */
  commandLine: (pid: number) => string | null
}

const DAEMON_SCRIPT = /[\\/]daemon[\\/](?:main|watcher)\.(?:js|ts)(?:\s|$)/

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: it exists but belongs to someone else, which is never our daemon.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function psCommandLine(pid: number): string | null {
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const line = String(out ?? '').trim()
    return line === '' ? null : line
  } catch (err) {
    // ps exits 1 with no output when the pid does not exist; any other failure (ENOENT, EACCES) is "cannot tell".
    if ((err as { status?: number }).status === 1 && !(err as { stdout?: string }).stdout) return null
    throw err
  }
}

const defaultDeps: IdentityDeps = { platform: process.platform, isAlive: isProcessAlive, commandLine: psCommandLine }

export function identifyDaemon(pid: number, deps: Partial<IdentityDeps> = {}): DaemonIdentity {
  const d = { ...defaultDeps, ...deps }
  if (!Number.isInteger(pid) || pid <= 0) return 'not-running'
  if (!d.isAlive(pid)) return 'not-running'
  if (d.platform === 'win32') return 'unknown'
  let command: string | null
  try {
    command = d.commandLine(pid)
  } catch {
    return 'unknown'
  }
  if (command === null) return 'not-running'
  return DAEMON_SCRIPT.test(command) ? 'daemon' : 'not-daemon'
}

/** The pid in daemon.pid as a positive integer, or null when the file is missing or holds anything else. */
export function readPidFile(file: string): number | null {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim()
    if (!/^\d+$/.test(raw)) return null
    const pid = Number(raw)
    return pid > 0 ? pid : null
  } catch {
    return null
  }
}

/** Why a daemon was left alone when its identity could not be established, with what the user can do. */
export function unverifiedMessage(pid: number): string {
  return `Could not verify that PID ${pid} is the Conductor daemon (the process list is unavailable here), so it was not signalled. If it is, stop that process yourself (on Windows: taskkill /PID ${pid}); if it is not, delete ~/.conductor/daemon.pid.`
}
