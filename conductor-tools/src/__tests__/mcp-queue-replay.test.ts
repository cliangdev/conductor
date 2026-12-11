import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** Replay of queued MCP calls at MCP server start. Temp HOME, stubbed fetch; never the real ~/.conductor. */

const API = 'https://api.replay.test'
const config = { apiKey: 'k', apiUrl: API, projectId: 'proj_1', projectName: '', email: '' }
const P = '/api/v2/projects/proj_1/work-items'

let home: string
let queueFile: string
let sent: Array<{ method: string; url: string; body: unknown }>
let status: (method: string, url: string) => number
let stderr: string[]
let stdout: string[]

const entry = (method: string, p: string, body: unknown, n: number) => ({
  method, path: p, body, timestamp: `2026-01-01T00:00:0${n}Z`,
})
const create = (n: number) => entry('POST', P, { type: 'TASK', title: `T${n}` }, n)
const docPut = (n: number) => entry('PUT', `${P}/wi_${n}/documents/prd.md`, { content: `doc ${n}`, contentType: 'text/markdown' }, n)
const docDelete = () => entry('DELETE', `${P}/wi_9/documents/old.md`, undefined, 8)

function writeQueue(entries: unknown[]) {
  fs.mkdirSync(path.dirname(queueFile), { recursive: true })
  fs.writeFileSync(queueFile, JSON.stringify(entries, null, 2), 'utf8')
}
const readQueue = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')) as Array<Record<string, unknown>>

async function replay() {
  const { replayQueuedMcpCalls } = await import('../mcp/queue.js')
  await replayQueuedMcpCalls(() => config)
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-replay-home-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  queueFile = path.join(home, '.conductor', 'sync-queue.json')
  sent = []
  stderr = []
  stdout = []
  status = () => 200
  vi.spyOn(process.stderr, 'write').mockImplementation(((s: string) => { stderr.push(String(s)); return true }) as never)
  vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { stdout.push(String(s)); return true }) as never)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = init?.method ?? 'GET'
    sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const s = status(method, url)
    return new Response(s === 200 ? '{}' : 'nope', { status: s })
  }))
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('replay of queued MCP calls at start', () => {
  it('sends queued calls in order and empties the queue, with no daemon [TP-46]', async () => {
    writeQueue([create(1), entry('PATCH', `${P}/wi_5`, { title: 'x' }, 2), entry('PATCH', `${P}/wi_5`, { status: 'DONE' }, 3)])

    await replay()

    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      `POST ${API}${P}`, `PATCH ${API}${P}/wi_5`, `PATCH ${API}${P}/wi_5`,
    ])
    expect(sent[0].body).toEqual({ type: 'TASK', title: 'T1' })
    expect(fs.existsSync(queueFile)).toBe(false)
    expect(stdout).toEqual([])
  })

  it('never sends or removes a queued document write; they stay byte-for-byte [TP-46]', async () => {
    const docs = [docPut(1), docDelete(), entry('PUT', `${P}/wi_2/tasks`, { tasks: [] }, 4)]
    writeQueue([docPut(1), create(2), docDelete(), entry('PUT', `${P}/wi_2/tasks`, { tasks: [] }, 4), create(3)])

    await replay()

    expect(sent.map((s) => s.url)).toEqual([`${API}${P}`, `${API}${P}`])
    expect(sent.some((s) => s.url.includes('/documents') || s.url.includes('/tasks'))).toBe(false)
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(JSON.stringify(docs, null, 2))
    expect(stdout).toEqual([])
  })

  it('removes a 4xx call with one stderr line; keeps a 5xx call with its attempt counted', async () => {
    status = (_m, url) => (url.endsWith('/wi_gone') ? 404 : url.endsWith('/wi_down') ? 503 : 200)
    writeQueue([
      entry('PATCH', `${P}/wi_gone`, { title: 'a' }, 1),
      entry('PATCH', `${P}/wi_down`, { title: 'b' }, 2),
      create(3),
    ])

    await replay()

    const left = readQueue()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ path: `${P}/wi_down`, attempts: 1, body: { title: 'b' } })
    expect(stderr.filter((l) => l.includes('Dropping PATCH') && l.includes('wi_gone'))).toHaveLength(1)
    expect(stdout).toEqual([])
  })

  it('keeps every call when the network is down, and drops one only after 5 failed attempts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    writeQueue([{ ...create(1), attempts: 4 }, create(2)])

    await replay()

    const left = readQueue()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ body: { title: 'T2' }, attempts: 1 })
  })

  it('an update queued after an offline create (local_ id) is dropped on 404 and the create still lands', async () => {
    status = (_m, url) => (url.includes('local_') ? 404 : 200)
    writeQueue([create(1), entry('PATCH', `${P}/local_1700000000000`, { title: 'x' }, 2)])

    await replay()

    expect(sent).toHaveLength(2)
    expect(fs.existsSync(queueFile)).toBe(false)
  })

  it('does nothing and creates nothing when there is no queue file', async () => {
    await replay()

    expect(sent).toEqual([])
    expect(fs.existsSync(path.join(home, '.conductor'))).toBe(false)
  })

  it('does nothing for an empty queue file', async () => {
    fs.mkdirSync(path.dirname(queueFile), { recursive: true })
    fs.writeFileSync(queueFile, '', 'utf8')

    await replay()

    expect(sent).toEqual([])
    expect(fs.readFileSync(queueFile, 'utf8')).toBe('')
  })

  it('leaves a corrupt queue file alone with one stderr line', async () => {
    fs.mkdirSync(path.dirname(queueFile), { recursive: true })
    fs.writeFileSync(queueFile, '{"not": "an array"', 'utf8')

    await replay()

    expect(sent).toEqual([])
    expect(fs.readFileSync(queueFile, 'utf8')).toBe('{"not": "an array"')
    expect(stderr).toHaveLength(1)
    expect(stdout).toEqual([])
  })

  it('never throws when config is unavailable', async () => {
    writeQueue([create(1)])
    const { replayQueuedMcpCalls } = await import('../mcp/queue.js')

    await expect(replayQueuedMcpCalls(() => { throw new Error('Config not found') })).resolves.toBeUndefined()

    expect(readQueue()).toHaveLength(1)
  })

  it('keeps calls appended while the replay was running', async () => {
    const { queueChange } = await import('../mcp/queue.js')
    writeQueue([create(1)])
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ method: init.method ?? 'GET', url, body: undefined })
      queueChange(create(2))
      return new Response('{}', { status: 200 })
    }))

    await replay()

    // queueChange now marks the calls it queues as MCP's (source), which is how the document upgrade tells them from the old watcher's pushes.
    expect(readQueue()).toEqual([{ ...create(2), source: 'mcp', id: expect.any(String) }])
  })
})

