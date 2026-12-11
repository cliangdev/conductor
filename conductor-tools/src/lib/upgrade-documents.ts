import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createHash, randomUUID } from 'crypto'
import {
  acquireLock,
  holdsLock,
  releaseLock,
  touchLock,
  isFileSyncEntry,
  isOldIssueMdPush,
  isWellFormedEntry,
  isUnsafePathEntry,
  readQueueFileStrict,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  restrictMode,
  type QueueEntry,
} from './queue-replay.js'

/**
 * First run of the version that stops syncing documents through local files (COND-60, P0-10).
 *
 * Two steps, each recorded in `~/.conductor/upgrade-documents.json`:
 *  1. {@link runQueueUpgrade} (local only): document writes/deletes and task-list uploads the old daemon
 *     parked in `sync-queue.json`, and title/description pushes it made from `issue.md`, are saved under
 *     `{repo}/.conductor/unsent/{issueId}/` and removed from the queue.
 *  2. {@link scanDifferingDocuments} (GET requests only): local `.conductor/issues/{id}/` files that differ
 *     from Conductor, or that Conductor never received, are recorded where they are.
 *
 * Neither step sends a write or a delete, and neither deletes or changes a local document file.
 * {@link listUnsentDocuments} reads what they recorded.
 */

export interface UnsentDocument {
  issueId: string
  filename: string
  path: string
  reason: string
}

/** The slice of the CLI/MCP config this module reads. */
export interface UpgradeConfig {
  apiKey: string
  apiUrl: string
  projectId: string
  localPath?: string
  projects?: Record<string, { localPath: string }>
}

interface IndexRecord extends UnsentDocument {
  projectId: string
}

interface UnsentIndex {
  version: 1
  queued: IndexRecord[]
  differing: IndexRecord[]
}

interface Marker {
  version: number
  scan?: { complete?: boolean; checked: string[] }
}

const MARKER_VERSION = 1
const STEP_LOCK_WAIT_MS = 10_000
const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 15_000
const SCAN_CONCURRENCY = 4
const SCAN_MAX_FOLDERS_PER_RUN = 300
const SCAN_BUDGET_MS = 90_000
const SCAN_MAX_CONSECUTIVE_ERRORS = 3

const conductorDir = () => path.join(os.homedir(), '.conductor')
const queueFile = () => path.join(conductorDir(), 'sync-queue.json')
const markerFile = () => path.join(conductorDir(), 'upgrade-documents.json')
const indexFile = () => path.join(conductorDir(), 'unsent-index.json')
const scanLockFile = () => path.join(conductorDir(), 'upgrade-documents.scan.lock')

const stderrLog = (m: string) => process.stderr.write(`[conductor] ${m}\n`)

function writeAtomically(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
  fs.renameSync(tmp, file)
}

function readMarker(): Marker | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(markerFile(), 'utf8')) as Marker
    return typeof parsed === 'object' && parsed !== null ? parsed : null
  } catch {
    return null
  }
}

function writeMarker(marker: Marker): void {
  writeAtomically(markerFile(), JSON.stringify(marker, null, 2))
}

function readIndex(): UnsentIndex {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as Partial<UnsentIndex>
    return {
      version: 1,
      queued: Array.isArray(parsed.queued) ? parsed.queued : [],
      differing: Array.isArray(parsed.differing) ? parsed.differing : [],
    }
  } catch {
    return { version: 1, queued: [], differing: [] }
  }
}

function addToIndex(key: 'queued' | 'differing', records: IndexRecord[]): void {
  if (records.length === 0) return
  const index = readIndex()
  const known = new Set(index[key].map((r) => r.path))
  for (const r of records) if (!known.has(r.path)) index[key].push(r)
  writeAtomically(indexFile(), JSON.stringify(index, null, 2))
}

/**
 * What the first run recorded, as absolute paths that still exist. A file the user has deleted (the saved
 * copy under `unsent/`, or the local file that differed) drops out: deleting it is how the list is cleared.
 */
export function listUnsentDocuments(): UnsentDocument[] {
  const index = readIndex()
  const seen = new Set<string>()
  const out: UnsentDocument[] = []
  for (const r of [...index.queued, ...index.differing]) {
    if (typeof r?.path !== 'string' || seen.has(r.path) || !fs.existsSync(r.path)) continue
    seen.add(r.path)
    out.push({ issueId: String(r.issueId), filename: String(r.filename), path: r.path, reason: String(r.reason) })
  }
  return out
}

