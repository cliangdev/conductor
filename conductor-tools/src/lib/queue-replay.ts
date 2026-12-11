import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'

/** One call parked in `~/.conductor/sync-queue.json` while the backend was unreachable. */
export interface QueueEntry {
  /** Unique per queued call (queueChange sets it). Entries queued by an older CLI have none. */
  id?: string
  method: string
  path: string
  body?: unknown
  timestamp: string
  /** Number of failed replay attempts. Entries are abandoned past MAX_REPLAY_ATTEMPTS. */
  attempts?: number
  /** `'mcp'` on entries the MCP server queued. The old file watcher wrote none, which is how its pushes are told apart. */
  source?: string
}

/**
 * After this many failed replays an entry is dropped from the queue. Without this cap, entries that can
 * never succeed (e.g. a call on a local-only issue that was never created server-side) would be retried
 * forever and the queue would never reach zero.
 */
export const MAX_REPLAY_ATTEMPTS = 5

/**
 * How every replayer treats a failed call, the daemon and the MCP server alike: a 4xx rejection drops the
 * entry at once (the server will never accept it) except 401/403/408/429, which say "not now" and count an
 * attempt like a 5xx or a network failure; 401/403 also stop the replay, since every later entry would fail
 * the same way. Past {@link MAX_REPLAY_ATTEMPTS} an entry is abandoned. Each replayer adds its own
 * `stopMessage`.
 */
export const SHARED_REPLAY_POLICY = {
  dropOnClientError: true,
  keepClientStatuses: [401, 403, 408, 429],
  stopOnStatuses: [401, 403],
} as const

/** The queue file is there but is not a JSON array (damage, or a half-written save by an old writer). */
export class QueueFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QueueFormatError'
  }
}

/**
 * The queue file as entries. Missing or empty file: no entries. Anything that is not a JSON array (a file a
 * writer has half-written, for one) throws, so the caller leaves the file exactly as it is instead of
 * treating it as empty and writing `[]` back over queued changes.
 */
export function readQueueFileStrict(file: string): QueueEntry[] {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  if (raw.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // The parser's own message can quote a fragment of the file (queued request bodies); say only what is wrong.
    throw new QueueFormatError('not valid JSON')
  }
  if (!Array.isArray(parsed)) throw new QueueFormatError('not a JSON array')
  return parsed as QueueEntry[]
}

/** Owner-only modes for everything Conductor keeps under `~/.conductor` that can hold queued bodies or ids. */
export const PRIVATE_FILE_MODE = 0o600
export const PRIVATE_DIR_MODE = 0o700

/**
 * Tightens a file or folder that may already exist (made by an older CLI at 0644/0755): the `mode` option of
 * writeFileSync/mkdirSync only applies at creation. Best effort and a no-op on Windows, where modes do not apply.
 */
export function restrictMode(target: string, mode: number): void {
  if (process.platform === 'win32') return
  try {
    fs.chmodSync(target, mode)
  } catch {
    // Not ours to change, or gone: the write it follows has already succeeded.
  }
}

/**
 * Temp file + rename, so a replayer reading the queue never sees it half-written. The temp file is created
 * 0600 and `rename` keeps its mode, so a queue rewritten here becomes owner-only even if it was 0644 before.
 */
export function writeFileAtomically(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  fs.rmSync(tmp, { force: true }) // a leftover temp keeps the mode it was made with
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
  fs.renameSync(tmp, file)
}

/** An empty queue removes the file; otherwise it is replaced atomically. */
export function writeQueueFile(file: string, entries: QueueEntry[]): void {
  if (entries.length === 0) {
    fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  restrictMode(path.dirname(file), PRIVATE_DIR_MODE)
  writeFileAtomically(file, JSON.stringify(entries, null, 2))
}

/** A lock older than this is a replayer that died (or hung) — the next replayer takes it over. */
export const LOCK_STALE_MS = 2 * 60_000

/** An HTTP failure while replaying; the status tells a rejection (4xx) from an outage (5xx). */
export class ReplayHttpError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message)
    this.name = 'ReplayHttpError'
  }
}