describe('two replayers over one queue', () => {
  it('send each entry once when two replays run at the same time', async () => {
    writeQueue([create(1), create(2), create(3)])
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ method: init.method ?? 'GET', url, body: JSON.parse(String(init.body)) })
      await gate
      return new Response('{}', { status: 200 })
    }))

    const first = replay()
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0))
    const second = replay()
    await second
    release()
    await first

    expect(sent.map((s) => (s.body as { title: string }).title)).toEqual(['T1', 'T2', 'T3'])
    expect(fs.existsSync(queueFile)).toBe(false)
    expect(fs.existsSync(`${queueFile}.lock`)).toBe(false)
  })

  it('a replay started after another finished (stale snapshot) sends nothing', async () => {
    writeQueue([create(1)])
    await replay()
    expect(sent).toHaveLength(1)

    await replay()

    expect(sent).toHaveLength(1)
  })

  it('takes over a stale lock left by a dead replayer', async () => {
    writeQueue([create(1)])
    const lock = `${queueFile}.lock`
    fs.writeFileSync(lock, '')
    const old = new Date(Date.now() - 10 * 60_000)
    fs.utimesSync(lock, old, old)

    await replay()

    expect(sent).toHaveLength(1)
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('leaves the queue alone while a fresh lock is held', async () => {
    writeQueue([create(1)])
    fs.writeFileSync(`${queueFile}.lock`, '')

    await replay()

    expect(sent).toEqual([])
    expect(readQueue()).toHaveLength(1)
  })
})