/** Linked repos by project id: the config's `projects` map plus the legacy top-level `localPath`. */
function linkedRepos(getConfig: () => UpgradeConfig): { config: UpgradeConfig | null; repos: Map<string, string> } {
  const repos = new Map<string, string>()
  let config: UpgradeConfig | null = null
  try {
    config = getConfig()
  } catch {
    return { config: null, repos }
  }
  for (const [projectId, entry] of Object.entries(config.projects ?? {})) {
    if (typeof entry?.localPath === 'string' && entry.localPath) repos.set(projectId, entry.localPath)
  }
  if (config.localPath && config.projectId && !repos.has(config.projectId)) repos.set(config.projectId, config.localPath)
  return { config, repos }
}

function safeSegment(s: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = s.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200)
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? '_' : cleaned
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * Where a project's unsent files go: its linked repo, or `~/.conductor/unsent/{projectId}/` when the project
 * is not linked on this machine (or the repo folder is gone). Content is never dropped for want of a repo.
 */
function unsentDir(projectId: string, issueId: string, repos: Map<string, string>): string {
  const repo = repos.get(projectId)
  if (repo && fs.existsSync(repo)) return path.join(repo, '.conductor', 'unsent', safeSegment(issueId))
  return path.join(conductorDir(), 'unsent', safeSegment(projectId), safeSegment(issueId))
}

const ITEM = '/api/v\\d+/projects/([^/]+)/(?:work-items|issues)/([^/]+)'
const DOC_PATH = new RegExp(`^${ITEM}/documents/([^/]+)$`)
const TASKS_PATH = new RegExp(`^${ITEM}/tasks$`)
const ITEM_PATH = new RegExp(`^${ITEM}$`)
const ANY_ITEM = new RegExp(`^${ITEM}(?:/|$)`)

interface Planned {
  entry: QueueEntry
  projectId: string
  issueId: string
  name: string
  content: string
  reason: string
}

function plan(entry: QueueEntry): Planned | null {
  if (!isWellFormedEntry(entry)) return null
  const p = entry.path.split('?')[0]
  const rawEntry = JSON.stringify(entry, null, 2)
  if (isUnsafePathEntry(entry)) {
    return {
      entry, projectId: 'unknown', issueId: 'unknown', name: `unsafe-${entry.method.toLowerCase()}.json`, content: rawEntry,
      reason: `unsafe path: ${JSON.stringify(entry.path.slice(0, 80))} is not an /api/vN/ path, so the queued ${entry.method} was never sent`,
    }
  }
  const doc = DOC_PATH.exec(p)
  if (doc) {
    const [, projectId, issueId, seg] = doc
    const filename = decode(seg)
    if (entry.method === 'DELETE') {
      return { entry, projectId, issueId, name: `${filename}.delete-queued.json`, content: rawEntry, reason: `delete of ${filename} was queued, not sent` }
    }
    const content = (entry.body as { content?: unknown } | undefined)?.content
    if (typeof content === 'string') {
      return { entry, projectId, issueId, name: filename, content, reason: 'queued write from the old sync, kept here and not sent' }
    }
    return { entry, projectId, issueId, name: `${filename}.queued-entry.json`, content: rawEntry, reason: 'queued write had no text content; the raw queue entry is kept, not sent' }
  }
  const tasks = TASKS_PATH.exec(p)
  if (tasks && entry.method === 'PUT') {
    const [, projectId, issueId] = tasks
    if (entry.body !== undefined && entry.body !== null) {
      return { entry, projectId, issueId, name: 'tasks.json', content: JSON.stringify(entry.body, null, 2), reason: 'queued task list from the old sync, kept here and not sent' }
    }
    return { entry, projectId, issueId, name: 'tasks.queued-entry.json', content: rawEntry, reason: 'queued task list had no body; the raw queue entry is kept, not sent' }
  }
  if (isOldIssueMdPush(entry)) {
    const [, projectId, issueId] = ITEM_PATH.exec(p) as RegExpExecArray
    return {
      entry, projectId, issueId, name: 'issue-update.json', content: JSON.stringify(entry.body, null, 2),
      reason: `queued title/description update for Work Item ${issueId} was not sent; re-apply it from issue-update.json if you still need it`,
    }
  }
  if (isFileSyncEntry(entry)) {
    const any = ANY_ITEM.exec(p)
    return {
      entry, projectId: any?.[1] ?? 'unknown', issueId: any?.[2] ?? 'unknown', name: `queued-${entry.method.toLowerCase()}.json`,
      content: rawEntry, reason: 'queued document call in a shape this version does not recognise, kept here and not sent',
    }
  }
  return null
}

