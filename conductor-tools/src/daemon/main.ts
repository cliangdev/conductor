import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
import { readConfig, Config } from '../lib/config.js'
import { CLI_VERSION } from '../lib/version.js'
import { writeDaemonState, deleteDaemonState } from './state.js'
import { startPoller } from './poller.js'
import { RunQueue } from './run-queue.js'
import type { WorkflowTriggerEvent } from './runner.js'
import type { WorkflowJobEvent } from './job-runner.js'
import { runQueueUpgrade } from '../lib/upgrade-documents.js'
import {
  replayQueueEntries,
  ReplayHttpError,
  isFileSyncEntry,
  buildReplayUrl,
  readQueueFileStrict,
  writeQueueFile,
  SHARED_REPLAY_POLICY,
} from '../lib/queue-replay.js'

/**
 * The daemon: the workflow poller and job runner, plus the replay of MCP calls queued while the backend was
 * unreachable. It watches no files and uploads no documents; documents travel only through MCP.
 */

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
export const SYNC_QUEUE_PATH = path.join(CONDUCTOR_DIR, 'sync-queue.json')
const LOG_FILE = path.join(CONDUCTOR_DIR, 'daemon.log')
const LOG_FILE_ROTATED = path.join(CONDUCTOR_DIR, 'daemon.log.1')
const LOG_ROTATION_BYTES = 5 * 1024 * 1024
const REPLAY_INTERVAL_MS = 60_000
/** How long a SIGTERM waits for the send in flight and its queue write; `conductor start` waits 5 s for exit. */
export const SHUTDOWN_WAIT_MS = 3_000

export function rotateDaemonLogIfNeeded(): void {
  try {
    const stat = fs.statSync(LOG_FILE)
    if (stat.size >= LOG_ROTATION_BYTES) {
      fs.renameSync(LOG_FILE, LOG_FILE_ROTATED)
    }
  } catch {
    // Log file may not exist yet — nothing to rotate
  }
}

async function sendQueued(
  method: string,
  apiPath: string,
  body: unknown,
  getConfig: () => Config
): Promise<void> {
  const config = getConfig()
  const response = await fetch(buildReplayUrl(config.apiUrl, apiPath), {
    method,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => response.statusText)
    throw new ReplayHttpError(`${method} ${apiPath} failed with status ${response.status}: ${text}`, response.status)
  }
}

let replayInFlight = false
let stopping = false
const inFlight = new Set<Promise<unknown>>()

function track<T>(work: Promise<T>): Promise<T> {
  inFlight.add(work)
  const done = () => inFlight.delete(work)
  work.then(done, done)
  return work
}

/**
 * Drain the offline queue of MCP calls. Safe to call repeatedly (idle/active poll cadence): a re-entrancy
 * guard stops overlapping drains in this process, and the shared replay's lock file keeps this daemon and any
 * MCP server replaying the same queue from sending an entry twice. The replay is {@link replayQueueEntries}
 * with the same reader, writer and failure policy the MCP server uses; an unparsable queue file (a writer is
 * mid-write) skips this tick and is left byte for byte as it is.
 */
export async function replayQueue(getConfig: () => Config): Promise<void> {
  if (replayInFlight || stopping) return
  replayInFlight = true
  try {
    await track(replayQueueEntries({
      read: () => readQueueFileStrict(SYNC_QUEUE_PATH),
      write: (entries) => writeQueueFile(SYNC_QUEUE_PATH, entries),
      send: (entry) => sendQueued(entry.method, entry.path, entry.body, getConfig),
      // Document writes and task uploads are never sent by anyone now; the upgrade step moves them to unsent/.
      skip: isFileSyncEntry,
      ...SHARED_REPLAY_POLICY,
      stopMessage: 'Queued calls are waiting on a valid login: the server refused the API key. Run conductor login, then conductor stop && conductor start.',
      lockPath: `${SYNC_QUEUE_PATH}.lock`,
      shouldStop: () => stopping,
      info: (m) => console.log(m),
      error: (m) => console.error(m),
    }))
  } finally {
    replayInFlight = false
  }
}

/** The document upgrade step (every time: an old daemon may still be queueing), then the replay. */
export async function replayAfterUpgrade(getConfig: () => Config): Promise<void> {
  if (stopping) return
  await track(runQueueUpgrade(getConfig, (m) => console.log(m)))
  await replayQueue(getConfig)
}

/**
 * Orderly shutdown: no new replay starts, the replay in flight stops after the entry it is sending, that
 * entry's outcome is written to the queue and the replay lock is released. Waits at most `waitMs` for that;
 * a send that outlasts it is abandoned (it was not settled, so it is retried on the next start).
 */
export async function requestShutdown(waitMs = SHUTDOWN_WAIT_MS): Promise<void> {
  stopping = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs) })
  await Promise.race([Promise.allSettled([...inFlight]), deadline])
  clearTimeout(timer)
}

/** SIGTERM: finish what is in flight (bounded), remove the state file, exit. */
export function installSigtermHandler(exit: (code: number) => void = (code) => process.exit(code)): void {
  process.on('SIGTERM', () => {
    requestShutdown().finally(() => {
      deleteDaemonState()
      exit(0)
    })
  })
}

/** Daemon startup after config is validated: the queue replay and the workflow poller. */
export function startDaemonLoops(getConfig: () => Config): void {
  replayAfterUpgrade(getConfig).catch(console.error)

  // Drain the offline queue on a cadence, not just at startup. Without this a
  // transient failure keeps an item queued until the next daemon restart.
  setInterval(() => {
    replayAfterUpgrade(getConfig).catch(console.error)
  }, REPLAY_INTERVAL_MS)

  const runQueue = new RunQueue(getConfig().maxConcurrentRuns ?? 1)

  startPoller(getConfig, async (events) => {
    for (const event of events) {
      // The events API delivers {eventId, type, payload: {...}} — the runners consume a flat
      // shape, so spread the payload and let the envelope's eventId/type win.
      const flat = { ...event.payload, eventId: event.eventId, type: event.type }
      if (event.type === 'workflow.trigger') {
        runQueue.enqueue(flat as unknown as WorkflowTriggerEvent, getConfig)
      } else if (event.type === 'workflow.job') {
        runQueue.enqueueJob(flat as unknown as WorkflowJobEvent, getConfig)
      }
    }
  })
}

// Only run as daemon entrypoint when this file is executed directly
const __filename = fileURLToPath(import.meta.url)
if (process.argv[1] === __filename) {
  const getConfig = (): Config => {
    const cfg = readConfig()
    if (!cfg) {
      console.error('Not authenticated — run conductor login')
      process.exit(78)
    }
    return cfg
  }

  // Rotate log before writing new entries
  rotateDaemonLogIfNeeded()

  // Validate config is present at startup
  getConfig()

  writeDaemonState({
    pid: process.pid,
    version: CLI_VERSION,
    startedAt: new Date().toISOString(),
    pollMode: 'idle',
    lastPollAt: null,
    consecutiveErrors: 0,
    eventsThisSession: 0,
    activeRuns: [],
    syncQueueSize: 0,
  })

  installSigtermHandler()

  startDaemonLoops(getConfig)
}
