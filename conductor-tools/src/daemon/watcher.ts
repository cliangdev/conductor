import chokidar from 'chokidar'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
import { readConfig, Config, CONFIG_PATH } from '../lib/config.js'
import { contentTypeFor } from '../lib/content-type.js'
import { writeDaemonState, deleteDaemonState } from './state.js'
import { writeWatchRegistry, deleteWatchRegistry, diffWatchPaths } from './watch-registry.js'
import { startPoller } from './poller.js'
import { RunQueue } from './run-queue.js'
import type { WorkflowTriggerEvent } from './runner.js'
import type { WorkflowJobEvent } from './job-runner.js'

const CONDUCTOR_DIR = path.join(os.homedir(), '.conductor')
export const SYNC_QUEUE_PATH = path.join(CONDUCTOR_DIR, 'sync-queue.json')
const LOG_FILE = path.join(CONDUCTOR_DIR, 'daemon.log')
const LOG_FILE_ROTATED = path.join(CONDUCTOR_DIR, 'daemon.log.1')
const LOG_ROTATION_BYTES = 5 * 1024 * 1024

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

export interface QueueEntry {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: Record<string, unknown>
  timestamp: string
  /** Number of failed replay attempts. Entries are abandoned past MAX_REPLAY_ATTEMPTS. */
  attempts?: number
}

/**
 * After this many failed replays an entry is dropped from the queue. Without
 * this cap, entries targeting resources that can never succeed (e.g. documents
 * under a local-only issue that was never created server-side) would be
 * retried forever and the queue would never reach zero.
 */
export const MAX_REPLAY_ATTEMPTS = 5

export const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function debounce(key: string, fn: () => void, ms = 500): void {
  const existing = debounceTimers.get(key)
  if (existing) clearTimeout(existing)
  debounceTimers.set(key, setTimeout(() => {
    debounceTimers.delete(key)
    fn()
  }, ms))
}

export function parseFilePath(
  filePath: string
): { issueId: string; filename: string } | null {
  // Expected: {localPath}/.conductor/issues/{issueId}/{filename}
  const normalized = filePath.replace(/\\/g, '/')
  const match = normalized.match(/\.conductor\/issues\/([^/]+)\/([^/]+)$/)
  if (!match) return null
  return { issueId: match[1], filename: match[2] }
}

export function readQueue(): QueueEntry[] {
  try {
    const raw = fs.readFileSync(SYNC_QUEUE_PATH, 'utf8')
    return JSON.parse(raw) as QueueEntry[]
  } catch {
    return []
  }
}

export function writeQueue(entries: QueueEntry[]): void {
  if (entries.length === 0) {
    try {
      fs.unlinkSync(SYNC_QUEUE_PATH)
    } catch {
      // File may already not exist
    }
    return
  }
  fs.mkdirSync(path.dirname(SYNC_QUEUE_PATH), { recursive: true })
  fs.writeFileSync(SYNC_QUEUE_PATH, JSON.stringify(entries, null, 2), 'utf8')
}

export function queueChange(entry: Omit<QueueEntry, 'timestamp' | 'attempts'>): void {
  const entries = readQueue()
  // Collapse to one entry per path: a newer failure supersedes any earlier
  // queued snapshot for the same resource. Without this the queue grows
  // unbounded (one entry per failed save) and old snapshots can clobber newer
  // content on replay.
  const deduped = entries.filter((e) => e.path !== entry.path)
  deduped.push({ ...entry, timestamp: new Date().toISOString(), attempts: 0 })
  writeQueue(deduped)
}

/**
 * Drop any pending queue entries for a path once it has synced successfully via
 * the live watcher. This is what keeps already-synced files from lingering in
 * the queue: a save that failed (queued) and then succeeded on a later edit
 * must not leave its stale snapshot behind to be replayed.
 */
export function dequeueChange(apiPath: string): void {
  const entries = readQueue()
  const remaining = entries.filter((e) => e.path !== apiPath)
  if (remaining.length !== entries.length) {
    writeQueue(remaining)
  }
}

