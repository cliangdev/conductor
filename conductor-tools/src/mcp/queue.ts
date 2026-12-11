import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import type { Config } from './config.js'
import {
  replayQueueEntries, ReplayHttpError, isFileSyncEntry, readQueueFileStrict, writeQueueFile, writeFileAtomically,
  SHARED_REPLAY_POLICY, type QueueEntry,
} from '../lib/queue-replay.js'

export interface QueuedChange {
  method: string
  path: string
  body?: unknown
  timestamp: string
  /** Written by queueChange; tells the offline queue's MCP calls from the old file watcher's pushes. */
  source?: 'mcp'
}

/** Resolved on each call (not at import) so the queue follows the current HOME. */
function queuePath(): string {
  return path.join(os.homedir(), '.conductor', 'sync-queue.json')
}

/**
 * Appends one change to the offline queue. The queue is read strictly: a file that does not parse (damage, or
 * an old daemon's half-written save; cooperating processes write by temp file and rename, so they never leave
 * one) is NOT overwritten, because that would drop every change already queued. The call throws instead, and
 * the MCP tool answers with an error saying the change was not queued and the file was left as it is.
 */
export function queueChange(change: QueuedChange): number {
  let queue: QueuedChange[]
  try {
    queue = readQueueFileStrict(queuePath()) as QueuedChange[]
  } catch (err) {
    throw new Error(
      `The offline queue (${queuePath()}) could not be read (${(err as Error).message}), so this change was NOT queued and the file was left as it is. ` +
        'Retry once the backend is reachable; if the error persists, move that file aside after checking what is in it.'
    )
  }

  queue.push({ ...change, source: 'mcp' })

  fs.mkdirSync(path.dirname(queuePath()), { recursive: true })
  writeFileAtomically(queuePath(), JSON.stringify(queue, null, 2))

  return queue.length
}

const readQueueStrict = (): QueueEntry[] => readQueueFileStrict(queuePath())
const writeQueue = (entries: QueueEntry[]): void => writeQueueFile(queuePath(), entries)

export { isFileSyncEntry }

const REPLAY_TIMEOUT_MS = 30_000

async function sendEntry(entry: QueueEntry, config: Config): Promise<void> {
  const response = await fetch(`${config.apiUrl}${entry.path}`, {
    method: entry.method,
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: entry.body !== undefined ? JSON.stringify(entry.body) : undefined,
    signal: AbortSignal.timeout(REPLAY_TIMEOUT_MS),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => response.statusText)
    throw new ReplayHttpError(`${response.status} ${text}`.trim(), response.status)
  }
}

/**
 * Replay, once, the MCP calls queued while the backend was unreachable. Runs at MCP server start with no
 * daemon needed. Never throws and never writes to stdout (the MCP protocol stream): its only output is
 * stderr lines. Queued document writes are not touched (see {@link isFileSyncEntry}).
 */
export async function replayQueuedMcpCalls(getConfig: () => Config): Promise<void> {
  try {
    const file = queuePath()
    if (!fs.existsSync(file)) return
    const config = getConfig()
    const log = (m: string) => process.stderr.write(`[conductor] ${m}\n`)
    await replayQueueEntries({
      read: readQueueStrict,
      write: writeQueue,
      send: (entry) => sendEntry(entry, config),
      skip: isFileSyncEntry,
      ...SHARED_REPLAY_POLICY,
      stopMessage: 'Queued calls are waiting on a valid login: the server refused the API key. Run conductor login, then restart the MCP server.',
      lockPath: `${file}.lock`,
      info: log,
      error: log,
    })
  } catch (err) {
    process.stderr.write(`[conductor] Offline queue replay skipped: ${(err as Error).message}\n`)
  }
}
