import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createHash } from 'crypto'
import { createRequire, syncBuiltinESMExports } from 'module'

vi.mock('chokidar', () => ({ default: { watch: vi.fn() } }))

/**
 * COND-121: the first run of the document-sync redesign keeps unsent and differing local edits.
 * Every test uses a temp HOME and temp repos with fetch stubbed; nothing touches the real ~/.conductor.
 */

const API = 'https://api.upgrade.test'
const PROJECT = 'proj_1'
const P = `/api/v2/projects/${PROJECT}/work-items`

let home: string
let repo: string
let config: { apiKey: string; apiUrl: string; projectId: string; localPath?: string; projects?: Record<string, { localPath: string }> }
let requests: Array<{ method: string; url: string }>
/** work item id -> status or its documents */
let server: Record<string, number | Array<{ filename: string; contentHash: string | null }>>
let logs: string[]
let stdout: string[]

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const markerJson = (): { version?: number; scan?: { complete?: boolean; checked?: string[] } } => {
  try { return JSON.parse(fs.readFileSync(path.join(home, '.conductor', 'upgrade-documents.json'), 'utf8')) } catch { return {} }
}
const queueFile = () => path.join(home, '.conductor', 'sync-queue.json')
const entry = (method: string, p: string, body: unknown, n: number, extra: Record<string, unknown> = {}) => ({
  method, path: p, body, timestamp: `2026-01-01T00:00:0${n}Z`, ...extra,
})
const docPut = (issue: string, name: string, content: string, n = 1, extra: Record<string, unknown> = {}) =>
  entry('PUT', `${P}/${issue}/documents/${name}`, { content, contentType: 'text/markdown' }, n, extra)

function writeQueue(entries: unknown[]) {
  fs.mkdirSync(path.dirname(queueFile()), { recursive: true })
  fs.writeFileSync(queueFile(), JSON.stringify(entries, null, 2), 'utf8')
}
const readQueue = () => JSON.parse(fs.readFileSync(queueFile(), 'utf8')) as Array<Record<string, unknown>>
const unsent = (issue: string, name: string) => path.join(repo, '.conductor', 'unsent', issue, name)
function localDoc(issue: string, name: string, content: string | Buffer) {
  const dir = path.join(repo, '.conductor', 'issues', issue)
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
  fs.writeFileSync(path.join(dir, name), content)
  return path.join(dir, name)
}

async function mod() {
  return import('../lib/upgrade-documents.js')
}
async function firstRun() {
  const m = await mod()
  const done = await m.runQueueUpgrade(() => config, (s) => logs.push(s))
  await m.scanDifferingDocuments(() => config, { log: (s) => logs.push(s) })
  return done
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-upgrade-home-'))
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-upgrade-repo-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  fs.mkdirSync(path.join(home, '.conductor'), { recursive: true })
  config = { apiKey: 'k', apiUrl: API, projectId: PROJECT, projects: { [PROJECT]: { localPath: repo } } }
  requests = []
  server = {}
  logs = []
  stdout = []
  vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { stdout.push(String(s)); return true }) as never)
  vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = init?.method ?? 'GET'
    requests.push({ method, url })
    const m = /\/work-items\/([^/]+)\/documents$/.exec(url)
    const answer = m ? server[decodeURIComponent(m[1])] : undefined
    if (Array.isArray(answer)) return new Response(JSON.stringify(answer), { status: 200 })
    return new Response('x', { status: typeof answer === 'number' ? answer : 404 })
  }))
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(repo, { recursive: true, force: true })
})