export function getAllWatchPaths(config: Config): string[] {
  const paths = new Set<string>()
  if (config.projects) {
    for (const proj of Object.values(config.projects)) {
      paths.add(path.join(proj.localPath, '.conductor', 'issues'))
    }
  }
  if (config.localPath) {
    paths.add(path.join(config.localPath, '.conductor', 'issues'))
  }
  return Array.from(paths)
}

/**
 * Resolve which project a watched file belongs to from its path. Returns null
 * when the file is under no known project root — callers must skip rather than
 * fall back to the active projectId, which would mis-stamp the write to the
 * wrong project (e.g. queuing a Rexcipe file under Conductor's id).
 */
export function resolveProjectIdForFile(filePath: string, config: Config): string | null {
  const normalized = filePath.replace(/\\/g, '/')
  if (config.projects) {
    for (const [projectId, proj] of Object.entries(config.projects)) {
      const prefix = proj.localPath.replace(/\\/g, '/') + '/.conductor/issues/'
      if (normalized.startsWith(prefix)) return projectId
    }
  }
  // Legacy single-project layout: only attribute to the active project when the
  // file actually lives under its local path.
  if (config.localPath) {
    const prefix = config.localPath.replace(/\\/g, '/') + '/.conductor/issues/'
    if (normalized.startsWith(prefix)) return config.projectId
  }
  return null
}

/** A non-2xx reply, with the status kept so a caller can tell a rejection (4xx) from an outage. */
export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message)
    this.name = 'ApiError'
  }
}

/** Rejected by the server: replaying the same request later cannot succeed, so it must not be queued. */
function isRejection(err: unknown): boolean {
  return err instanceof ApiError && err.status >= 400 && err.status < 500
}

/**
 * The status each issue.md carried when the daemon last looked at it. Status leaves this machine only when
 * the file's status CHANGES between two looks: a freshly written file (the MCP server and the CLI write one
 * for every Work Item they create) already has its status on the server, and the file lags the server the
 * moment anything else moves the item. Sending its status regardless is how a Post that had just been
 * scheduled got a "DRAFT" patch and was unscheduled. Seeded from disk at start-up so an edit to a file that
 * existed before the daemon started still counts as a change.
 */
const knownStatus = new Map<string, string>()

export function seedKnownStatuses(watchPaths: string[]): void {
  for (const watchPath of watchPaths) {
    let entries: string[]
    try {
      entries = fs.readdirSync(watchPath)
    } catch {
      continue
    }
    for (const entry of entries) {
      const issueMd = path.join(watchPath, entry, 'issue.md')
      try {
        const { status } = parseFrontmatter(fs.readFileSync(issueMd, 'utf8'))
        if (status !== undefined) knownStatus.set(issueMd, status)
      } catch {
        // Not an issue directory, or no issue.md yet — nothing to remember.
      }
    }
  }
}

async function callApi(
  method: string,
  apiPath: string,
  body: Record<string, unknown> | undefined,
  getConfig: () => Config
): Promise<void> {
  const config = getConfig()
  const url = `${config.apiUrl}${apiPath}`
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const text = await response.text().catch(() => response.statusText)
    throw new ApiError(`${method} ${apiPath} failed with status ${response.status}: ${text}`, response.status)
  }
}

export async function syncFile(filePath: string, getConfig: () => Config): Promise<void> {
  const parsed = parseFilePath(filePath)
  if (!parsed) return

  // issue.md is handled by syncIssueMd
  if (parsed.filename === 'issue.md') return

  let content: string
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    console.error(`Failed to read file: ${filePath}`)
    return
  }

  const config = getConfig()
  const projectId = resolveProjectIdForFile(filePath, config)
  if (projectId === null) {
    console.warn(`Skipping ${filePath}: not under any known project — run conductor init here.`)
    return
  }
  const apiPath = `/api/v2/projects/${projectId}/work-items/${parsed.issueId}/documents/${encodeURIComponent(parsed.filename)}`
  const body = { content, contentType: contentTypeFor(parsed.filename) }

  try {
    await callApi('PUT', apiPath, body, getConfig)
    dequeueChange(apiPath)
    console.log(`Synced: ${filePath}`)
  } catch (err) {
    console.error(`Sync failed, queuing: ${filePath} — ${(err as Error).message}`)
    queueChange({ method: 'PUT', path: apiPath, body })
  }
}

