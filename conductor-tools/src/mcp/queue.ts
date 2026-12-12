import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { randomUUID } from 'crypto'
import type { Config } from './config.js'
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '../lib/version.js'
import {
  replayQueueEntries, ReplayHttpError, QueueFormatError, isFileSyncEntry, readQueueFileStrict, writeQueueFile, writeFileAtomically,
  SHARED_REPLAY_POLICY, buildReplayUrl, isSafeApiPath, PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, restrictMode, type QueueEntry,
} from '../lib/queue-replay.js'

export interface QueuedChange {
  id?: string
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

/** `sync-queue.json.unreadable-20261210T101500Z`, with `-1`, `-2`... when that name is taken. Never overwrites. */
function unreadableAsidePath(file: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const base = `${file}.unreadable-${stamp}`
  let candidate = base
  for (let n = 1; fs.existsSync(candidate); n++) candidate = `${base}-${n}`
  return candidate
}

/**
 * Appends one change to the offline queue. The queue is read strictly. A file that is not a JSON array (damage,
 * or an old CLI's half-written save; cooperating writers use temp file + rename and never leave one) is moved
 * aside, never deleted or overwritten, to `sync-queue.json.unreadable-<UTC timestamp>` in the same folder; the
 * change then goes into a fresh queue, and `notes` gets a sentence saying where the old file went so the tool's
 * warning can tell the agent. Only this append path moves a file; the replayers leave an unparsable queue alone
 * because another writer may be mid-write. Any other read failure (permissions, a directory in the way) throws
 * and the change is not queued.
 */
export function queueChange(change: QueuedChange, notes?: string[]): number {
  // Only a path under /api/vN/ is ever queued; the replayers refuse anything else, so refuse it at the source too.
  if (!isSafeApiPath(change.path)) throw new Error('The change was NOT queued: its path is not an /api/vN/ path.')
  const file = queuePath()
  let queue: QueuedChange[]
  try {
    queue = readQueueFileStrict(file) as QueuedChange[]
  } catch (err) {
    if (!(err instanceof QueueFormatError)) {
      const code = (err as NodeJS.ErrnoException).code ?? 'read error'
      throw new Error(
        `The offline queue (${file}) could not be read (${code}), so this change was NOT queued and the file was left as it is. ` +
          'Retry once the backend is reachable; if the error persists, check that file.'
      )
    }
    const aside = unreadableAsidePath(file)
    try {
      fs.renameSync(file, aside)
    } catch {
      throw new Error(
        `The offline queue (${file}) is ${err.message} and could not be moved aside, so this change was NOT queued and the file was left as it is.`
      )
    }
    try {
      fs.chmodSync(aside, PRIVATE_FILE_MODE) // it holds queued request bodies; an older CLI may have made it world-readable
    } catch {
      // The file was moved; a mode that cannot be tightened is not worth failing the queued change.
    }
    notes?.push(
      `The offline queue file was ${err.message}, so it was moved to ${aside} (kept, nothing deleted); this change was queued in a fresh queue. Calls queued before are in that file.`
    )
    queue = []
  }

  queue.push({ ...change, id: randomUUID(), source: 'mcp' })

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  restrictMode(path.dirname(file), PRIVATE_DIR_MODE)
  writeFileAtomically(file, JSON.stringify(queue, null, 2))

  return queue.length
}

const readQueueStrict = (): QueueEntry[] => readQueueFileStrict(queuePath())
const writeQueue = (entries: QueueEntry[]): void => writeQueueFile(queuePath(), entries)

export { isFileSyncEntry }

const REPLAY_TIMEOUT_MS = 30_000

async function sendEntry(entry: QueueEntry, config: Config): Promise<void> {
  const response = await fetch(buildReplayUrl(config.apiUrl, entry.path), {
    method: entry.method,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE,
    },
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