export interface ReplayOptions {
  /** Reads the queue. May throw for a corrupt file: the replay then leaves the file alone. */
  read: () => QueueEntry[]
  write: (entries: QueueEntry[]) => void
  /** Sends one entry; throws on any failure (a {@link ReplayHttpError} when the server answered). */
  send: (entry: QueueEntry) => Promise<void>
  /** Entries this replayer must not touch; they stay in the queue exactly as they are. Default: replay all. */
  skip?: (entry: QueueEntry) => boolean
  /**
   * Drop a 4xx-rejected entry at once instead of counting attempts (the server will never accept it).
   * Statuses in `keepClientStatuses` are the exception: they say "not now" (expired login, throttling), so
   * the entry is kept and counted like a 5xx.
   */
  dropOnClientError?: boolean
  keepClientStatuses?: readonly number[]
  /**
   * A status that will fail every remaining entry the same way (an expired login): the replay counts the
   * attempt on this entry, stops, and calls `error(stopMessage)` once. Later entries are left untouched.
   */
  stopOnStatuses?: readonly number[]
  stopMessage?: string
  /**
   * Lock file excluding other replayers (the daemon, other MCP servers). Held for the whole replay and
   * refreshed after every entry; when someone else holds it, this replay does nothing.
   */
  lockPath?: string
  /** Checked before each send: when true the replay stops there, between entries (an orderly shutdown). */
  shouldStop?: () => boolean
  info: (message: string) => void
  error: (message: string) => void
}

/** Entries with an id are told apart by it; one queued by an older CLI has none and falls back to method + path + timestamp. */
function sameEntry(a: QueueEntry, b: QueueEntry): boolean {
  if (typeof a.id === 'string' || typeof b.id === 'string') return a.id === b.id
  return a.method === b.method && a.path === b.path && a.timestamp === b.timestamp
}

/**
 * Takes the lock by exclusively creating the file with a unique token inside. A stale lock is first renamed
 * to a name unique to this replayer, so two replayers taking over the same stale lock cannot both succeed
 * (the second rename finds nothing). One slip remains: a replayer that already judged the lock stale may
 * rename a FRESH lock another replayer has just created. That owner then fails {@link holdsLock} before its
 * next send and before its final write, and stops, so only the new holder carries on.
 */
export function acquireLock(lockPath: string): string | null {
  const token = randomUUID()
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lockPath, token, { flag: 'wx', mode: PRIVATE_FILE_MODE })
      return token
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return null
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs < LOCK_STALE_MS) return null
        const aside = `${lockPath}.stale.${token}`
        fs.renameSync(lockPath, aside)
        fs.rmSync(aside, { force: true })
      } catch {
        return null
      }
    }
  }
  return null
}

export function holdsLock(lockPath: string, token: string): boolean {
  try {
    return fs.readFileSync(lockPath, 'utf8') === token
  } catch {
    return false
  }
}

export function touchLock(lockPath: string): void {
  try {
    const now = new Date()
    fs.utimesSync(lockPath, now, now)
  } catch {
    // A refresh that fails only makes the lock look stale sooner.
  }
}

/** Removes the lock only while it is still ours. */
export function releaseLock(lockPath: string, token: string): void {
  if (!holdsLock(lockPath, token)) return
  try {
    fs.unlinkSync(lockPath)
  } catch {
    // Already gone.
  }
}

/**
 * Drain the offline sync queue, in queue order, once.
 *
 * 2xx removes the entry. A 4xx removes it too when `dropOnClientError` is set (logged); otherwise, and for
 * network failures and 5xx, the attempt counter is bumped and the entry kept until MAX_REPLAY_ATTEMPTS.
 * Each entry's outcome is written as soon as it is settled, merged into a FRESH strict read so entries
 * appended while the replay ran are preserved and entries this replayer skipped are never rewritten. A
 * replay that is killed or loses its lock after an entry therefore never sends that entry again.
 */
