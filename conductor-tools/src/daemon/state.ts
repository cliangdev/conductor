import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { restrictMode, PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../lib/queue-replay.js'

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')

export const STATE_FILE_PATH = path.join(CONDUCTOR_DIR, 'daemon-state.json')

export interface ActiveRun {
  runId: string
  issueTitle: string
  jobName: string
  status: 'running' | 'completed' | 'failed'
  startedAt: string
}

export interface DaemonState {
  pid: number
  /** The CLI version that started the daemon. Absent on a daemon from before this field existed. */
  version?: string
  startedAt: string
  pollMode: 'idle' | 'active'
  lastPollAt: string | null
  consecutiveErrors: number
  eventsThisSession: number
  activeRuns: ActiveRun[]
  syncQueueSize: number
}

export function writeDaemonState(state: DaemonState): void {
  fs.mkdirSync(CONDUCTOR_DIR, { recursive: true, mode: PRIVATE_DIR_MODE })
  restrictMode(CONDUCTOR_DIR, PRIVATE_DIR_MODE)
  fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
  restrictMode(STATE_FILE_PATH, PRIVATE_FILE_MODE)
}

export function readDaemonState(): DaemonState | null {
  try {
    const raw = fs.readFileSync(STATE_FILE_PATH, 'utf8')
    return JSON.parse(raw) as DaemonState
  } catch {
    return null
  }
}

export function deleteDaemonState(): void {
  try {
    fs.unlinkSync(STATE_FILE_PATH)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }
}
