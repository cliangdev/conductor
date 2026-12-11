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
import { apiPutWithStatus } from '../mcp/api.js'
import type { Config } from '../mcp/config.js'

/** COND-136 / TP-132: write_document never uploads a credentials or secrets file. Fake files in a temp dir only. */

const mockedPut = vi.mocked(apiPutWithStatus)
const mockedRead = vi.mocked(fs.readFileSync)
const issueId = 'iss_1'

let tmp: string
let repo: string
let config: Config

const put = (rel: string, body = 'FAKE-SECRET') => {
  const file = path.join(repo, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
const readsOf = (needle: string) => mockedRead.mock.calls.filter((c) => String(c[0]).includes(needle))

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-secrets-')))
  repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  config = { apiKey: 'k', projectId: 'proj_test', projectName: 'T', email: 'u@x.test', apiUrl: 'http://localhost', localPath: repo }
  mockedPut.mockReset()
  mockedPut.mockResolvedValue({ data: { id: 'doc_1', contentHash: 'abc' }, status: 201 })
  mockedRead.mockClear()
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const refused = [
  '.env', '.ENV', 'config/.env.production', 'prod.env', '.npmrc', '.netrc', '.pypirc', '.git-credentials',
  'id_rsa', 'id_rsa.pub', 'id_ed25519', 'id_ecdsa', 'certs/x.pem', 'certs/X.PEM', 'tls/server.key', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore',
  'credentials.json', 'credentials-prod.json', 'service-account.json', 'service-account-ci.json', 'my-secret.json', 'SECRETS.JSON',
  'terraform.tfstate', 'terraform.tfstate.backup.tfstate', 'terraform.tfvars',
  '.git/config', '.GIT/config', '.ssh/known_hosts', '.aws/credentials', '.gnupg/pubring.kbx', '.kube/config', '.docker/config.json',
  '.conductor/unsent/iss_1/prd.md', '.conductor/unsent/.gitignore', 'sub/.ssh/notes.md',
]

describe('write_document path: credentials and secrets files', () => {
  it.each(refused)('TP-132 refuses %s without reading it or calling the API', async (rel) => {
    put(rel)
    const err = await writeDocument({ issueId, filename: 'prd.md', path: rel }, config).catch((e) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain(`path refused: ${rel}`)
    expect((err as Error).message).toContain('looks like a credentials or secrets file, so write_document will not upload it. Pass `content` with the text you want stored instead.')
    expect((err as Error).message).not.toContain('FAKE-SECRET')
    expect(readsOf(path.basename(rel))).toHaveLength(0)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('TP-132 refuses a symlink notes.md that points at .env', async () => {
    put('.env')
    fs.symlinkSync(path.join(repo, '.env'), path.join(repo, 'notes.md'))
    await expect(writeDocument({ issueId, filename: 'prd.md', path: 'notes.md' }, config)).rejects.toThrow(/looks like a credentials or secrets file/)
    expect(readsOf('.env')).toHaveLength(0)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('TP-132 refuses a file reached through a symlinked directory that points at .ssh', async () => {
    put('.ssh/config')
    fs.symlinkSync(path.join(repo, '.ssh'), path.join(repo, 'docs'))
    await expect(writeDocument({ issueId, filename: 'prd.md', path: 'docs/config' }, config)).rejects.toThrow(/looks like a credentials or secrets file/)
    expect(mockedPut).not.toHaveBeenCalled()
  })

  it('TP-132 refuses an absolute path to a secrets file inside the repo', async () => {
    put('.env')
    await expect(writeDocument({ issueId, filename: 'prd.md', path: path.join(repo, '.env') }, config)).rejects.toThrow(/credentials or secrets/)
  })

  it.each([
    'docs/prd.html', 'environment.md', 'keyboard.md', 'monkey.md', 'secretary.md', 'secrets.md', 'notes.json', 'credentials.md',
    'envfile.txt', 'my.environment', 'key.md', 'gitignore.md', 'docs/git/notes.md', 'service-account.md', 'terraform.md', 'pem.md',
  ])('TP-132 still uploads the ordinary file %s', async (rel) => {
    put(rel, 'ordinary text')
    await writeDocument({ issueId, filename: 'prd.md', path: rel }, config)
    expect(mockedPut.mock.calls[0]![1]).toMatchObject({ content: 'ordinary text' })
  })
})
