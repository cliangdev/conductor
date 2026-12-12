import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) }
})

vi.mock('../mcp/api.js', () => ({
  apiPutWithStatus: vi.fn(),
  apiPut: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
}))

import { writeDocument } from '../mcp/tools/documents/write.js'
import { DOCUMENT_HANDLERS, DOCUMENT_TOOLS, findDocumentHandler } from '../mcp/tools/documents/index.js'
import { apiPutWithStatus } from '../mcp/api.js'
import { getAssetSrcDir, installPluginAssets } from '../lib/plugin-assets.js'
import { createHash } from 'crypto'
import type { Config } from '../mcp/config.js'

const mockedPut = vi.mocked(apiPutWithStatus)
const mockedRead = vi.mocked(fs.readFileSync)
const issueId = 'iss_1'
const url = `/api/v2/projects/proj_test/work-items/${issueId}/documents/prd.md`

let tmp: string
let repo: string
let outside: string
let config: Config

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-write-doc-')))
  repo = path.join(tmp, 'repo')
  outside = path.join(tmp, 'outside')
  fs.mkdirSync(repo)
  fs.mkdirSync(outside)
  config = { apiKey: 'k', projectId: 'proj_test', projectName: 'T', email: 'u@x.test', apiUrl: 'http://localhost', localPath: repo }
  mockedPut.mockReset()
  mockedPut.mockResolvedValue({ data: { id: 'doc_1', contentHash: 'abc' }, status: 201 })
  mockedRead.mockClear()
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const readCallsFor = (p: string) => mockedRead.mock.calls.filter((c) => String(c[0]).includes(p))