describe('TP-57: queued document writes are kept under .conductor/unsent', () => {
  it('saves the content, removes the entry and lists it', async () => {
    writeQueue([
      docPut('iss_1', 'prd.html', '<h1>only on this machine</h1>', 1, { attempts: 0 }),
      entry('POST', P, { type: 'TASK', title: 'kept' }, 2),
    ])
    expect(await firstRun()).toBe(true)

    expect(fs.readFileSync(unsent('iss_1', 'prd.html'), 'utf8')).toBe('<h1>only on this machine</h1>')
    expect(readQueue().map((e) => e.method)).toEqual(['POST'])
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments()).toEqual([
      expect.objectContaining({ issueId: 'iss_1', filename: 'prd.html', path: unsent('iss_1', 'prd.html'), reason: expect.stringContaining('not sent') }),
    ])
    expect(requests).toEqual([])
  })

  it('removes the queue file when only document entries were queued', async () => {
    writeQueue([docPut('iss_1', 'a.md', 'a')])
    await firstRun()
    expect(fs.existsSync(queueFile())).toBe(false)
    expect(fs.existsSync(unsent('iss_1', 'a.md'))).toBe(true)
  })

  it('keeps the unsent copy of an unlinked project under ~/.conductor/unsent', async () => {
    writeQueue([entry('PUT', '/api/v2/projects/proj_other/work-items/iss_9/documents/n.md', { content: 'lone' }, 1)])
    await firstRun()
    const saved = path.join(home, '.conductor', 'unsent', 'proj_other', 'iss_9', 'n.md')
    expect(fs.readFileSync(saved, 'utf8')).toBe('lone')
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments().map((d) => d.path)).toEqual([saved])
  })

  it('uses the legacy top-level localPath when the projects map is absent', async () => {
    config = { apiKey: 'k', apiUrl: API, projectId: PROJECT, localPath: repo }
    writeQueue([docPut('iss_1', 'a.md', 'legacy')])
    await firstRun()
    expect(fs.readFileSync(unsent('iss_1', 'a.md'), 'utf8')).toBe('legacy')
  })

  it('falls back to ~/.conductor/unsent when the linked repo folder no longer exists', async () => {
    fs.rmSync(repo, { recursive: true, force: true })
    writeQueue([docPut('iss_1', 'a.md', 'orphan')])
    await firstRun()
    expect(fs.readFileSync(path.join(home, '.conductor', 'unsent', PROJECT, 'iss_1', 'a.md'), 'utf8')).toBe('orphan')
    expect(fs.existsSync(repo)).toBe(false)
  })

  it('saves even when the config cannot be read', async () => {
    writeQueue([docPut('iss_1', 'a.md', 'no config')])
    const m = await mod()
    expect(await m.runQueueUpgrade(() => { throw new Error('Config not found') }, () => {})).toBe(true)
    expect(fs.readFileSync(path.join(home, '.conductor', 'unsent', PROJECT, 'iss_1', 'a.md'), 'utf8')).toBe('no config')
  })

  it('keeps two queued writes of one document: the newest as the file, the older beside it', async () => {
    writeQueue([docPut('iss_1', 'prd.md', 'NEW', 5), docPut('iss_1', 'prd.md', 'OLD', 1)])
    await firstRun()
    const dir = path.join(repo, '.conductor', 'unsent', 'iss_1')
    expect(fs.readFileSync(path.join(dir, 'prd.md'), 'utf8')).toBe('NEW')
    const older = fs.readdirSync(dir).filter((n) => n !== 'prd.md')
    expect(older).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, older[0]), 'utf8')).toBe('OLD')
  })

  it('cannot escape unsent/{issueId}/ through the filename or issue id', async () => {
    writeQueue([
      entry('PUT', `${P}/iss_1/documents/..%2F..%2Fevil.md`, { content: 'x' }, 1),
      entry('PUT', `${P}/iss_1/documents/..`, { content: 'y' }, 2),
      entry('PUT', `${P}/..%2F..%2Fescape/documents/a.md`, { content: 'z' }, 3),
    ])
    await firstRun()
    const { listUnsentDocuments } = await mod()
    const unsentRoot = path.join(repo, '.conductor', 'unsent')
    const listed = listUnsentDocuments()
    expect(listed).toHaveLength(3)
    for (const d of listed) expect(d.path.startsWith(unsentRoot + path.sep)).toBe(true)
    expect(fs.existsSync(path.join(repo, '.conductor', 'evil.md'))).toBe(false)
    expect(fs.existsSync(path.join(repo, 'evil.md'))).toBe(false)
  })

  it('records a queued delete as "not sent" and removes the entry', async () => {
    writeQueue([entry('DELETE', `${P}/iss_1/documents/old.md`, undefined, 1)])
    await firstRun()
    const { listUnsentDocuments } = await mod()
    const [d] = listUnsentDocuments()
    expect(d.reason).toBe('delete of old.md was queued, not sent')
    expect(d.path.startsWith(path.join(repo, '.conductor', 'unsent', 'iss_1'))).toBe(true)
    expect(fs.existsSync(queueFile())).toBe(false)
    expect(requests).toEqual([])
  })

  it('saves a queued task-list upload as tasks.json', async () => {
    writeQueue([entry('PUT', `${P}/iss_1/tasks`, { tasks: [{ id: 'T1' }] }, 1, { attempts: 0 })])
    await firstRun()
    expect(JSON.parse(fs.readFileSync(unsent('iss_1', 'tasks.json'), 'utf8'))).toEqual({ tasks: [{ id: 'T1' }] })
    expect(fs.existsSync(queueFile())).toBe(false)
  })

  it('keeps the raw entry when a queued write has no text body', async () => {
    writeQueue([
      entry('PUT', `${P}/iss_1/documents/a.md`, undefined, 1),
      entry('PUT', `${P}/iss_1/documents/b.md`, { content: 42 }, 2),
    ])
    await firstRun()
    const dir = path.join(repo, '.conductor', 'unsent', 'iss_1')
    expect(fs.readdirSync(dir).sort()).toEqual(['a.md.queued-entry.json', 'b.md.queued-entry.json'])
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'b.md.queued-entry.json'), 'utf8')).body).toEqual({ content: 42 })
    expect(fs.existsSync(queueFile())).toBe(false)
  })

  it('moves a stale issue.md push (attempts field, title/description only) to unsent and keeps MCP updates queued', async () => {
    writeQueue([
      entry('PATCH', `${P}/iss_1`, { title: 'old local title', description: 'old body' }, 1, { attempts: 0 }),
      entry('PATCH', `${P}/iss_2`, { title: 'offline MCP edit' }, 2),
      entry('PATCH', `${P}/iss_3`, { status: 'DONE' }, 3, { attempts: 1 }),
      entry('PATCH', `${P}/iss_4`, { title: 'x', scheduledFor: '2027-01-01T00:00:00Z' }, 4, { attempts: 0 }),
    ])
    await firstRun()
    expect(JSON.parse(fs.readFileSync(unsent('iss_1', 'issue-update.json'), 'utf8'))).toEqual({ title: 'old local title', description: 'old body' })
    expect(readQueue().map((e) => e.path)).toEqual([`${P}/iss_2`, `${P}/iss_3`, `${P}/iss_4`])
    expect(fs.existsSync(unsent('iss_2', 'issue-update.json'))).toBe(false)
  })

  it('does not overwrite a different file already saved; reuses an identical one (interrupted run)', async () => {
    const dir = path.join(repo, '.conductor', 'unsent', 'iss_1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'a.md'), 'kept from before')
    fs.writeFileSync(path.join(dir, 'b.md'), 'same')
    writeQueue([docPut('iss_1', 'a.md', 'different'), docPut('iss_1', 'b.md', 'same')])
    await firstRun()
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf8')).toBe('kept from before')
    expect(fs.readFileSync(path.join(dir, 'a.1.md'), 'utf8')).toBe('different')
    expect(fs.readdirSync(dir).sort()).toEqual(['a.1.md', 'a.md', 'b.md'])
  })

  it('keeps entries queued and writes no marker when the queue file is corrupt', async () => {
    fs.writeFileSync(queueFile(), '{not json')
    const m = await mod()
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(false)
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe('{not json')
    expect(fs.existsSync(path.join(home, '.conductor', 'upgrade-documents.json'))).toBe(false)
  })

  it('does nothing and creates nothing without a ~/.conductor folder', async () => {
    fs.rmSync(path.join(home, '.conductor'), { recursive: true, force: true })
    expect(await firstRun()).toBe(true)
    expect(fs.existsSync(path.join(home, '.conductor'))).toBe(false)
    expect(requests).toEqual([])
  })

  it('leaves the queue alone and reports not done while another process holds the queue lock', async () => {
    writeQueue([docPut('iss_1', 'a.md', 'a')])
    fs.writeFileSync(`${queueFile()}.lock`, 'someone-else')
    vi.useFakeTimers()
    const m = await mod()
    const pending = m.runQueueUpgrade(() => config, () => {})
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await pending).toBe(false)
    vi.useRealTimers()
    expect(readQueue()).toHaveLength(1)
    expect(fs.existsSync(unsent('iss_1', 'a.md'))).toBe(false)
  })

  it('only one of several simultaneous first runs moves the entries; none duplicate them', async () => {
    writeQueue([docPut('iss_1', 'a.md', 'a'), docPut('iss_2', 'b.md', 'b')])
    const m = await mod()
    const results = await Promise.all([1, 2, 3].map(() => m.runQueueUpgrade(() => config, () => {})))
    expect(results).toEqual([true, true, true])
    expect(fs.readdirSync(path.join(repo, '.conductor', 'unsent', 'iss_1'))).toEqual(['a.md'])
    expect(m.listUnsentDocuments()).toHaveLength(2)
  })

  it('drops a listed file from the list when the user deletes it', async () => {
    writeQueue([docPut('iss_1', 'a.md', 'a')])
    await firstRun()
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments()).toHaveLength(1)
    fs.rmSync(unsent('iss_1', 'a.md'))
    expect(listUnsentDocuments()).toEqual([])
  })
})