export async function deleteFile(filePath: string, getConfig: () => Config): Promise<void> {
  const parsed = parseFilePath(filePath)
  if (!parsed) return

  if (parsed.filename === 'issue.md') return

  const config = getConfig()
  const projectId = resolveProjectIdForFile(filePath, config)
  if (projectId === null) {
    console.warn(`Skipping delete of ${filePath}: not under any known project.`)
    return
  }
  const apiPath = `/api/v2/projects/${projectId}/work-items/${parsed.issueId}/documents/${encodeURIComponent(parsed.filename)}`

  try {
    await callApi('DELETE', apiPath, undefined, getConfig)
    dequeueChange(apiPath)
    console.log(`Deleted: ${filePath}`)
  } catch (err) {
    console.error(`Delete failed, queuing: ${filePath} — ${(err as Error).message}`)
    queueChange({ method: 'DELETE', path: apiPath })
  }
}

function parseFrontmatter(content: string): { title?: string; status?: string; body?: string } {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) return {}
  const frontmatterStr = match[1]
  const body = match[2].trim()

  const title = frontmatterStr.match(/^title:\s*(.+)$/m)?.[1]?.trim()
  const status = frontmatterStr.match(/^status:\s*(.+)$/m)?.[1]?.trim()
  return { title, status, body }
}

export async function syncIssueMd(filePath: string, getConfig: () => Config): Promise<void> {
  const parsed = parseFilePath(filePath)
  if (!parsed) return

  let content: string
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    console.error(`Failed to read file: ${filePath}`)
    return
  }

  const { title, status, body } = parseFrontmatter(content)
  const patchBody: Record<string, string> = {}
  if (title !== undefined) patchBody['title'] = title
  if (body !== undefined) patchBody['description'] = body
  if (status !== undefined) {
    const previous = knownStatus.get(filePath)
    knownStatus.set(filePath, status)
    if (previous !== undefined && previous !== status) patchBody['status'] = status
  }

  if (Object.keys(patchBody).length === 0) return

  const config = getConfig()
  const projectId = resolveProjectIdForFile(filePath, config)
  if (projectId === null) {
    console.warn(`Skipping issue.md ${filePath}: not under any known project — run conductor init here.`)
    return
  }
  const apiPath = `/api/v2/projects/${projectId}/work-items/${parsed.issueId}`

  try {
    await callApi('PATCH', apiPath, patchBody, getConfig)
    dequeueChange(apiPath)
    console.log(`Synced issue.md: ${filePath}`)
  } catch (err) {
    if (isRejection(err)) {
      console.error(`Issue sync rejected, not queued: ${filePath} — ${(err as Error).message}`)
      return
    }
    // A queued status is stale by definition — by the time it replays, the item may well have moved on —
    // so only the content travels. Queue with the SAME verb the endpoint accepts (PATCH): the resource is
    // PATCH-only, so a queued PUT replays as a 500 and jams the queue on every retry.
    const { status: _stale, ...replayable } = patchBody
    if (Object.keys(replayable).length === 0) return
    console.error(`Issue sync failed, queuing: ${filePath} — ${(err as Error).message}`)
    queueChange({ method: 'PATCH', path: apiPath, body: replayable })
  }
}

export async function syncTasksJson(filePath: string, getConfig: () => Config): Promise<void> {
  const parsed = parseFilePath(filePath)
  if (!parsed) return

  let content: string
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    console.error(`Failed to read file: ${filePath}`)
    return
  }

  const tasks = JSON.parse(content)
  const config = getConfig()
  const projectId = resolveProjectIdForFile(filePath, config)
  if (projectId === null) {
    console.warn(`Skipping tasks.json ${filePath}: not under any known project — run conductor init here.`)
    return
  }
  const apiPath = `/api/v2/projects/${projectId}/work-items/${parsed.issueId}/tasks`

  try {
    await callApi('PUT', apiPath, tasks, getConfig)
    dequeueChange(apiPath)
    console.log(`Synced tasks.json: ${filePath}`)
  } catch (err) {
    console.error(`Tasks sync failed, queuing: ${filePath} — ${(err as Error).message}`)
    queueChange({ method: 'PUT', path: apiPath, body: tasks })
  }
}

