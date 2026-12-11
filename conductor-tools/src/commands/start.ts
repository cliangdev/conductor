import { spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
import { Command } from 'commander'
import { readConfig } from '../lib/config.js'
import { CLI_VERSION } from '../lib/version.js'
import { refreshInstalledPluginAssets } from '../lib/plugin-assets.js'
import { readDaemonState } from '../daemon/state.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
export const PID_FILE = path.join(CONDUCTOR_DIR, 'daemon.pid')
export const LOG_FILE = path.join(CONDUCTOR_DIR, 'daemon.log')

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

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
    const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10)
    if (isProcessAlive(pid)) {
      if (!(await replaceStaleDaemon(pid))) {
        console.log(`Daemon already running (PID ${pid})`)
        return true
      }
    } else {
      fs.unlinkSync(PID_FILE)
    }
  }

  fs.mkdirSync(CONDUCTOR_DIR, { recursive: true })
  const logStream = fs.openSync(LOG_FILE, 'a')

  const daemonPath = path.join(__dirname, '..', 'daemon', 'main.js')

  const daemon = spawn(process.execPath, [daemonPath], {
    detached: true,
    stdio: ['ignore', logStream, logStream],
  })

  const pid = daemon.pid!
  fs.writeFileSync(PID_FILE, String(pid), 'utf8')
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

/**
 * A daemon left running across a manual `npm i -g` keeps the old code in memory, and a daemon from before
 * daemon-state.json carried a version is the one that still watches files and uploads them. Its state file
 * has no version (or another one), so `conductor start` stops it and starts this version's daemon, unless a
 * job is in flight. A daemon with no state file yet is still starting and is left alone.
 * Returns true when the old daemon is gone and a new one should be started.
 */
async function replaceStaleDaemon(pid: number): Promise<boolean> {
  const state = readDaemonState()
  if (!state || typeof state !== 'object' || state.version === CLI_VERSION) return false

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
    .description('Start the file watcher daemon')
    .addHelpText('after', `
Examples:
  conductor start`)
    .action(async () => { await startDaemon() })
}