/**
 * The `unsent/` folder holds queued request bodies and local document text; a `.gitignore` of `*` keeps it out of
 * a commit. Written once, when the folder first gets a file, never overwritten. `dir` is `.../unsent/{issueId}`,
 * or `.../unsent/{projectId}/{issueId}` when no repo is linked.
 */
function ignoreUnsentFolder(dir: string): void {
  let root = dir
  for (let up = 0; up < 3 && path.basename(root) !== 'unsent'; up++) root = path.dirname(root)
  if (path.basename(root) !== 'unsent') return
  // Folders an older CLI made at 0755: tighten `unsent/` and every folder down to `dir`.
  for (let d = dir; ; d = path.dirname(d)) {
    restrictMode(d, PRIVATE_DIR_MODE)
    if (d === root) break
  }
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), '*\n', { flag: 'wx', mode: PRIVATE_FILE_MODE })
  } catch {
    // Already there (or not writable): the saved copy matters more than the ignore file.
  }
}

/** Writes `content` to `dir/name` without ever replacing a different file; returns the path it lives at. */
function saveNoClobber(dir: string, name: string, content: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE })
  ignoreUnsentFolder(dir)
  const bytes = Buffer.from(content, 'utf8')
  const ext = path.extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  for (let n = 0; ; n++) {
    const dest = path.join(dir, n === 0 ? name : `${stem}.${n}${ext}`)
    if (fs.existsSync(dest)) {
      if (Buffer.compare(fs.readFileSync(dest), bytes) === 0) return dest // saved by an earlier, interrupted run
      continue
    }
    const tmp = `${dest}.${process.pid}.tmp`
    const fd = fs.openSync(tmp, 'wx', PRIVATE_FILE_MODE)
    try {
      fs.writeSync(fd, bytes)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    if (fs.statSync(tmp).size !== bytes.length) {
      fs.rmSync(tmp, { force: true })
      throw new Error(`short write saving ${dest}`)
    }
    fs.renameSync(tmp, dest)
    return dest
  }
}

function entryKey(e: QueueEntry): string {
  return `${e.method} ${e.path} ${e.timestamp}`
}

async function acquireWithWait(lockPath: string): Promise<string | null> {
  const deadline = Date.now() + STEP_LOCK_WAIT_MS
  for (;;) {
    const token = acquireLock(lockPath)
    if (token !== null) return token
    if (Date.now() >= deadline) return null
    await new Promise((r) => setTimeout(r, 200))
  }
}

const readQueueStrict = (): unknown[] => readQueueFileStrict(queueFile())

/**
 * Step 1, run on EVERY start (MCP server, daemon) before any replay: an old daemon that is still running
 * keeps queueing document writes and issue.md pushes after an upgrade, so this is not once-only. It is local,
 * and does nothing at all (no lock, no write, no marker) when the queue holds nothing to move.
 *
 * Returns true when nothing is left behind in the queue that should have been moved. False means something
 * stayed queued (queue unreadable, lock busy, one entry could not be saved): those entries are untouched and
 * retried next start. The replays skip such entries themselves ({@link isFileSyncEntry}), so a false never
 * needs to stop a replay. Never throws; sends nothing.
 */
