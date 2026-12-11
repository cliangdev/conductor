import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/**
 * TP-48 (COND-131), real filesystem: re-running `conductor init` in a repo that still has local
 * `.conductor/issues` files from before the upgrade leaves them exactly as they are, and says nothing about
 * syncing them. Temp HOME and repo; the API, config store and daemon start are stubbed.
 */

vi.mock('../lib/config.js', () => ({ readConfig: vi.fn(), writeConfig: vi.fn() }))
vi.mock('../lib/api.js', () => ({
  apiGet: vi.fn().mockResolvedValue({ id: 'proj_1', name: 'One' }),
  apiPost: vi.fn(),
  ApiError: class extends Error {},
}))
const spawn = vi.fn()
vi.mock('child_process', async (importOriginal) => ({ ...(await importOriginal<typeof import('child_process')>()), spawn }))

let home: string
let repo: string

const snapshot = (dir: string): Record<string, { content: string; mtimeMs: number }> => {
  const out: Record<string, { content: string; mtimeMs: number }> = {}
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[path.relative(dir, p)] = { content: fs.readFileSync(p).toString('base64'), mtimeMs: fs.statSync(p).mtimeMs }
    }
  }
  walk(dir)
  return out
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-init-home-'))
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-init-repo-')))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200, ok: true }))
  vi.spyOn(process, 'cwd').mockReturnValue(repo)
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(repo, { recursive: true, force: true })
})

async function runInit(): Promise<string> {
  const { readConfig } = await import('../lib/config.js')
  vi.mocked(readConfig).mockReturnValue({
    apiKey: 'k', projectId: 'proj_1', projectName: 'One', email: 'a@b.c', apiUrl: 'http://localhost:8080',
  } as never)
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never)
  const { Command } = await import('commander')
  const { registerInit } = await import('../commands/init.js')
  const program = new Command()
  program.exitOverride()
  registerInit(program)
  await program.parseAsync(['node', 'conductor', 'init', '--project-id', 'proj_1'])
  return log.mock.calls.flat().join('\n')
}

describe('conductor init in a repo that already has .conductor/issues files', () => {
  it('leaves every file byte for byte (and mtime) as it was, and makes no daemon or sync claim', async () => {
    const dir = path.join(repo, '.conductor', 'issues', 'iss_1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'prd.html'), '<h1>local only</h1>\n')
    fs.writeFileSync(path.join(dir, 'tasks.json'), '{"tasks":[]}')
    const before = snapshot(path.join(repo, '.conductor', 'issues'))

    const output = await runInit()

    expect(snapshot(path.join(repo, '.conductor', 'issues'))).toEqual(before)
    expect(output).not.toMatch(/daemon|sync|watching/i)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('creates no .conductor/issues in a fresh repo and none under the home folder', async () => {
    await runInit()
    expect(fs.existsSync(path.join(repo, '.conductor', 'issues'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.conductor', 'proj_1', 'issues'))).toBe(false)
    expect(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8')).toContain('.conductor/')
    expect(spawn).not.toHaveBeenCalled()
  })
})