describe('which rejections the MCP replay keeps', () => {
  it.each([[404], [400], [409], [422]])('drops a %i with one stderr line', async (code) => {
    status = () => code
    writeQueue([create(1)])

    await replay()

    expect(fs.existsSync(queueFile)).toBe(false)
    expect(stderr.filter((l) => l.includes('Dropping POST'))).toHaveLength(1)
  })

  it.each([[408], [429], [500]])('keeps a %i and counts the attempt', async (code) => {
    status = () => code
    writeQueue([create(1), create(2)])

    await replay()

    expect(readQueue().map((e) => e['attempts'])).toEqual([1, 1])
    expect(sent).toHaveLength(2)
  })

  it('abandons a kept status only after 5 attempts', async () => {
    status = () => 429
    writeQueue([{ ...create(1), attempts: 4 }])

    await replay()

    expect(fs.existsSync(queueFile)).toBe(false)
    expect(stderr.some((l) => l.includes('Abandoning'))).toBe(true)
  })

  it.each([[401], [403]])('on %i keeps the entry, stops after the first, and says calls wait on a valid login', async (code) => {
    status = () => code
    writeQueue([create(1), create(2), create(3)])

    await replay()

    expect(sent).toHaveLength(1)
    const left = readQueue()
    expect(left).toHaveLength(3)
    expect(left.map((e) => e['attempts'])).toEqual([1, undefined, undefined])
    expect(stderr.filter((l) => l.includes('waiting on a valid login'))).toHaveLength(1)
    expect(stdout).toEqual([])
  })
})

describe('path hardening', () => {
  it('never sends an entry whose path is not an /api/vN/ path (COND-136: it stays for the upgrade step to file under unsent/, no longer dropped)', async () => {
    writeQueue([entry('POST', '@evil.example/x', { a: 1 }, 1), create(2)])

    await replay()

    expect(sent.map((s) => s.url)).toEqual([`${API}${P}`])
    expect(readQueue().map((e) => e['path'])).toEqual(['@evil.example/x'])
  })
})

describe('lock ownership', () => {
  it('a replayer whose lock is replaced mid-run sends nothing further and does not write the queue', async () => {
    writeQueue([create(1), create(2), create(3)])
    const before = fs.readFileSync(queueFile, 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ method: init.method ?? 'GET', url, body: undefined })
      fs.writeFileSync(`${queueFile}.lock`, 'someone-elses-token')
      return new Response('{}', { status: 200 })
    }))

    await replay()

    expect(sent).toHaveLength(1)
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before)
    expect(fs.readFileSync(`${queueFile}.lock`, 'utf8')).toBe('someone-elses-token')
    expect(stderr.some((l) => l.includes('taken over'))).toBe(true)
  })

  it('does not release a lock it no longer owns', async () => {
    writeQueue([create(1)])
    vi.stubGlobal('fetch', vi.fn(async () => {
      fs.writeFileSync(`${queueFile}.lock`, 'other')
      return new Response('{}', { status: 200 })
    }))

    await replay()

    expect(fs.existsSync(`${queueFile}.lock`)).toBe(true)
  })

  it('two takeovers of one stale lock leave one winner', async () => {
    writeQueue([create(1), create(2)])
    const lock = `${queueFile}.lock`
    fs.writeFileSync(lock, 'dead')
    const old = new Date(Date.now() - 10 * 60_000)
    fs.utimesSync(lock, old, old)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ method: init.method ?? 'GET', url, body: JSON.parse(String(init.body)) })
      await gate
      return new Response('{}', { status: 200 })
    }))

    const a = replay()
    const b = replay()
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0))
    release()
    await Promise.all([a, b])

    expect(sent.map((s) => (s.body as { title: string }).title)).toEqual(['T1', 'T2'])
    expect(fs.existsSync(queueFile)).toBe(false)
  })
})

describe('entries are settled by id, not by method + path + timestamp', () => {
  it('two queued calls with the same key settle independently (one sent, one failed stays)', async () => {
    let n = 0
    status = () => (++n === 1 ? 200 : 503)
    const a = { ...create(1), id: 'id-a' }
    const b = { ...create(1), id: 'id-b' } // same method, path and timestamp
    writeQueue([a, b])

    await replay()

    const left = readQueue()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ id: 'id-b', attempts: 1 })
  })

  it('an entry queued by an older CLI (no id) is still settled by the old key', async () => {
    writeQueue([create(1), create(2)])
    status = (_m, url) => (url.endsWith(P) ? 200 : 503)

    await replay()

    expect(fs.existsSync(queueFile)).toBe(false)
  })

  it('queueChange gives each queued call its own id', async () => {
    const { queueChange } = await import('../mcp/queue.js')
    queueChange(create(1))
    queueChange(create(1))
    const ids = readQueue().map((e) => e.id)
    expect(ids.every((i) => typeof i === 'string' && i.length > 0)).toBe(true)
    expect(new Set(ids).size).toBe(2)
  })
})