describe('TP-58: local files that differ from Conductor are listed with their Work Item', () => {
  it('lists a prd.html that differs, one that Conductor never received, and leaves identical ones out', async () => {
    const differs = localDoc('iss_1', 'prd.html', '<p>local</p>')
    localDoc('iss_1', 'same.md', 'same text')
    const neverUploaded = localDoc('iss_1', 'new.md', 'written while the daemon was down')
    server['iss_1'] = [
      { filename: 'prd.html', contentHash: sha('<p>conductor</p>') },
      { filename: 'same.md', contentHash: sha('same text') },
    ]
    const mtimeBefore = fs.statSync(differs).mtimeMs
    await firstRun()
    expect(fs.statSync(differs).mtimeMs).toBe(mtimeBefore)
    const { listUnsentDocuments } = await mod()
    const byName = Object.fromEntries(listUnsentDocuments().map((d) => [d.filename, d]))
    expect(Object.keys(byName).sort()).toEqual(['new.md', 'prd.html'])
    expect(byName['prd.html']).toEqual({ issueId: 'iss_1', filename: 'prd.html', path: differs, reason: 'differs from Conductor' })
    expect(byName['new.md']).toEqual({ issueId: 'iss_1', filename: 'new.md', path: neverUploaded, reason: 'not in Conductor' })
    expect(requests).toEqual([{ method: 'GET', url: `${API}${P}/iss_1/documents` }])
  })

  it('hashes the local text exactly as the server does: CRLF and a BOM are part of the content', async () => {
    localDoc('iss_1', 'crlf.md', 'a\r\nb\r\n')
    localDoc('iss_1', 'lf.md', 'a\r\nb\r\n')
    localDoc('iss_1', 'bom.md', Buffer.from('﻿hello', 'utf8'))
    localDoc('iss_1', 'bom-hidden.md', Buffer.from('﻿hello', 'utf8'))
    server['iss_1'] = [
      { filename: 'crlf.md', contentHash: sha('a\r\nb\r\n') },
      { filename: 'lf.md', contentHash: sha('a\nb\n') },
      { filename: 'bom.md', contentHash: sha('﻿hello') },
      { filename: 'bom-hidden.md', contentHash: sha('hello') },
    ]
    await firstRun()
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments().map((d) => d.filename).sort()).toEqual(['bom-hidden.md', 'lf.md'])
  })

  it('ignores issue.md, tasks.json, subfolders and oversized files', async () => {
    localDoc('iss_1', 'issue.md', 'stale mirror')
    localDoc('iss_1', 'tasks.json', '{}')
    localDoc('iss_1', 'sub/inner.md', 'nested')
    localDoc('iss_1', 'huge.bin', Buffer.alloc(10 * 1024 * 1024 + 1, 65))
    server['iss_1'] = []
    await firstRun()
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments()).toEqual([])
  })

  it('lists files whose Work Item is gone (404) or refused (403) instead of calling them identical', async () => {
    localDoc('gone', 'a.md', 'a')
    localDoc('refused', 'b.md', 'b')
    server['gone'] = 404
    server['refused'] = 403
    await firstRun()
    const { listUnsentDocuments } = await mod()
    const list = listUnsentDocuments()
    expect(list.map((d) => `${d.issueId}/${d.filename}`).sort()).toEqual(['gone/a.md', 'refused/b.md'])
    expect(list.find((d) => d.issueId === 'gone')!.reason).toContain('not found')
    expect(list.find((d) => d.issueId === 'refused')!.reason).toContain('refused')
  })

  it('lists a file when Conductor has no hash to compare with', async () => {
    localDoc('iss_1', 'a.md', 'a')
    server['iss_1'] = [{ filename: 'a.md', contentHash: null }]
    await firstRun()
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments()[0].reason).toContain('no content hash')
  })

  it('does not mark folders checked after a network error, and finishes them on the next start', async () => {
    localDoc('iss_1', 'a.md', 'a')
    server['iss_1'] = 500
    await firstRun()
    const m = await mod()
    const marker = () => markerJson() as { scan?: { complete?: boolean; checked?: string[] } }
    expect(marker().scan?.complete).toBeUndefined()
    expect(marker().scan?.checked ?? []).toEqual([])
    expect(m.listUnsentDocuments()).toEqual([])

    server['iss_1'] = []
    await m.scanDifferingDocuments(() => config, { log: () => {} })
    expect(marker().scan?.complete).toBe(true)
    expect(m.listUnsentDocuments().map((d) => d.reason)).toEqual(['not in Conductor'])
  })

  it('stops at an expired login (401) without recording anything', async () => {
    for (const id of ['a', 'b', 'c']) localDoc(id, 'x.md', id)
    server['a'] = server['b'] = server['c'] = 401
    await firstRun()
    const { listUnsentDocuments } = await mod()
    expect(listUnsentDocuments()).toEqual([])
    expect(requests.length).toBeLessThanOrEqual(4)
    expect(markerJson().scan?.complete).toBeUndefined()
  })

  it('caps one run and resumes with the unchecked folders', async () => {
    for (const id of ['a', 'b', 'c']) {
      localDoc(id, 'x.md', id)
      server[id] = []
    }
    const m = await mod()
    await m.runQueueUpgrade(() => config, () => {})
    await m.scanDifferingDocuments(() => config, { maxFolders: 2, log: () => {} })
    expect(requests).toHaveLength(2)
    await m.scanDifferingDocuments(() => config, { maxFolders: 2, log: () => {} })
    expect(requests).toHaveLength(3)
    expect(m.listUnsentDocuments()).toHaveLength(3)
  })

  it('skips a scan another process has claimed', async () => {
    localDoc('iss_1', 'a.md', 'a')
    fs.writeFileSync(path.join(home, '.conductor', 'upgrade-documents.scan.lock'), 'other-process')
    await firstRun()
    expect(requests).toEqual([])
  })

  it('never writes to stdout, even when a request fails', async () => {
    localDoc('iss_1', 'a.md', 'a')
    writeQueue([docPut('iss_2', 'b.md', 'b')])
    server['iss_1'] = 500
    await firstRun()
    expect(stdout).toEqual([])
  })
})