export async function syncExistingTasksFiles(getConfig: () => Config): Promise<void> {
  const config = getConfig()
  const watchPaths = getAllWatchPaths(config)
  for (const issuesDir of watchPaths) {
    let issueDirs: string[]
    try {
      issueDirs = fs.readdirSync(issuesDir)
    } catch {
      continue
    }
    for (const issueId of issueDirs) {
      const tasksPath = path.join(issuesDir, issueId, 'tasks.json')
      if (fs.existsSync(tasksPath)) {
        await syncTasksJson(tasksPath, getConfig).catch((err) => {
          console.error(`Startup sync failed for ${tasksPath}: ${(err as Error).message}`)
        })
      }
    }
  }
}

let replayInFlight = false

function entryKey(e: QueueEntry): string {
  return `${e.method} ${e.path} ${e.timestamp}`
}

/**
 * Drain the offline sync queue. Safe to call repeatedly (idle/active poll
 * cadence) — a re-entrancy guard prevents overlapping drains.
 *
 * Each entry is attempted in turn. On permanent-looking failure the attempt
 * counter is bumped and the entry is abandoned once it exceeds
 * MAX_REPLAY_ATTEMPTS, so unsyncable entries can't pin the queue open forever.
 *
 * The final write merges decisions against a FRESH read of the queue rather
 * than overwriting with a stale snapshot, so entries the watcher appended while
 * a drain was in progress are preserved instead of clobbered.
 */
export async function replayQueue(getConfig: () => Config): Promise<void> {
  if (replayInFlight) return
  const entries = readQueue()
  if (entries.length === 0) return

  replayInFlight = true
  try {
    console.log(`Replaying ${entries.length} queued item(s)...`)
    // path -> updated entry to keep (with bumped attempts), or 'drop' to remove.
    const decisions = new Map<string, QueueEntry | 'drop'>()

    for (const entry of entries) {
      try {
        await callApi(entry.method, entry.path, entry.body, getConfig)
        decisions.set(entryKey(entry), 'drop')
        console.log(`Replayed: ${entry.method} ${entry.path}`)
      } catch (err) {
        const attempts = (entry.attempts ?? 0) + 1
        if (attempts >= MAX_REPLAY_ATTEMPTS) {
          decisions.set(entryKey(entry), 'drop')
          console.error(
            `Abandoning ${entry.method} ${entry.path} after ${attempts} failed attempts: ${(err as Error).message}`
          )
        } else {
          decisions.set(entryKey(entry), { ...entry, attempts })
          console.error(
            `Replay failed for ${entry.method} ${entry.path} (attempt ${attempts}/${MAX_REPLAY_ATTEMPTS}): ${(err as Error).message}`
          )
        }
      }
    }

    // Merge against the current queue so concurrent appends survive.
    const current = readQueue()
    const merged: QueueEntry[] = []
    for (const e of current) {
      const decision = decisions.get(entryKey(e))
      if (decision === 'drop') continue
      merged.push(decision ?? e) // decision carries bumped attempts; else untouched (newly appended)
    }
    writeQueue(merged)

    if (merged.length === 0) {
      console.log('All queued items replayed successfully.')
    } else {
      console.log(`${merged.length} item(s) still pending.`)
    }
  } finally {
    replayInFlight = false
  }
}

/** The two chokidar calls {@link reloadWatchPaths} needs — narrowed so tests can pass a fake. */
export interface WatchTarget {
  add(paths: string[]): unknown
  unwatch(paths: string[]): unknown
}

/**
 * Bring the watch set in line with the config on disk. `conductor init` in another repo adds that repo to
 * the config's `projects` map while this daemon is running; without this the daemon kept watching only the
 * folders it read at start-up, and files written in the new repo never synced until a restart. A config
 * that can't be read (mid-write, or logged out) changes nothing. Mutates `current`.
 */
