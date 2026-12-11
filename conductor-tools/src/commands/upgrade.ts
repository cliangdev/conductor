import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { spawnSync, type SpawnSyncReturns } from 'child_process'
import { Command } from 'commander'
import chalk from 'chalk'
import { clearCache, PACKAGE_NAME } from '../lib/update-check.js'
import { PID_FILE } from './stop.js'
import { readDaemonState } from '../daemon/state.js'
import { identifyDaemon, unverifiedMessage, type DaemonIdentity } from '../lib/daemon-process.js'
import { getAssetSrcDir, getPluginInstallStatus } from '../lib/plugin-assets.js'

export interface UpgradeDeps {
  spawn: (cmd: string, args: string[], opts: { stdio: 'inherit' }) => Pick<SpawnSyncReturns<Buffer>, 'status' | 'error'>
  log: (msg: string) => void
  errLog: (msg: string) => void
  cwd: string
  home: string
  clearCache: () => void
  pluginInstalled: (globalDir: string, localDir: string) => boolean
  /** Pid of the running daemon, or null when none is. */
  daemonPid: () => number | null
  /** Whether the pid from the pid file is a Conductor daemon; only a `daemon` is ever signalled. */
  identify: (pid: number) => DaemonIdentity
  terminate: (pid: number) => void
  isAlive: (pid: number) => boolean
  sleep: (ms: number) => Promise<void>
  removePidFile: () => void
  /** Runs in the daemon's state file; a job counts as in flight while its status is 'running'. */
  jobsInFlight: () => number
}

function runningDaemonPid(): number | null {
  try {
    const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10)
    return Number.isFinite(pid) && isAlive(pid) ? pid : null
  } catch {
    return null
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function defaults(): UpgradeDeps {
  return {
    spawn: (cmd, args, opts) => spawnSync(cmd, args, opts),
    log: (m) => console.log(m),
    errLog: (m) => console.error(m),
    cwd: process.cwd(),
    home: os.homedir(),
    clearCache: () => clearCache(),
    pluginInstalled: (g, l) => getPluginInstallStatus(getAssetSrcDir(), g, l).location !== 'none',
    daemonPid: runningDaemonPid,
    identify: (pid) => identifyDaemon(pid),
    terminate: (pid) => {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        // already gone
      }
    },
    isAlive,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    removePidFile: () => {
      try {
        fs.unlinkSync(PID_FILE)
      } catch {
        // already removed
      }
    },
    jobsInFlight: () => (readDaemonState()?.activeRuns ?? []).filter((r) => r.status === 'running').length,
  }
}

function permissionHint(): string {
  return ' npm could not write to its global directory. Fix it without sudo by using a Node version manager (nvm, fnm, volta) or an npm prefix you own (`npm config set prefix ~/.npm-global`), then re-run `conductor upgrade`.'
}

/** Returns the process exit code. */
export async function runUpgrade(overrides: Partial<UpgradeDeps> = {}): Promise<number> {
  const deps = { ...defaults(), ...overrides }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  deps.log(`Running: npm i -g ${PACKAGE_NAME}@latest`)
  const res = deps.spawn(npm, ['i', '-g', `${PACKAGE_NAME}@latest`], { stdio: 'inherit' })

  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      deps.errLog(chalk.red(`✗ npm was not found on your PATH. Install Node.js/npm, then run: npm i -g ${PACKAGE_NAME}@latest`))
    } else if (code === 'EACCES' || code === 'EPERM') {
      deps.errLog(chalk.red('✗ Permission denied while running npm.') + permissionHint())
    } else {
      deps.errLog(chalk.red(`✗ Could not run npm: ${res.error.message}`))
    }
    return 1
  }
  if (res.status !== 0) {
    deps.errLog(chalk.red(`✗ npm exited with status ${res.status ?? 'unknown'}.`))
    deps.errLog(`  If you saw EACCES above:${permissionHint()}`)
    return res.status ?? 1
  }

  deps.clearCache()
  deps.log(chalk.green('✓ Conductor CLI updated.'))

  // `conductor init` is interactive (login + project picker), so it is never spawned here. The new
  // version refreshes an installed plugin's commands/skills itself when `conductor mcp` or
  // `conductor start` next runs, so restarting Claude Code is enough for them.
  const installed = deps.pluginInstalled(path.join(deps.home, '.claude'), path.join(deps.cwd, '.claude'))
  if (installed) {
    deps.log("Restart Claude Code to load the new version; this repo's Conductor commands refresh automatically when it starts.")
    deps.log('Run `conductor init` only if you need to re-link a project or repair .mcp.json.')
  } else {
    deps.log('Run `conductor init` in each repo that uses Conductor to update its Claude commands.')
  }
  await restartDaemon(deps)
  return 0
}

const STOP_WAIT_MS = 5000
const STOP_POLL_MS = 250
const MANUAL_RESTART = 'conductor stop && conductor start'

/**
 * Restarts a running daemon on the new version, but never while a job is in flight. The old process is
 * signalled and waited on before the new one starts: its shutdown deletes daemon-state.json (and, for
 * an old daemon, daemon-watch.json), which would otherwise erase the new daemon's files.
 */
async function restartDaemon(deps: UpgradeDeps): Promise<void> {
  const pid = deps.daemonPid()
  if (pid === null) return
  const identity = deps.identify(pid)
  if (identity === 'not-running' || identity === 'not-daemon') {
    // A stale pid file: nothing to restart, and the pid is never signalled.
    deps.removePidFile()
    return
  }
  if (identity === 'unknown') {
    deps.errLog(`${unverifiedMessage(pid)} Then run: conductor start`)
    return
  }
  const inFlight = deps.jobsInFlight()
  if (inFlight > 0) {
    deps.log(`The daemon is still running the old version because ${inFlight} job${inFlight === 1 ? ' is' : 's are'} in flight. When they finish, run: ${MANUAL_RESTART}`)
    return
  }
  deps.terminate(pid)
  for (let waited = 0; waited < STOP_WAIT_MS && deps.isAlive(pid); waited += STOP_POLL_MS) {
    await deps.sleep(STOP_POLL_MS)
  }
  if (deps.isAlive(pid)) {
    deps.errLog(`The old daemon (PID ${pid}) did not exit in time, so it was not restarted. Run: ${MANUAL_RESTART}`)
    return
  }
  deps.removePidFile()
  const started = deps.spawn('conductor', ['start'], { stdio: 'inherit' })
  if (started.status === 0 && !started.error) {
    deps.log(chalk.green('✓ Daemon restarted on the new version.'))
  } else {
    deps.errLog(`Could not start the daemon. Run: conductor start`)
  }
}

export function registerUpgrade(program: Command): void {
  program
    .command('upgrade')
    .description('Update the Conductor CLI to the latest version')
    .addHelpText('after', `
Examples:
  conductor upgrade`)
    .action(async () => {
      process.exitCode = await runUpgrade()
    })
}