describe('TP-59: the first run sends 0 document writes and 0 deletes', () => {
  it('makes only GET requests and leaves every local file byte-identical', async () => {
    const files = {
      differs: localDoc('iss_1', 'prd.html', '<p>local</p>'),
      same: localDoc('iss_1', 'same.md', 'same'),
      issueMd: localDoc('iss_1', 'issue.md', '---\ntitle: stale\n---\nbody'),
      tasks: localDoc('iss_1', 'tasks.json', '{"tasks":[]}'),
      orphan: localDoc('iss_2', 'lone.md', 'lone'),
    }
    server['iss_1'] = [
      { filename: 'prd.html', contentHash: sha('<p>conductor</p>') },
      { filename: 'same.md', contentHash: sha('same') },
    ]
    server['iss_2'] = 404
    const before = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f)]))
    const issuesTree = () => fs.readdirSync(path.join(repo, '.conductor', 'issues'), { recursive: true }).map(String).sort()
    const treeBefore = issuesTree()

    writeQueue([
      docPut('iss_1', 'prd.html', 'queued', 1, { attempts: 0 }),
      entry('DELETE', `${P}/iss_1/documents/gone.md`, undefined, 2, { attempts: 0 }),
      entry('PUT', `${P}/iss_1/tasks`, { tasks: [] }, 3, { attempts: 0 }),
      entry('PATCH', `${P}/iss_1`, { title: 'from issue.md' }, 4, { attempts: 0 }),
      entry('POST', P, { type: 'TASK', title: 'MCP create' }, 5),
    ])
    expect(await firstRun()).toBe(true)

    expect(requests.length).toBeGreaterThan(0)
    expect(requests.every((r) => r.method === 'GET')).toBe(true)
    for (const [k, f] of Object.entries(files)) expect(fs.readFileSync(f).equals(before[k])).toBe(true)
    expect(issuesTree()).toEqual(treeBefore)
    expect(readQueue().map((e) => e.method)).toEqual(['POST'])
  })

  it('leaves no document entry for the replay that follows: the MCP replay sends nothing for them', async () => {
    writeQueue([
      docPut('iss_1', 'prd.html', 'queued', 1, { attempts: 0 }),
      entry('PATCH', `${P}/iss_1`, { title: 'stale local title' }, 2, { attempts: 0 }),
      entry('PATCH', `${P}/iss_2`, { title: 'offline MCP edit' }, 3),
    ])
    const m = await mod()
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(true)
    vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url) })
      return new Response('{}', { status: 200 })
    }) as never)
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
    await replayQueuedMcpCalls(() => config as never)
    expect(requests).toEqual([{ method: 'PATCH', url: `${API}${P}/iss_2` }])
  })
})