export async function replayQueueEntries(opts: ReplayOptions): Promise<void> {
  let entries: QueueEntry[]
  try {
    entries = opts.read()
  } catch (err) {
    opts.error(`Sync queue unreadable, left as it is: ${(err as Error).message}`)
    return
  }
  const userSkip = opts.skip ?? (() => false)
  // A malformed entry (no string method/path) is never sent and never rewritten. Neither is one whose path
  // could leave the API: it stays put, unsent, until the upgrade step files it under unsent/.
  const skip = (e: QueueEntry) => !isWellFormedEntry(e) || isUnsafePathEntry(e) || userSkip(e)
  if (!entries.some((e) => !skip(e))) return

  let token: string | null = null
  if (opts.lockPath) {
    token = acquireLock(opts.lockPath)
    if (token === null) return
  }
  const owned = () => !opts.lockPath || holdsLock(opts.lockPath, token as string)
  const lostLock = () => opts.error('Queue lock was taken over by another replayer; stopping without writing.')
  try {
    // Re-read under the lock: another replayer may have drained the queue while we waited on the lock check.
    try {
      entries = opts.read()
    } catch (err) {
      opts.error(`Sync queue unreadable, left as it is: ${(err as Error).message}`)
      return
    }
    const todo = entries.filter((e) => !skip(e))
    if (todo.length === 0) return

    opts.info(`Replaying ${todo.length} queued item(s)...`)
    let remaining = entries.length

    /**
     * Saves one entry's outcome at once: a fresh strict read, this entry dropped or replaced by its
     * attempt-counted copy, everything else (entries appended meanwhile, entries this replayer skips) as it
     * is, then the write. A replay that dies after this entry therefore never sends it again. Returns false
     * when the replay must stop: the lock was taken over, or the file no longer parses (left as it is).
     */
    const settle = (entry: QueueEntry, decision: QueueEntry | 'drop'): boolean => {
      if (!owned()) {
        lostLock()
        return false
      }
      let current: QueueEntry[]
      try {
        current = opts.read()
      } catch (err) {
        opts.error(`Sync queue unreadable after a send, left as it is: ${(err as Error).message}`)
        return false
      }
      const next: QueueEntry[] = []
      for (const e of current) {
        if (!isWellFormedEntry(e) || !sameEntry(e, entry)) next.push(e)
        else if (decision !== 'drop') next.push(decision)
      }
      opts.write(next)
      remaining = next.length
      return true
    }

    for (const entry of todo) {
      if (opts.shouldStop?.()) break
      if (!owned()) return lostLock()
      let stop = false
      let decision: QueueEntry | 'drop'
      try {
        await opts.send(entry)
        decision = 'drop'
        opts.info(`Replayed: ${entry.method} ${entry.path}`)
      } catch (err) {
        const status = err instanceof ReplayHttpError ? err.status : undefined
        const rejected = status !== undefined && status >= 400 && status < 500
        const attempts = (entry.attempts ?? 0) + 1
        if (opts.dropOnClientError && rejected && !opts.keepClientStatuses?.includes(status)) {
          decision = 'drop'
          opts.error(`Dropping ${entry.method} ${entry.path}, rejected by the server: ${(err as Error).message}`)
        } else if (attempts >= MAX_REPLAY_ATTEMPTS) {
          decision = 'drop'
          opts.error(
            `Abandoning ${entry.method} ${entry.path} after ${attempts} failed attempts: ${(err as Error).message}`
          )
        } else {
          decision = { ...entry, attempts }
          opts.error(
            `Replay failed for ${entry.method} ${entry.path} (attempt ${attempts}/${MAX_REPLAY_ATTEMPTS}): ${(err as Error).message}`
          )
        }
        if (status !== undefined && opts.stopOnStatuses?.includes(status)) {
          stop = true
          if (opts.stopMessage) opts.error(opts.stopMessage)
        }
      }
      if (!settle(entry, decision)) return
      if (opts.lockPath) touchLock(opts.lockPath)
      if (stop) break
    }

    if (remaining === 0) opts.info('All queued items replayed successfully.')
    else opts.info(`${remaining} item(s) still pending.`)
  } finally {
    if (opts.lockPath && token !== null) releaseLock(opts.lockPath, token)
  }
}

