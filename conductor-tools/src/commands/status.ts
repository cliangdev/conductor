import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { Command } from 'commander'
import { identifyDaemon, readPidFile, type DaemonIdentity } from '../lib/daemon-process.js'
import { readQueueFileStrict, isFileSyncEntry, isUnsafePathEntry } from '../lib/queue-replay.js'
import { listUnsentDocuments, type UnsentDocument } from '../lib/upgrade-documents.js'
import { readDaemonState } from '../daemon/state.js'

export function formatRelativeTime(dateStr: string): string {
  const diffMs = Date.now() - new Date(dateStr).getTime()
  const diffSec = Math.floor(diffMs / 1000)
  if (diffSec < 60) return `${diffSec}s ago`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  return `${Math.floor(diffSec / 3600)}h ago`
}

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
const DAEMON_PID_PATH = path.join(CONDUCTOR_DIR, 'daemon.pid')
const SYNC_QUEUE_PATH = path.join(CONDUCTOR_DIR, 'sync-queue.json')
export const DAEMON_LOG_PATH = path.join(CONDUCTOR_DIR, 'daemon.log')

export function isDaemonRunning(): boolean {
  try {
    const raw = fs.readFileSync(DAEMON_PID_PATH, 'utf8').trim()
    const pid = parseInt(raw, 10)
    if (isNaN(pid)) {
      fs.unlinkSync(DAEMON_PID_PATH)
      return false
    }
    process.kill(pid, 0)
    return true
  } catch (err) {
    // Process not found — clean up stale PID file
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
      try { fs.unlinkSync(DAEMON_PID_PATH) } catch { /* already gone */ }
    }
    return false
  }
}

export function getDaemonPid(): number | null {
  try {
    const raw = fs.readFileSync(DAEMON_PID_PATH, 'utf8').trim()
    const pid = parseInt(raw, 10)
    if (isNaN(pid)) return null
    process.kill(pid, 0)
    return pid
  } catch {
    return null
  }
}

export function getQueueCount(): number {
  try {
    const raw = fs.readFileSync(SYNC_QUEUE_PATH, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return parsed.length
    return 0
  } catch {
    return 0
  }
}

export function getLogFileSizeMb(): number | null {
  try {
    const stat = fs.statSync(DAEMON_LOG_PATH)
    return Math.round((stat.size / (1024 * 1024)) * 10) / 10
  } catch {
    return null
  }
}

export type RunnerState = 'running' | 'not-running' | 'unverified'

export interface RunnerStatus {
  state: RunnerState
  pid: number | null
  version: string | null
  activeJobs: number | null
}

/** Reads the pid file and asks what that pid is. Never signals it and never removes the pid file. */
export function readRunnerStatus(identify: (pid: number) => DaemonIdentity = identifyDaemon): RunnerStatus {
  const pid = readPidFile(DAEMON_PID_PATH)
  const none: RunnerStatus = { state: 'not-running', pid: null, version: null, activeJobs: null }
  if (pid === null) return none
  const identity = identify(pid)
  if (identity === 'unknown') return { state: 'unverified', pid, version: null, activeJobs: null }
  if (identity !== 'daemon') return none
  const state = readDaemonState()
  const own = state && typeof state === 'object' && state.pid === pid ? state : null
  return {
    state: 'running',
    pid,
    version: typeof own?.version === 'string' ? own.version : null,
    activeJobs: Array.isArray(own?.activeRuns) ? own.activeRuns.filter((r) => r?.status === 'running').length : null,
  }
}

export type QueuedCalls = { count: number } | { count: null; error: string }

/** Queued MCP calls. A file that does not parse is "could not be read", never 0; document-sync leftovers are not MCP calls. */
export function readQueuedMcpCalls(): QueuedCalls {
  try {
    return { count: readQueueFileStrict(SYNC_QUEUE_PATH).filter((e) => !isFileSyncEntry(e) && !isUnsafePathEntry(e)).length }
  } catch (err) {
    return { count: null, error: `could not be read (${SYNC_QUEUE_PATH} is ${(err as Error).message}); it was left as it is` }
  }
}

/** Queue files an offline write moved aside because they did not parse. */
export function listUnreadableQueueFiles(): string[] {
  try {
    return fs
      .readdirSync(CONDUCTOR_DIR)
      .filter((n) => n.startsWith('sync-queue.json.unreadable-'))
      .sort()
      .map((n) => path.join(CONDUCTOR_DIR, n))
  } catch {
    return []
  }
}

function safeUnsent(): UnsentDocument[] {
  try {
    return listUnsentDocuments()
  } catch {
    return []
  }
}

function runnerLine(r: RunnerStatus): string {
  if (r.state === 'not-running') return 'Runner: not running'
  if (r.state === 'unverified') {
    return `Runner: could not verify (PID ${r.pid} is in daemon.pid, but the process list is unavailable here, so it was not checked or signalled)`
  }
  const parts = [`PID ${r.pid}`]
  if (r.version) parts.push(`version ${r.version}`)
  if (r.activeJobs !== null) parts.push(`${r.activeJobs} job${r.activeJobs === 1 ? '' : 's'} in flight`)
  return `Runner: running (${parts.join(', ')})`
}

export function registerStatus(program: Command): void {
  program
    .command('status')
    .description('Show runner state, queued MCP calls, and unsent local edits from before the upgrade')
    .option('--json', 'Output status as JSON')
    .addHelpText('after', `
Examples:
  conductor status
  conductor status --json`)
    .action((options: { json?: boolean }) => {
      const runner = readRunnerStatus()
      const queued = readQueuedMcpCalls()
      const unreadable = listUnreadableQueueFiles()
      const unsent = safeUnsent()
      const logSizeMb = getLogFileSizeMb()

      if (options.json) {
        const output = {
          runner,
          queuedMcpCalls: queued,
          unreadableQueueFiles: unreadable,
          unsentEdits: unsent,
          log: { path: DAEMON_LOG_PATH, sizeMb: logSizeMb },
        }
        process.stdout.write(JSON.stringify(output, null, 2) + '\n')
        return
      }

      console.log(runnerLine(runner))
      console.log(
        queued.count === null ? `Queued MCP calls: ${queued.error}` : `Queued MCP calls: ${queued.count}`
      )
      for (const file of unreadable) console.log(`Unreadable queue file, moved aside and kept: ${file}`)
      if (unsent.length === 0) {
        console.log('Unsent local edits: none')
      } else {
        console.log(`Unsent local edits: ${unsent.length} (none were sent; check each file, then delete it once handled)`)
        for (const d of unsent) console.log(`  - ${d.issueId}/${d.filename}: ${d.path}\n    ${d.reason}`)
      }
      if (logSizeMb !== null) {
        console.log(`Log: ${DAEMON_LOG_PATH} (${logSizeMb.toFixed(1)} MB)`)
      } else {
        console.log(`Log: ${DAEMON_LOG_PATH} (not found)`)
      }
    })
}