describe('TP-60: a second run does nothing', () => {
  it('sends no request, reads no issue folder and rewrites nothing when the queue holds nothing new', async () => {
    localDoc('iss_1', 'a.md', 'a')
    server['iss_1'] = []
    writeQueue([docPut('iss_1', 'q.md', 'queued'), entry('POST', P, { type: 'TASK', title: 'MCP create' }, 2, { source: 'mcp' })])
    expect(await firstRun()).toBe(true)
    const { listUnsentDocuments } = await mod()
    const listed = listUnsentDocuments()
    expect(requests).toHaveLength(1)

    // Things that would change the outcome if the second run looked at them.
    localDoc('iss_1', 'later.md', 'added after the first run')
    localDoc('iss_new', 'x.md', 'a folder that appeared after the first run')
    server['iss_new'] = []
    const files = ['sync-queue.json', 'upgrade-documents.json', 'unsent-index.json'].map((n) => path.join(home, '.conductor', n))
    const before = files.map((f) => [fs.readFileSync(f, 'utf8'), fs.statSync(f).mtimeMs])
    requests.length = 0
    const issuesDir = path.join(repo, '.conductor', 'issues')
    const reads: string[] = []
    const realReaddir = fs.readdirSync
    const realRead = fs.readFileSync
    const trace = (list: string[]) => (p: unknown) => { if (String(p).startsWith(issuesDir)) list.push(String(p)) }
    // The module under test reads through the CJS fs object; patch it and re-sync the ESM named exports.
    const cjs = createRequire(import.meta.url)('fs') as typeof fs
    cjs.readdirSync = ((p: never, o: never) => { trace(reads)(p); return realReaddir(p, o) }) as never
    cjs.readFileSync = ((p: never, o: never) => { trace(reads)(p); return realRead(p, o) }) as never
    syncBuiltinESMExports()
    try {
      expect(await firstRun()).toBe(true)
    } finally {
      cjs.readdirSync = realReaddir
      cjs.readFileSync = realRead
      syncBuiltinESMExports()
    }

    expect(requests).toEqual([])
    expect(reads).toEqual([])
    expect(files.map((f) => [fs.readFileSync(f, 'utf8'), fs.statSync(f).mtimeMs])).toEqual(before)
    expect(listUnsentDocuments()).toEqual(listed)
  })

  it('does not take the lock or touch anything when the queue is absent or holds only MCP calls', async () => {
    const m = await mod()
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(true)
    expect(fs.readdirSync(path.join(home, '.conductor'))).toEqual([])
    writeQueue([entry('POST', P, { title: 't' }, 1, { source: 'mcp' }), entry('PATCH', `${P}/iss_1`, { title: 'x' }, 2, { source: 'mcp', attempts: 1 })])
    const before = fs.statSync(queueFile()).mtimeMs
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(true)
    expect(fs.statSync(queueFile()).mtimeMs).toBe(before)
    expect(fs.readdirSync(path.join(home, '.conductor')).sort()).toEqual(['sync-queue.json'])
  })

  it('records a version in the marker so a later release can add steps', async () => {
    await firstRun()
    expect(markerJson().version).toBe(1)
    expect(markerJson().scan?.complete).toBe(true)
  })
})

