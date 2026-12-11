import { spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
import { Command } from 'commander'
import { readConfig } from '../lib/config.js'
import { CLI_VERSION } from '../lib/version.js'
import { refreshInstalledPluginAssets } from '../lib/plugin-assets.js'
import { readDaemonState, deleteDaemonState } from '../daemon/state.js'
import { identifyDaemon, isProcessAlive, readPidFile } from '../lib/daemon-process.js'
import { compareVersions } from '../lib/version.js'
import { restrictMode } from '../lib/queue-replay.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
export const PID_FILE = path.join(CONDUCTOR_DIR, 'daemon.pid')

/** Owner-only (0600), like the rest of ~/.conductor; an existing pid file keeps the mode it has. */
export function writePidFile(pid: number, file: string = PID_FILE): void {
  fs.writeFileSync(file, String(pid), { encoding: 'utf8', mode: 0o600 })
  restrictMode(file, 0o600)
}
export const LOG_FILE = path.join(CONDUCTOR_DIR, 'daemon.log')

function tailLog(lines = 5): string {
  try {
    const content = fs.readFileSync(LOG_FILE, 'utf8')
    return content.trim().split('\n').slice(-lines).join('\n')
  } catch {
    return '(no log output)'
  }
}

/** Returns true if the daemon started and stayed alive, false otherwise. */
export async function startDaemon(): Promise<boolean> {
  refreshInstalledPluginAssets({ log: (message) => console.error(message) })

  const config = readConfig()
  if (!config) {
    console.error('Not authenticated — run conductor login')
    process.exit(78)
    return false
  }

  if (fs.existsSync(PID_FILE)) {
    const pid = readPidFile(PID_FILE)
    const identity = pid === null ? 'not-running' : identifyDaemon(pid)
    if (pid === null || identity === 'not-running' || identity === 'not-daemon') {
      // The pid file outlived its daemon (reboot, SIGKILL): the number is free or someone else's. Never signalled.
      clearStalePidFile()
    } else if (identity === 'unknown') {
      console.log(
        `A process with PID ${pid} is running, but it could not be verified as the Conductor runner (the process list is unavailable here), so it was left alone and no new runner was started. ` +
          'If it is the runner, nothing more is needed. If it is not, delete ~/.conductor/daemon.pid and run: conductor start'
      )
      return true
    } else if (!(await replaceOlderDaemon(pid))) {
      console.log(`Daemon already running (PID ${pid})`)
      return true
    }
  }

  fs.mkdirSync(CONDUCTOR_DIR, { recursive: true, mode: 0o700 })
  restrictMode(CONDUCTOR_DIR, 0o700)
  const logStream = fs.openSync(LOG_FILE, 'a', 0o600)
  restrictMode(LOG_FILE, 0o600)

  const daemonPath = path.join(__dirname, '..', 'daemon', 'main.js')

  const daemon = spawn(process.execPath, [daemonPath], {
    detached: true,
    stdio: ['ignore', logStream, logStream],
  })

  const pid = daemon.pid!
  writePidFile(pid)
  daemon.unref()

  // Wait briefly to catch immediate crashes
  await new Promise(resolve => setTimeout(resolve, 600))

  if (!isProcessAlive(pid)) {
    fs.unlinkSync(PID_FILE)
    console.error(`Daemon failed to start. Last log output:\n${tailLog()}`)
    return false
  }

  console.log(`Daemon started (PID ${pid})`)
  return true
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const STOP_WAIT_MS = 5000
const STOP_POLL_MS = 250

/** Removes the pid file and the state file a dead (or never-ours) pid left behind. */
function clearStalePidFile(): void {
  try {
    fs.unlinkSync(PID_FILE)
  } catch {
    // Already removed.
  }
  try {
    deleteDaemonState()
  } catch {
    // Not ours to fail on.
  }
}

/**
 * A daemon left running across a manual `npm i -g` keeps the old code in memory, and one from before
 * daemon-state.json carried a version is the one that still watches files and uploads them. `pid` has been
 * identified as a Conductor daemon; it is stopped and replaced only when its state file (written by that same
 * pid) shows it is OLDER than this install, or carries no version, and no job is in flight. A newer daemon
 * (another install at a higher version) and a daemon with no state of its own yet (still starting) are left
 * alone. Returns true when the old daemon is gone and a new one should be started.
 */
async function replaceOlderDaemon(pid: number): Promise<boolean> {
  const state = readDaemonState()
  if (!state || typeof state !== 'object' || state.pid !== pid) return false
  if (state.version !== undefined) {
    const order = compareVersions(state.version, CLI_VERSION)
    if (order === null || order === 0) return false
    if (order > 0) {
      console.log(`Daemon (PID ${pid}) runs version ${state.version}, newer than this install (${CLI_VERSION}); left running.`)
      return false
    }
  }

  const inFlight = state.activeRuns?.filter((r) => r.status === 'running').length ?? 0
  if (inFlight > 0) {
    console.log(
      `Daemon (PID ${pid}) is still running the old version because ${inFlight} job${inFlight === 1 ? ' is' : 's are'} in flight. When they finish, run: conductor stop && conductor start`
    )
    return false
  }

  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // Exited on its own in the meantime.
  }
  for (let waited = 0; waited < STOP_WAIT_MS && isProcessAlive(pid); waited += STOP_POLL_MS) {
    await sleep(STOP_POLL_MS)
  }
  if (isProcessAlive(pid)) {
    console.error(`The old daemon (PID ${pid}) did not exit in time, so it was not restarted. Run: conductor stop && conductor start`)
    return false
  }
  try {
    fs.unlinkSync(PID_FILE)
  } catch {
    // Already removed.
  }
  console.log(`Stopped the daemon (PID ${pid}), which was running an older version; starting version ${CLI_VERSION}`)
  return true
}

export function registerStart(program: Command): void {
  program
    .command('start')
    .description('Run the workflow runner in the background, for self-hosted workflow jobs and web renders on this machine')
    .addHelpText('after', `
Examples:
  conductor start`)
    .action(async () => { await startDaemon() })
}