export function reloadWatchPaths(
  watcher: WatchTarget,
  current: Set<string>,
  config: Config | null,
): { added: string[]; removed: string[] } {
  if (!config) return { added: [], removed: [] }
  const next = getAllWatchPaths(config)
  // An empty set means a half-written or reset config, not "stop syncing everything".
  if (next.length === 0) return { added: [], removed: [] }
  const { added, removed } = diffWatchPaths(current, next)
  if (added.length > 0) {
    seedKnownStatuses(added)
    watcher.add(added)
    for (const p of added) {
      current.add(p)
      console.log(`Watching: ${p}`)
    }
  }
  if (removed.length > 0) {
    watcher.unwatch(removed)
    for (const p of removed) {
      current.delete(p)
      console.log(`Stopped watching: ${p}`)
    }
  }
  return { added, removed }
}

export function startWatcher(getConfig: () => Config): void {
  const config = getConfig()
  const watchPaths = getAllWatchPaths(config)
  if (watchPaths.length === 0) {
    console.log('No linked repo — running without a file watcher; the runner still polls for jobs')
  }

  for (const watchPath of watchPaths) {
    console.log(`Watching: ${watchPath}`)
  }
  seedKnownStatuses(watchPaths)

  const watcher = chokidar.watch(watchPaths, { ignoreInitial: true, persistent: true, depth: 2 })
  const current = new Set(watchPaths)
  writeWatchRegistry(process.pid, [...current])

  // Pick up repos linked by `conductor init` after this daemon started.
  const configWatcher = chokidar.watch(CONFIG_PATH, {
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
  })
  const onConfigChange = (): void => {
    const { added, removed } = reloadWatchPaths(watcher, current, readConfig())
    if (added.length > 0 || removed.length > 0) writeWatchRegistry(process.pid, [...current])
  }
  configWatcher.on('add', onConfigChange).on('change', onConfigChange)

  watcher
    .on('add', (filePath) => debounce(filePath, () => {
      if (path.basename(filePath) === 'issue.md') {
        syncIssueMd(filePath, getConfig).catch(console.error)
      } else if (path.basename(filePath) === 'tasks.json') {
        syncTasksJson(filePath, getConfig).catch(console.error)
      } else {
        syncFile(filePath, getConfig).catch(console.error)
      }
    }))
    .on('change', (filePath) => debounce(filePath, () => {
      if (path.basename(filePath) === 'issue.md') {
        syncIssueMd(filePath, getConfig).catch(console.error)
      } else if (path.basename(filePath) === 'tasks.json') {
        syncTasksJson(filePath, getConfig).catch(console.error)
      } else {
        syncFile(filePath, getConfig).catch(console.error)
      }
    }))
    .on('unlink', (filePath) => debounce(filePath, () => {
      const basename = path.basename(filePath)
      if (basename !== 'issue.md' && basename !== 'tasks.json') {
        deleteFile(filePath, getConfig).catch(console.error)
      }
      // issue.md and tasks.json deletes are ignored
    }))

  process.on('SIGTERM', () => {
    Promise.all([watcher.close(), configWatcher.close()]).then(() => {
      console.log('Watcher closed.')
      deleteDaemonState()
      deleteWatchRegistry()
      process.exit(0)
    }).catch(() => {
      deleteDaemonState()
      deleteWatchRegistry()
      process.exit(0)
    })
  })
}

/** Daemon startup after config is validated: sync, watcher (when a repo is linked) and the job poller. */
export function startDaemonLoops(getConfig: () => Config): void {
  replayQueue(getConfig).catch(console.error)
  syncExistingTasksFiles(getConfig).catch(console.error)
  startWatcher(getConfig)

  // Drain the offline queue on a cadence, not just at startup. Without this a
  // transient failure keeps an item queued until the next daemon restart.
  const REPLAY_INTERVAL_MS = 60_000
  setInterval(() => {
    replayQueue(getConfig).catch(console.error)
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
    startedAt: new Date().toISOString(),
    pollMode: 'idle',
    lastPollAt: null,
    consecutiveErrors: 0,
    eventsThisSession: 0,
    activeRuns: [],
    syncQueueSize: 0,
  })

  startDaemonLoops(getConfig)
}