describe('an old daemon still running after the upgrade keeps queueing', () => {
  it('moves a document PUT and a watcher issue.md PATCH enqueued after the first run, and never sends them', async () => {
    expect(await firstRun()).toBe(true)
    writeQueue([
      docPut('iss_1', 'late.md', 'queued later by the old daemon', 1, { attempts: 0 }),
      entry('PATCH', `${P}/iss_1`, { title: 'stale local title' }, 2, { attempts: 0 }),
      entry('PATCH', `${P}/iss_2`, { title: 'offline MCP edit' }, 3, { source: 'mcp', attempts: 1 }),
    ])
    const m = await mod()
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(true)
    expect(fs.readFileSync(unsent('iss_1', 'late.md'), 'utf8')).toBe('queued later by the old daemon')
    expect(fs.existsSync(unsent('iss_1', 'issue-update.json'))).toBe(true)
    expect(readQueue().map((e) => e.path)).toEqual([`${P}/iss_2`])

    vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url) })
      return new Response('{}', { status: 200 })
    }) as never)
    requests.length = 0
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
    await replayQueuedMcpCalls(() => config as never)
    expect(requests).toEqual([{ method: 'PATCH', url: `${API}${P}/iss_2` }])
  })

  it('marks every call the MCP server queues, and keeps the mark when a replay bumps attempts', async () => {
    const { queueChange } = await import('../mcp/queue.js')
    queueChange({ method: 'PATCH', path: `${P}/iss_1`, body: { title: 'MCP edit' }, timestamp: '2026-01-01T00:00:00Z' })
    expect(readQueue()[0].source).toBe('mcp')
    vi.mocked(fetch).mockImplementation((async () => new Response('x', { status: 503 })) as never)
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
    await replayQueuedMcpCalls(() => config as never)
    expect(readQueue()[0]).toMatchObject({ source: 'mcp', attempts: 1 })
    const m = await mod()
    await m.runQueueUpgrade(() => config, () => {})
    expect(readQueue()).toHaveLength(1)
    expect(fs.existsSync(unsent('iss_1', 'issue-update.json'))).toBe(false)
  })
})

