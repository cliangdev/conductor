import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import type { Config } from './config.js'
import { replayQueueEntries, ReplayHttpError, isFileSyncEntry, type QueueEntry } from '../lib/queue-replay.js'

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

export function queueChange(change: QueuedChange): number {
  let queue: QueuedChange[] = []

  try {
    const raw = fs.readFileSync(queuePath(), 'utf8')
    queue = JSON.parse(raw) as QueuedChange[]
  } catch {
    queue = []
  }

  queue.push({ ...change, source: 'mcp' })

  fs.mkdirSync(path.dirname(queuePath()), { recursive: true })
  writeAtomically(queuePath(), JSON.stringify(queue, null, 2))

  return queue.length
}

/** Temp file + rename, so a replayer reading the queue never sees it half-written. */
function writeAtomically(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, file)
}

/** Missing or empty file: no entries. Anything that is not a JSON array throws, so the file is left alone. */
function readQueueStrict(): QueueEntry[] {
  let raw: string
  try {
    raw = fs.readFileSync(queuePath(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  if (raw.trim() === '') return []
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('not a JSON array')
  return parsed as QueueEntry[]
}

function writeQueue(entries: QueueEntry[]): void {
  if (entries.length === 0) {
    fs.rmSync(queuePath(), { force: true })
    return
  }
  writeAtomically(queuePath(), JSON.stringify(entries, null, 2))
}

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
      dropOnClientError: true,
      keepClientStatuses: [401, 403, 408, 429],
      stopOnStatuses: [401, 403],
      stopMessage: 'Queued calls are waiting on a valid login: the server refused the API key. Run conductor login, then restart the MCP server.',
      lockPath: `${file}.lock`,
      info: log,
      error: log,
    })
  } catch (err) {
    process.stderr.write(`[conductor] Offline queue replay skipped: ${(err as Error).message}\n`)
  }
}