const API_PATH = /^\/api\/v\d+\//

/**
 * A stored call may only name a path under `/api/vN/`. A path that does not start with a slash (`@evil.com/x`
 * turns `https://api.host` + path into host evil.com), has `//` (a scheme or protocol-relative host), an `@`, a
 * backslash or a control character or space is never built into a URL, so the API key never goes with it.
 */
export function isSafeApiPath(p: string): boolean {
  // eslint-disable-next-line no-control-regex
  return API_PATH.test(p) && !p.includes('//') && !p.includes('@') && !/[\\\u0000-\u0020\u007f]/.test(p)
}

/** A well-formed entry whose path fails {@link isSafeApiPath}: never sent, filed under unsent/ by the upgrade step. */
export function isUnsafePathEntry(entry: unknown): boolean {
  return isWellFormedEntry(entry) && !isSafeApiPath(entry.path)
}

/**
 * The URL a stored call is sent to: the configured API URL plus its path, and only when that URL's origin is
 * the API's own origin. Throws otherwise; the replayers build every URL through this, right before `fetch`.
 */
export function buildReplayUrl(apiUrl: string, p: string): string {
  if (!isSafeApiPath(p)) throw new Error(`unsafe path: ${p.slice(0, 80)}`)
  const url = `${apiUrl}${p}`
  if (new URL(url).origin !== new URL(apiUrl).origin) throw new Error('unsafe path: the call would leave the configured API origin')
  return url
}

const ITEM_PATH = /^\/api\/v\d+\/projects\/[^/]+\/(?:work-items|issues)\/[^/]+$/
const OLD_ISSUE_PUSH_KEYS = new Set(['title', 'description'])

/** Has the string `method` and `path` every replayer needs; anything else is left in the queue, unsent. */
export function isWellFormedEntry(entry: unknown): entry is QueueEntry {
  const e = entry as Partial<QueueEntry> | null
  return typeof e === 'object' && e !== null && typeof e.method === 'string' && typeof e.path === 'string'
}

/**
 * A title/description PATCH of a Work Item that the old file watcher queued from an `issue.md` edit. The
 * watcher's `queueChange` always writes `attempts: 0`, never a `source`, and only ever carries `title` and/or
 * `description` (status is stripped before queuing). The MCP server marks every call it queues with
 * `source: 'mcp'`, so a marked entry is never one of these. Residual ambiguity: an UNMARKED update queued by
 * an MCP server from before the marker existed, which had already failed one replay (it then carries
 * `attempts`), looks the same and is treated as the watcher's, the safe side (a listed update can be
 * re-applied; an overwrite of newer text cannot be undone).
 */
export function isOldIssueMdPush(entry: QueueEntry): boolean {
  if (!isWellFormedEntry(entry) || entry.method !== 'PATCH' || entry.source === 'mcp') return false
  if (!ITEM_PATH.test(entry.path.split('?')[0]) || typeof entry.attempts !== 'number') return false
  const body = entry.body
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false
  const keys = Object.keys(body)
  return keys.length > 0 && keys.every((k) => OLD_ISSUE_PUSH_KEYS.has(k))
}

/**
 * An entry the old file sync parked: a document write or delete (`…/documents/{filename}`), its task-list
 * upload (`PUT …/tasks`), or an `issue.md` title/description push ({@link isOldIssueMdPush}). No replayer
 * sends these any more; the document upgrade (upgrade-documents.ts) moves them to `.conductor/unsent/`.
 */
export function isFileSyncEntry(entry: QueueEntry): boolean {
  if (!isWellFormedEntry(entry)) return false
  const p = entry.path.split('?')[0]
  return /\/documents(\/|$)/.test(p) || (entry.method === 'PUT' && /\/tasks$/.test(p)) || isOldIssueMdPush(entry)
}