describe('an unreadable or bad queue is never treated as empty, and one bad entry blocks nothing', () => {
  it('leaves the file untouched when the queue turns into partial JSON between the first read and the re-read', async () => {
    writeQueue([docPut('iss_1', 'a.md', 'a'), entry('POST', P, { title: 'unrelated' }, 2, { source: 'mcp' })])
    fs.writeFileSync(`${queueFile()}.lock`, 'held-by-another-replayer')
    const m = await mod()
    const pending = m.runQueueUpgrade(() => config, () => {})
    await new Promise((r) => setTimeout(r, 100))
    const partial = '[{"method":"PUT","path":"/api/v2/proj'
    fs.writeFileSync(queueFile(), partial)
    fs.rmSync(`${queueFile()}.lock`)
    expect(await pending).toBe(false)
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe(partial)
    expect(markerJson().scan).toBeUndefined()
  })

  it('moves the good entry, leaves the malformed one and the unsaveable one queued, and a later run finishes', async () => {
    fs.mkdirSync(path.join(repo, '.conductor'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.conductor', 'unsent'), 'a file where the folder should be')
    writeQueue([
      null,
      { method: 'PUT', body: { content: 'no path' }, timestamp: '2026-01-01T00:00:00Z' },
      docPut('iss_1', 'blocked.md', 'cannot be saved yet', 2),
      docPut('iss_1', 'good.md', 'also blocked here', 3),
      entry('POST', P, { title: 'MCP create' }, 4, { source: 'mcp' }),
    ])
    const m = await mod()
    const log: string[] = []
    expect(await m.runQueueUpgrade(() => config, (s) => log.push(s))).toBe(false)
    expect(readQueue()).toHaveLength(5)
    expect(log.join('\n')).toContain('stays queued')

    // The replay still runs: nothing malformed or file-sync is sent, the MCP create is.
    vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url) })
      return new Response('{}', { status: 200 })
    }) as never)
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
    await replayQueuedMcpCalls(() => config as never)
    expect(requests).toEqual([{ method: 'POST', url: `${API}${P}` }])
    expect(readQueue().map((e) => e?.path ?? null)).toEqual([null, null, `${P}/iss_1/documents/blocked.md`, `${P}/iss_1/documents/good.md`])

    // Unblock: the remaining PUTs are moved once; the malformed entries stay.
    fs.rmSync(path.join(repo, '.conductor', 'unsent'))
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(true)
    expect(fs.readFileSync(unsent('iss_1', 'blocked.md'), 'utf8')).toBe('cannot be saved yet')
    expect(fs.readFileSync(unsent('iss_1', 'good.md'), 'utf8')).toBe('also blocked here')
    expect(readQueue()).toHaveLength(2)
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(true)
    expect(m.listUnsentDocuments()).toHaveLength(2)
  })

  it('moves the saveable entry while one whose repo folder is blocked stays queued', async () => {
    config.projects = { [PROJECT]: { localPath: repo }, proj_b: { localPath: fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-upgrade-repo-b-')) } }
    fs.mkdirSync(path.join(config.projects.proj_b.localPath, '.conductor'), { recursive: true })
    fs.writeFileSync(path.join(config.projects.proj_b.localPath, '.conductor', 'unsent'), 'blocker')
    writeQueue([
      docPut('iss_1', 'good.md', 'saved', 1),
      entry('PUT', '/api/v2/projects/proj_b/work-items/iss_2/documents/bad.md', { content: 'blocked' }, 2),
    ])
    const m = await mod()
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(false)
    expect(fs.readFileSync(unsent('iss_1', 'good.md'), 'utf8')).toBe('saved')
    expect(readQueue().map((e) => e.path)).toEqual(['/api/v2/projects/proj_b/work-items/iss_2/documents/bad.md'])
    fs.rmSync(config.projects.proj_b.localPath, { recursive: true, force: true })
  })

  it('a watcher PATCH whose save failed is still not replayed', async () => {
    fs.mkdirSync(path.join(repo, '.conductor'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.conductor', 'unsent'), 'blocker')
    writeQueue([entry('PATCH', `${P}/iss_1`, { title: 'stale' }, 1, { attempts: 0 })])
    const m = await mod()
    expect(await m.runQueueUpgrade(() => config, () => {})).toBe(false)
    vi.mocked(fetch).mockImplementation((async (url: string, init: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(url) })
      return new Response('{}', { status: 200 })
    }) as never)
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
    await replayQueuedMcpCalls(() => config as never)
    expect(requests).toEqual([])
    expect(readQueue()).toHaveLength(1)
  })
})

describe('the daemon path (conductor start before any MCP server)', () => {
  it('runs the queue step before its first replay and sends no document entry', async () => {
    writeQueue([
      docPut('iss_1', 'prd.html', 'queued', 1, { attempts: 0 }),
      entry('PATCH', `${P}/iss_1`, { title: 'stale local title' }, 2, { attempts: 0 }),
      entry('POST', P, { type: 'TASK', title: 'MCP create' }, 3),
    ])
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { replayAfterUpgrade } = await import('../daemon/watcher.js')
    await replayAfterUpgrade(() => config as never)

    expect(fs.readFileSync(unsent('iss_1', 'prd.html'), 'utf8')).toBe('queued')
    expect(fs.existsSync(unsent('iss_1', 'issue-update.json'))).toBe(true)
    expect(requests).toEqual([{ method: 'POST', url: `${API}${P}` }])
  })
})