export async function runQueueUpgrade(getConfig: () => UpgradeConfig, log: (m: string) => void = stderrLog): Promise<boolean> {
  try {
    if (!fs.existsSync(conductorDir())) return true
    try {
      if (!readQueueStrict().some((e) => plan(e as QueueEntry) !== null)) return true
    } catch (err) {
      log(`Document upgrade skipped: the sync queue is unreadable (${(err as Error).message}); it was left as it is.`)
      return false
    }

    const lockPath = `${queueFile()}.lock`
    const token = await acquireWithWait(lockPath)
    if (token === null) {
      log('Document upgrade skipped for now: the sync queue is in use by another Conductor process.')
      return false
    }
    try {
      let entries: unknown[]
      try {
        entries = readQueueStrict()
      } catch (err) {
        log(`Document upgrade skipped: the sync queue is unreadable (${(err as Error).message}); it was left as it is.`)
        return false
      }
      const planned = entries.map((e) => plan(e as QueueEntry)).filter((p): p is Planned => p !== null)
      if (planned.length === 0) return true

      const { repos } = linkedRepos(getConfig)
      const { records, saved, failed } = saveAll(planned, repos, log)
      addToIndex('queued', records)

      if (saved.length > 0) {
        if (!holdsLock(lockPath, token)) {
          log('Document upgrade paused: lost the queue lock; it will finish on the next start.')
          return false
        }
        const moved = new Set(saved.map((p) => entryKey(p.entry)))
        let current: unknown[]
        try {
          current = readQueueStrict() // fresh read: entries appended meanwhile survive
        } catch (err) {
          log(`Document upgrade paused: the sync queue became unreadable (${(err as Error).message}); it was left as it is.`)
          return false
        }
        const remaining = current.filter((e) => !(isWellFormedEntry(e) && moved.has(entryKey(e))))
        if (remaining.length === 0) fs.rmSync(queueFile(), { force: true })
        else writeAtomically(queueFile(), JSON.stringify(remaining, null, 2))
        log(`Saved ${saved.length} unsent document call(s) from the old sync under .conductor/unsent; none were sent. See conductor status.`)
      }
      return failed === 0
    } finally {
      releaseLock(lockPath, token)
    }
  } catch (err) {
    log(`Document upgrade skipped: ${(err as Error).message}`)
    return false
  }
}

/**
 * Saves every planned entry (oldest first; with two for one file the newest keeps the plain name). An entry
 * whose save fails is left out of `saved`, so it stays queued untouched.
 */
function saveAll(planned: Planned[], repos: Map<string, string>, log: (m: string) => void): { records: IndexRecord[]; saved: Planned[]; failed: number } {
  const groups = new Map<string, Planned[]>()
  for (const p of planned) {
    const dir = unsentDir(p.projectId, p.issueId, repos)
    const key = `${dir}\u0000${safeSegment(p.name)}`
    groups.set(key, [...(groups.get(key) ?? []), p])
  }
  const records: IndexRecord[] = []
  const saved: Planned[] = []
  let failed = 0
  for (const [key, group] of groups) {
    const dir = key.split('\u0000')[0]
    const sorted = group
      .map((p, i) => ({ p, i }))
      .sort((a, b) => String(a.p.entry.timestamp).localeCompare(String(b.p.entry.timestamp)) || a.i - b.i)
      .map((x) => x.p)
    sorted.forEach((p, i) => {
      const base = safeSegment(p.name)
      const isNewest = i === sorted.length - 1
      const ext = path.extname(base)
      const name = isNewest ? base : `${ext ? base.slice(0, -ext.length) : base}.older-${i + 1}${ext}`
      try {
        const file = saveNoClobber(dir, name, p.content)
        if (!file.startsWith(dir + path.sep)) throw new Error('refused a path outside unsent/')
        records.push({ projectId: p.projectId, issueId: p.issueId, filename: path.basename(file), path: file, reason: p.reason })
        saved.push(p)
      } catch (err) {
        failed++
        log(`Could not save a queued call for ${p.issueId} under ${dir}; it stays queued: ${(err as Error).message}`)
      }
    })
  }
  return { records, saved, failed }
}

/** SHA-256 of the file as the old daemon would have uploaded it: UTF-8 text, hashed as the server does. */
function localHash(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file, 'utf8'), 'utf8').digest('hex')
}

type FolderResult = 'checked' | 'error' | 'auth'

export interface ScanOptions {
  fetchFn?: typeof fetch
  maxFolders?: number
  budgetMs?: number
  log?: (m: string) => void
}

