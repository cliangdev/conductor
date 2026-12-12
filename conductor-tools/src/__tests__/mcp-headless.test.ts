import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/**
 * Headless MCP (workflow containers): only CONDUCTOR_API_URL / CONDUCTOR_API_KEY / CONDUCTOR_PROJECT_ID in
 * the environment, a HOME with no ~/.conductor, no linked repo. Real config loader and real tool handlers;
 * only `fetch` is stubbed.
 */

const API = 'https://api.headless.test'
const PROJECT = 'proj_env'

let home: string
let cwd: string
let calls: Array<{ method: string; url: string; body: unknown }>
let respond: (method: string, url: string) => { status: number; body?: unknown }

function listTree(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort()
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-headless-home-'))
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-headless-cwd-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CONDUCTOR_API_URL', API)
  vi.stubEnv('CONDUCTOR_API_KEY', 'key-env')
  vi.stubEnv('CONDUCTOR_PROJECT_ID', PROJECT)
  vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  calls = []
  respond = () => ({ status: 200, body: {} })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const r = respond(method, url)
    return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status })
  }))
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(cwd, { recursive: true, force: true })
})

async function loadConfig() {
  const { getConfig } = await import('../mcp/config.js')
  return getConfig()
}

describe('env-only config (no config file, no linked repo)', () => {
  it('create_work_item succeeds and writes nothing locally [TP-44]', async () => {
    respond = () => ({ status: 201, body: { id: 'wi_1', displayId: 'COND-1', status: 'DRAFT' } })
    const { createWorkItem } = await import('../mcp/tools/issues.js')

    const result = await createWorkItem({ type: 'TASK', title: 'Headless', workflow: 'ENGINEERING' }, await loadConfig())

    expect(result).toMatchObject({ issueId: 'wi_1', displayId: 'COND-1', status: 'DRAFT' })
    expect(result).not.toHaveProperty('error')
    expect(result).not.toHaveProperty('warning')
    expect(calls).toEqual([
      { method: 'POST', url: `${API}/api/v2/projects/${PROJECT}/work-items`, body: expect.objectContaining({ type: 'TASK', title: 'Headless' }) },
    ])
    expect(listTree(home)).toEqual([])
    expect(listTree(cwd)).toEqual([])
  })

  const tools: Array<{ name: string; run: (c: Record<string, unknown>) => Promise<unknown>; method: string; url: string; reply: unknown; expected: unknown }> = [
    {
      name: 'create_work_item',
      method: 'POST',
      url: `${API}/api/v2/projects/${PROJECT}/work-items`,
      reply: { id: 'wi_2', status: 'DRAFT' },
      expected: { issueId: 'wi_2', status: 'DRAFT' },
      run: async (c) => (await import('../mcp/tools/issues.js')).createWorkItem({ type: 'TASK', title: 'T', workflow: 'ENGINEERING' }, c as never),
    },
    {
      name: 'update_work_item',
      method: 'PATCH',
      url: `${API}/api/v2/projects/${PROJECT}/work-items/wi_2`,
      reply: { id: 'wi_2' },
      expected: { issueId: 'wi_2' },
      run: async (c) => (await import('../mcp/tools/issues.js')).updateWorkItem({ issueId: 'wi_2', title: 'New' }, c as never),
    },
    {
      name: 'set_work_item_status',
      method: 'PATCH',
      url: `${API}/api/v2/projects/${PROJECT}/work-items/wi_2`,
      reply: { id: 'wi_2' },
      expected: { issueId: 'wi_2', status: 'DONE' },
      run: async (c) => (await import('../mcp/tools/issues.js')).setWorkItemStatus({ issueId: 'wi_2', status: 'DONE' }, c as never),
    },
    {
      name: 'get_work_item',
      method: 'GET',
      url: `${API}/api/v2/projects/${PROJECT}/work-items/wi_2`,
      reply: { id: 'wi_2', title: 'T' },
      expected: { id: 'wi_2' },
      run: async (c) => (await import('../mcp/tools/issues.js')).getWorkItem({ issueId: 'wi_2' }, c as never),
    },
    {
      name: 'delete_document',
      method: 'DELETE',
      url: `${API}/api/v2/projects/${PROJECT}/work-items/wi_2/documents/doc_9`,
      reply: undefined,
      expected: { success: true },
      run: async (c) => (await import('../mcp/tools/documents/delete.js')).deleteDocument({ issueId: 'wi_2', documentId: 'doc_9' }, c as never),
    },
  ]

  it.each(tools)('$name works with env-only config and leaves HOME and cwd empty', async (t) => {
    respond = () => (t.reply === undefined ? { status: 204 } : { status: 200, body: t.reply })
    const config = await loadConfig()

    const result = await t.run(config as unknown as Record<string, unknown>)

    expect(result).toMatchObject(t.expected as object)
    expect(result).not.toHaveProperty('error')
    // get_work_item also reads the item's criteria; every other tool makes exactly one request.
    expect(calls[0]).toMatchObject({ method: t.method, url: t.url })
    expect(listTree(home)).toEqual([])
    expect(listTree(cwd)).toEqual([])
  })

  it('scaffold_document creates the document in Conductor and says to use write_document [TP-45]', async () => {
    respond = (method) =>
      method === 'GET' ? { status: 404, body: { title: 'Not found' } } : { status: 201, body: { id: 'doc_new', contentHash: 'h' } }
    const { scaffoldDocument } = await import('../mcp/tools/documents/scaffold.js')

    const result = await scaffoldDocument({ issueId: 'wi_3', filename: 'prd.html' }, await loadConfig())

    const docs = `${API}/api/v2/projects/${PROJECT}/work-items/wi_3/documents`
    expect(calls).toEqual([
      { method: 'GET', url: `${docs}/by-filename/prd.html`, body: undefined },
      { method: 'PUT', url: `${docs}/prd.html`, body: { content: '', contentType: 'text/html' } },
    ])
    expect(result['documentId']).toBe('doc_new')
    expect(result['contentHash']).toBe('h')
    expect(result['message']).toContain('write_document')
    expect(result['message']).toContain('baseContentHash')
    for (const field of ['localPath', 'absolutePath']) expect(result).not.toHaveProperty(field)
    expect(listTree(home)).toEqual([])
    expect(listTree(cwd)).toEqual([])
  })

  it('scaffold_document on an existing document does not write it [TP-45]', async () => {
    respond = () => ({ status: 200, body: { id: 'doc_old', content: 'keep me', contentHash: 'h_old' } })
    const { scaffoldDocument } = await import('../mcp/tools/documents/scaffold.js')

    const result = await scaffoldDocument({ issueId: 'wi_3', filename: 'prd.html' }, await loadConfig())

    expect(result).toMatchObject({ alreadyExists: true, documentId: 'doc_old', contentHash: 'h_old' })
    expect(result['message']).toMatch(/read_document/)
    expect(result['message']).toMatch(/baseContentHash/)
    expect(result).not.toHaveProperty('content')
    expect(calls.map((c) => c.method)).toEqual(['GET'])
  })

  it('an offline create_work_item says its local_ id is a placeholder until the queue syncs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const { createWorkItem } = await import('../mcp/tools/issues.js')

    const result = await createWorkItem({ type: 'TASK', title: 'Offline', workflow: 'ENGINEERING' }, await loadConfig())

    expect(String(result['issueId'])).toMatch(/^local_/)
    expect(String(result['warning'])).toMatch(/queued/)
    expect(String(result['warning'])).toMatch(/placeholder/)
    expect(String(result['warning'])).toMatch(/until the queue has synced/)
    const queue = JSON.parse(fs.readFileSync(path.join(home, '.conductor', 'sync-queue.json'), 'utf8'))
    expect(queue).toHaveLength(1)
  })
})