describe('write_document', () => {
  it('TP-37 creates a new document without a base hash', async () => {
    const result = await writeDocument({ issueId, filename: 'prd.md', content: '# Hi' }, config)
    expect(mockedPut).toHaveBeenCalledWith(url, { content: '# Hi', contentType: 'text/markdown' }, config)
    expect(result).toEqual({ documentId: 'doc_1', contentHash: 'abc', created: true })
  })

  it('reports created:false on an overwrite and passes baseContentHash through', async () => {
    mockedPut.mockResolvedValue({ data: { id: 'doc_1', contentHash: 'def' }, status: 200 })
    const result = await writeDocument({ issueId, filename: 'prd.md', content: 'x', baseContentHash: 'abc' }, config)
    expect(mockedPut.mock.calls[0]![1]).toMatchObject({ baseContentHash: 'abc' })
    expect(result).toEqual({ documentId: 'doc_1', contentHash: 'def', created: false })
  })

  it('still turns a 409 into the clear re-read error', async () => {
    mockedPut.mockRejectedValue(Object.assign(new Error('conflict'), { status: 409, currentContentHash: 'c'.repeat(64) }))
    await expect(writeDocument({ issueId, filename: 'prd.md', content: 'x', baseContentHash: 'old' }, config)).rejects.toThrow(/read it again/)
  })

  it('turns a 428 into a message that says the document changed hands and to read it first', async () => {
    mockedPut.mockRejectedValue(Object.assign(new Error('precondition required'), { status: 428 }))
    const failure = writeDocument({ issueId, filename: 'prd.md', content: 'x' }, config)
    await expect(failure).rejects.toThrow(/changed hands/)
    await expect(failure).rejects.toThrow(/read_document/)
    await expect(failure).rejects.toThrow(/baseContentHash/)
  })

  it('TP-38 uploads the bytes of a path inside the repo (relative to the repo root) and writes no local mirror', async () => {
    fs.writeFileSync(path.join(repo, 'spec.md'), 'file bytes')
    await writeDocument({ issueId, filename: 'prd.md', path: 'spec.md' }, config)
    expect(mockedPut.mock.calls[0]![1]).toEqual({ content: 'file bytes', contentType: 'text/markdown' })
    expect(fs.existsSync(path.join(repo, '.conductor'))).toBe(false)
  })

  it('accepts an absolute path inside the repo', async () => {
    fs.writeFileSync(path.join(repo, 'a.md'), 'abs')
    await writeDocument({ issueId, filename: 'prd.md', path: path.join(repo, 'a.md') + '' }, config)
    expect(mockedPut.mock.calls[0]![1]).toMatchObject({ content: 'abs' })
  })

  it('refuses a non-UTF-8 file (PNG header) with no request', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00])
    fs.writeFileSync(path.join(repo, 'logo.png'), png)
    await expect(writeDocument({ issueId, filename: 'logo.png', path: 'logo.png' }, config)).rejects.toThrow(
      /not a UTF-8 text file; binary uploads are not supported by write_document/
    )
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('uploads multi-byte UTF-8 (non-ASCII and emoji) unchanged', async () => {
    const text = 'Héllo wörld — 日本語 🚀\n'
    fs.writeFileSync(path.join(repo, 'u.md'), text, 'utf8')
    await writeDocument({ issueId, filename: 'prd.md', path: 'u.md' }, config)
    expect(mockedPut.mock.calls[0]![1]).toMatchObject({ content: text })
  })

  it('keeps a UTF-8 byte-order mark so the saved content equals the file bytes', async () => {
    fs.writeFileSync(path.join(repo, 'bom.md'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi')]))
    await writeDocument({ issueId, filename: 'prd.md', path: 'bom.md' }, config)
    expect((mockedPut.mock.calls[0]![1] as { content: string }).content).toBe('\uFEFFhi')
  })

  it('TP-39 refuses ~/.ssh/id_rsa before reading, with no request', async () => {
    await expect(writeDocument({ issueId, filename: 'prd.md', path: '~/.ssh/id_rsa' }, config)).rejects.toThrow(/path refused.*inside the linked repo/)
    expect(readCallsFor('id_rsa')).toHaveLength(0)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it.each([
    ['dot-dot escape', () => '../outside/secret.txt'],
    ['absolute outside', () => path.join(outside, 'secret.txt')],
    ['sibling dir sharing the repo prefix', () => path.join(tmp, 'repo-evil', 'secret.txt')],
  ])('refuses %s before reading', async (_n, make) => {
    fs.mkdirSync(path.join(tmp, 'repo-evil'), { recursive: true })
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOPSECRET')
    fs.writeFileSync(path.join(tmp, 'repo-evil', 'secret.txt'), 'TOPSECRET')
    const err = await writeDocument({ issueId, filename: 'prd.md', path: make() }, config).catch((e) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain('TOPSECRET')
    expect(readCallsFor('secret.txt')).toHaveLength(0)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('accepts a root configured with a trailing slash', async () => {
    fs.writeFileSync(path.join(repo, 'a.md'), 'ok')
    await writeDocument({ issueId, filename: 'prd.md', path: 'a.md' }, { ...config, localPath: repo + '/' })
    expect(mockedPut.mock.calls[0]![1]).toMatchObject({ content: 'ok' })
  })

  it('TP-81 refuses a symlink inside the repo that points outside, and a symlinked directory', async () => {
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOPSECRET')
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'link.md'))
    fs.symlinkSync(outside, path.join(repo, 'linkdir'))
    for (const p of ['link.md', 'linkdir/secret.txt']) {
      await expect(writeDocument({ issueId, filename: 'prd.md', path: p }, config)).rejects.toThrow(/path refused/)
    }
    expect(readCallsFor('secret.txt')).toHaveLength(0)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('refuses a directory and a missing file', async () => {
    fs.mkdirSync(path.join(repo, 'dir'))
    await expect(writeDocument({ issueId, filename: 'prd.md', path: 'dir' }, config)).rejects.toThrow(/regular file/)
    await expect(writeDocument({ issueId, filename: 'prd.md', path: 'nope.md' }, config)).rejects.toThrow(/path refused/)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('refuses a file larger than the cap without reading it', async () => {
    const big = path.join(repo, 'big.md')
    fs.closeSync(fs.openSync(big, 'w'))
    fs.truncateSync(big, 10 * 1024 * 1024 + 1)
    await expect(writeDocument({ issueId, filename: 'prd.md', path: 'big.md' }, config)).rejects.toThrow(/larger than/)
    expect(readCallsFor('big.md')).toHaveLength(0)
  })

  it('TP-40 with no linked repo, accepts only paths inside the installed assets', async () => {
    const noRepo: Config = { ...config, localPath: undefined, projects: undefined }
    const assets = getAssetSrcDir()
    const asset = fs.readdirSync(assets, { recursive: true, withFileTypes: true }).find((e) => e.isFile())!
    const assetPath = path.join(asset.parentPath, asset.name)
    await writeDocument({ issueId, filename: 'prd.md', path: assetPath }, noRepo)
    expect(mockedPut).toHaveBeenCalledTimes(1)

    mockedPut.mockClear()
    mockedRead.mockClear()
    fs.writeFileSync(path.join(repo, 'a.md'), 'repo file')
    await expect(writeDocument({ issueId, filename: 'prd.md', path: path.join(repo, 'a.md') }, noRepo)).rejects.toThrow(/installed Conductor assets/)
    expect(readCallsFor('a.md')).toHaveLength(0)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('with a linked repo, the assets are not an allowed root', async () => {
    const assets = getAssetSrcDir()
    const asset = fs.readdirSync(assets, { recursive: true, withFileTypes: true }).find((e) => e.isFile())!
    await expect(writeDocument({ issueId, filename: 'prd.md', path: path.join(asset.parentPath, asset.name) }, config)).rejects.toThrow(/path refused/)
  })

  it('rejects both content and path, and neither', async () => {
    fs.writeFileSync(path.join(repo, 'a.md'), 'x')
    await expect(writeDocument({ issueId, filename: 'prd.md', content: 'x', path: 'a.md' }, config)).rejects.toThrow(/exactly one/)
    await expect(writeDocument({ issueId, filename: 'prd.md' }, config)).rejects.toThrow(/exactly one/)
    expect(mockedPut).not.toHaveBeenCalled()
  })
})

describe('document tool dispatch', () => {
  it('finds registered tools', () => {
    for (const t of DOCUMENT_TOOLS) expect(findDocumentHandler(t.name)).toBe(DOCUMENT_HANDLERS[t.name])
  })
  it('does not treat Object.prototype members as tools', () => {
    for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(findDocumentHandler(name)).toBeUndefined()
    }
  })
})

describe('TP-65 the PRD template saved from its installed path', () => {
  const shipped = path.join(getAssetSrcDir(), 'skills', 'conductor-prd', 'template.html')
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

  it('a project install inside the linked repo is saved byte-for-byte as HTML', async () => {
    installPluginAssets(path.join(repo, '.claude'), getAssetSrcDir())
    const installed = path.join(repo, '.claude', 'skills', 'conductor-prd', 'template.html')
    await writeDocument({ issueId, filename: 'prd.html', path: installed }, config)
    const body = mockedPut.mock.calls[0]![1] as { content: string; contentType: string; baseContentHash?: string }
    const original = fs.readFileSync(shipped, 'utf8')
    expect(body.content).toBe(original)
    expect(sha(body.content)).toBe(sha(original))
    expect(body.contentType).toBe('text/html')
    expect(body.baseContentHash).toBeUndefined()
    expect(mockedPut.mock.calls[0]![0]).toBe(`/api/v2/projects/proj_test/work-items/${issueId}/documents/prd.html`)
  })

  it('a user-level install outside the repo is refused, and its text passed as content is saved verbatim', async () => {
    const home = path.join(tmp, 'home', '.claude')
    installPluginAssets(home, getAssetSrcDir())
    const installed = path.join(home, 'skills', 'conductor-prd', 'template.html')
    await expect(writeDocument({ issueId, filename: 'prd.html', path: installed }, config)).rejects.toThrow(
      /path refused: the path is outside the allowed directory\. write_document can only upload a regular file inside the linked repo/
    )
    expect(mockedPut).not.toHaveBeenCalled()
    const text = fs.readFileSync(installed, 'utf8')
    await writeDocument({ issueId, filename: 'prd.html', content: text }, config)
    const body = mockedPut.mock.calls[0]![1] as { content: string; contentType: string }
    expect(sha(body.content)).toBe(sha(fs.readFileSync(shipped, 'utf8')))
    expect(body.contentType).toBe('text/html')
  })

  it('the template is far below the upload cap and the 150,000-character whole-read cap', () => {
    const text = fs.readFileSync(shipped, 'utf8')
    expect(Buffer.byteLength(text)).toBeLessThan(30_000)
  })
})
