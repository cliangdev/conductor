import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { Command } from 'commander'
import { identifyDaemon, readPidFile, unverifiedMessage } from '../lib/daemon-process.js'

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
export const PID_FILE = path.join(CONDUCTOR_DIR, 'daemon.pid')

function removePidFile(): void {
  try {
    fs.unlinkSync(PID_FILE)
  } catch {
    // Already gone.
  }
}

export function registerStop(program: Command): void {
  program
    .command('stop')
    .description('Stop the workflow runner after its current job, so this machine stops taking jobs')
    .addHelpText('after', `
Examples:
  conductor stop`)
    .action(() => {
      if (!fs.existsSync(PID_FILE)) {
        console.log('Daemon is not running')
        return
      }

      const pid = readPidFile(PID_FILE)
      const identity = pid === null ? 'not-running' : identifyDaemon(pid)

      if (pid === null || identity === 'not-running' || identity === 'not-daemon') {
        // The pid file outlived its daemon; the number is free or belongs to another program. Never signalled.
        removePidFile()
        console.log('Daemon was not running (removed stale PID file)')
      } else if (identity === 'unknown') {
        console.error(unverifiedMessage(pid))
        process.exitCode = 1
      } else {
        try {
          process.kill(pid, 'SIGTERM')
          removePidFile()
          console.log(`Daemon stopped (PID ${pid})`)
        } catch {
          removePidFile()
          console.log('Daemon was not running (removed stale PID file)')
        }
      }
    })
}