async function checkFolder(
  config: UpgradeConfig, projectId: string, repo: string, issueId: string, fetchFn: typeof fetch,
): Promise<FolderResult> {
  const folder = path.join(repo, '.conductor', 'issues', issueId)
  let files: string[]
  try {
    files = fs.readdirSync(folder, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name !== 'issue.md' && d.name !== 'tasks.json')
      .map((d) => d.name)
      .filter((n) => fs.statSync(path.join(folder, n)).size <= MAX_LOCAL_FILE_BYTES)
  } catch {
    return 'checked' // the folder vanished or cannot be read: nothing to compare
  }
  if (files.length === 0) return 'checked'

  const url = `${config.apiUrl}/api/v2/projects/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(issueId)}/documents`
  let response: Response
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    return 'error'
  }
  if (response.status === 401) return 'auth'

  const found: IndexRecord[] = []
  const record = (name: string, reason: string) =>
    found.push({ projectId, issueId, filename: name, path: path.join(folder, name), reason })

  if (response.status === 404 || response.status === 403) {
    const why = response.status === 404 ? 'its Work Item was not found in Conductor' : 'Conductor refused access to its Work Item'
    for (const n of files) record(n, `not compared: ${why}`)
  } else if (response.ok) {
    let remote: Map<string, string | null>
    try {
      const list = (await response.json()) as Array<{ filename?: unknown; contentHash?: unknown }>
      if (!Array.isArray(list)) return 'error'
      remote = new Map(list.map((d) => [String(d.filename), typeof d.contentHash === 'string' ? d.contentHash.toLowerCase() : null]))
    } catch {
      return 'error'
    }
    for (const n of files) {
      if (!remote.has(n)) record(n, 'not in Conductor')
      else if (remote.get(n) === null) record(n, 'Conductor has no content hash to compare with')
      else {
        let local: string
        try {
          local = localHash(path.join(folder, n))
        } catch {
          return 'error'
        }
        if (local !== remote.get(n)) record(n, 'differs from Conductor')
      }
    }
  } else {
    return 'error'
  }
  addToIndex('differing', found)
  return 'checked'
}

/**
 * Step 2: GET-only. Safe to call at every start: after it has covered every folder it does nothing but read
 * the marker. One process scans at a time (claimed with a lock file); progress is saved per folder, so a
 * run cut short (offline, expired login, the per-run cap) resumes with the unchecked folders next start.
 * Never throws and writes only to stderr.
 */
export async function scanDifferingDocuments(getConfig: () => UpgradeConfig, opts: ScanOptions = {}): Promise<void> {
  const log = opts.log ?? stderrLog
  try {
    if (!fs.existsSync(conductorDir())) return
    const start = readMarker()
    if (start?.scan?.complete) return
    const { config, repos } = linkedRepos(getConfig)
    if (!config) return

    const lockPath = scanLockFile()
    const token = acquireLock(lockPath)
    if (token === null) return
    try {
      const marker: Marker = readMarker() ?? { version: MARKER_VERSION }
      if (marker.scan?.complete) return
      const checked = new Set(marker.scan?.checked ?? [])
      const fetchFn = opts.fetchFn ?? fetch

      const pending: Array<{ projectId: string; repo: string; issueId: string }> = []
      const seenRepo = new Set<string>()
      for (const [projectId, repo] of repos) {
        const key = `${projectId}\u0000${repo}`
        if (seenRepo.has(key)) continue
        seenRepo.add(key)
        let dirs: string[] = []
        try {
          dirs = fs.readdirSync(path.join(repo, '.conductor', 'issues'), { withFileTypes: true })
            .filter((d) => d.isDirectory()).map((d) => d.name)
        } catch {
          continue
        }
        for (const issueId of dirs) if (!checked.has(`${projectId}:${issueId}`)) pending.push({ projectId, repo, issueId })
      }

      const batch = pending.slice(0, opts.maxFolders ?? SCAN_MAX_FOLDERS_PER_RUN)
      const deadline = Date.now() + (opts.budgetMs ?? SCAN_BUDGET_MS)
      let next = 0
      let consecutiveErrors = 0
      let aborted = false
      let failed = false
      const before = listUnsentDocuments().length

      const worker = async () => {
        while (!aborted && next < batch.length && Date.now() < deadline) {
          const item = batch[next++]
          const result = await checkFolder(config, item.projectId, item.repo, item.issueId, fetchFn)
          if (!holdsLock(lockPath, token)) { aborted = true; return }
          touchLock(lockPath)
          if (result === 'checked') {
            consecutiveErrors = 0
            checked.add(`${item.projectId}:${item.issueId}`)
            writeMarker({ ...marker, scan: { checked: [...checked] } })
          } else {
            failed = true
            if (result === 'auth' || ++consecutiveErrors >= SCAN_MAX_CONSECUTIVE_ERRORS) aborted = true
          }
        }
      }
      await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker))

      if (!failed && !aborted && batch.length === pending.length) {
        writeMarker({ ...marker, scan: { complete: true, checked: [...checked] } })
      }
      const added = listUnsentDocuments().length - before
      if (added > 0) log(`${added} local document file(s) differ from Conductor or were never uploaded; they were kept and nothing was sent. See conductor status.`)
    } finally {
      releaseLock(lockPath, token)
    }
  } catch (err) {
    log(`Local document check skipped: ${(err as Error).message}`)
  }
}
