import * as fs from 'fs'

/** One call parked in `~/.conductor/sync-queue.json` while the backend was unreachable. */
export interface QueueEntry {
  method: string
  path: string
  body?: unknown
  timestamp: string
  /** Number of failed replay attempts. Entries are abandoned past MAX_REPLAY_ATTEMPTS. */
  attempts?: number
}

/**
 * After this many failed replays an entry is dropped from the queue. Without this cap, entries that can
 * never succeed (e.g. a call on a local-only issue that was never created server-side) would be retried
 * forever and the queue would never reach zero.
 */
export const MAX_REPLAY_ATTEMPTS = 5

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
  /** Drop a 4xx-rejected entry at once instead of counting attempts (the server will never accept it). */
  dropOnClientError?: boolean
  /**
   * Lock file excluding other replayers (the daemon, other MCP servers). Held for the whole replay and
   * refreshed after every entry; when someone else holds it, this replay does nothing.
   */
  lockPath?: string
  info: (message: string) => void
  error: (message: string) => void
}

function entryKey(e: QueueEntry): string {
  return `${e.method} ${e.path} ${e.timestamp}`
}

function acquireLock(lockPath: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.closeSync(fs.openSync(lockPath, 'wx'))
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return false
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs < LOCK_STALE_MS) return false
        fs.unlinkSync(lockPath)
      } catch {
        return false
      }
    }
  }
  return false
}

function touchLock(lockPath: string): void {
  try {
    const now = new Date()
    fs.utimesSync(lockPath, now, now)
  } catch {
    // A refresh that fails only makes the lock look stale sooner.
  }
}

function releaseLock(lockPath: string): void {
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
 * The final write merges the decisions against a FRESH read so entries appended while the replay ran are
 * preserved, and entries this replayer skipped are never rewritten.
 */
export async function replayQueueEntries(opts: ReplayOptions): Promise<void> {
  let entries: QueueEntry[]
  try {
    entries = opts.read()
  } catch (err) {
    opts.error(`Sync queue unreadable, left as it is: ${(err as Error).message}`)
    return
  }
  const skip = opts.skip ?? (() => false)
  if (!entries.some((e) => !skip(e))) return

  if (opts.lockPath && !acquireLock(opts.lockPath)) return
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
    const decisions = new Map<string, QueueEntry | 'drop'>()

    for (const entry of todo) {
      try {
        await opts.send(entry)
        decisions.set(entryKey(entry), 'drop')
        opts.info(`Replayed: ${entry.method} ${entry.path}`)
      } catch (err) {
        const rejected =
          err instanceof ReplayHttpError && err.status >= 400 && err.status < 500
        const attempts = (entry.attempts ?? 0) + 1
        if (opts.dropOnClientError && rejected) {
          decisions.set(entryKey(entry), 'drop')
          opts.error(`Dropping ${entry.method} ${entry.path}, rejected by the server: ${(err as Error).message}`)
        } else if (attempts >= MAX_REPLAY_ATTEMPTS) {
          decisions.set(entryKey(entry), 'drop')
          opts.error(
            `Abandoning ${entry.method} ${entry.path} after ${attempts} failed attempts: ${(err as Error).message}`
          )
        } else {
          decisions.set(entryKey(entry), { ...entry, attempts })
          opts.error(
            `Replay failed for ${entry.method} ${entry.path} (attempt ${attempts}/${MAX_REPLAY_ATTEMPTS}): ${(err as Error).message}`
          )
        }
      }
      if (opts.lockPath) touchLock(opts.lockPath)
    }

    let current: QueueEntry[]
    try {
      current = opts.read()
    } catch (err) {
      opts.error(`Sync queue unreadable after replay, left as it is: ${(err as Error).message}`)
      return
    }
    const merged: QueueEntry[] = []
    for (const e of current) {
      const decision = decisions.get(entryKey(e))
      if (decision === 'drop') continue
      merged.push(decision ?? e)
    }
    opts.write(merged)

    if (merged.length === 0) opts.info('All queued items replayed successfully.')
    else opts.info(`${merged.length} item(s) still pending.`)
  } finally {
    if (opts.lockPath) releaseLock(opts.lockPath)
  }
}
