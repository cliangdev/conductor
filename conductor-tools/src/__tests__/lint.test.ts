import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Command } from 'commander'

const mockReadConfig = vi.fn()
const tmpDirs: string[] = []

vi.mock('../lib/config.js', () => ({
  readConfig: mockReadConfig,
  CONFIG_PATH: '/mock/home/.conductor/config.json',
}))


const ISSUE_ID = 'COND-60'
const WORK_ITEM_ID = '11111111-2222-3333-4444-555555555555'
const BASE = 'http://localhost:8080/api/v2/projects/proj_123/work-items'

const CLEAN_V2_PRD = `---
issueId: abc-123
schemaVersion: 2
---

# Title

## Problem

Some problem.

## Glossary

- **Foo**: bar.

## Goals

- Goal one.

## Non-Goals

- Out of scope.

## Users

Some users.

## Reference Patterns

- Pattern one.

## Features

### P0: Must Have

#### P0-1: Foo

- **What**: Build foo.
- **Not**: _None._
- **Inputs**: Stuff in.
- **Outputs**: Stuff out.
- **Invariants**: Always true.
- **Acceptance Criteria**:
  - [ ] \`AC-P0-1.1\` First criterion
  - [ ] \`AC-P0-1.2\` Second criterion
`

const CLEAN_V2_TASKS = JSON.stringify({
  issue_id: ISSUE_ID,
  schema_version: 2,
  epics: [
    {
      id: 'E1',
      title: 'Epic',
      tasks: [
        {
          id: 'T1.1',
          title: 'Do thing',
          files_owned: ['src/foo.ts'],
          covers_acs: ['AC-P0-1.1', 'AC-P0-1.2'],
          contract: {
            input: 'in',
            output: 'out',
            invariant: 'inv',
          },
          test_plan: ['Test foo'],
        },
      ],
    },
  ],
})

interface Stub {
  prdHtml?: string
  prdMd?: string
  tasks?: string
  /** override: status for every request, or a thrown network error */
  failAll?: number | 'network'
  noWorkItem?: boolean
  /** other Work Item documents: filename → content (null → fetch fails with 500) */
  docs?: Record<string, string | null>
  listStatus?: number
  displayId?: string
}

let fetchMock: ReturnType<typeof vi.fn>

function json(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function stubApi(stub: Stub): void {
  fetchMock = vi.fn(async (url: string) => {
    if (stub.failAll === 'network') throw new TypeError('fetch failed')
    if (stub.failAll) return json(stub.failAll, { detail: 'nope' })
    if (url.includes('/by-display/')) {
      return stub.noWorkItem ? json(404, {}) : json(200, { id: WORK_ITEM_ID, displayId: stub.displayId ?? ISSUE_ID })
    }
    if (url === `${BASE}/${WORK_ITEM_ID}/documents/by-filename/prd.html`) {
      return stub.prdHtml === undefined ? json(404, {}) : json(200, { content: stub.prdHtml, contentType: 'text/html' })
    }
    if (url === `${BASE}/${WORK_ITEM_ID}/documents/by-filename/prd.md`) {
      return stub.prdMd === undefined ? json(404, {}) : json(200, { content: stub.prdMd, contentType: 'text/markdown' })
    }
    if (url === `${BASE}/${WORK_ITEM_ID}/documents`) {
      if (stub.listStatus) return json(stub.listStatus, {})
      const names = [...(stub.prdHtml !== undefined ? ['prd.html'] : []), ...(stub.prdMd !== undefined ? ['prd.md'] : []), ...Object.keys(stub.docs ?? {})]
      return json(200, names.map(filename => ({ filename })))
    }
    const m = url.match(/documents\/by-filename\/(.+)$/)
    if (m && stub.docs && decodeURIComponent(m[1]) in stub.docs) {
      const c = stub.docs[decodeURIComponent(m[1])]
      return c === null ? json(500, {}) : json(200, { content: c, contentType: 'text/markdown' })
    }
    if (url === `${BASE}/${WORK_ITEM_ID}/tasks`) {
      return stub.tasks === undefined ? json(404, {}) : json(200, stub.tasks)
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
}

function setupConfig(): void {
  mockReadConfig.mockReturnValue({
    apiKey: 'test-key',
    projectId: 'proj_123',
    projectName: 'Test',
    email: 'user@example.com',
    apiUrl: 'http://localhost:8080',
  })
}

function stubMd(prd: string, tasks: string): void {
  stubApi({ prdMd: prd, tasks })
}

async function runLint(args: string[]): Promise<{
  output: string
  stderr: string
  exitCode: number | undefined
}> {
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  let exitCode: number | undefined
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCode = code
    return undefined as never
  }) as never)

  const { registerLint } = await import('../commands/lint.js')
  const program = new Command()
  program.exitOverride()
  registerLint(program)

  try {
    await program.parseAsync(['node', 'conductor', 'lint', ...args])
  } catch {
    // commander.exitOverride throws; ignore
  }

  const output =
    writeSpy.mock.calls.map(c => String(c[0])).join('') +
    logSpy.mock.calls.map(c => c.map(String).join(' ') + '\n').join('')

  const stderr = errSpy.mock.calls.map(c => String(c[0])).join('')
  errSpy.mockRestore()
  writeSpy.mockRestore()
  logSpy.mockRestore()
  exitSpy.mockRestore()
  return { output, stderr, exitCode }
}

describe('conductor lint command', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('AC-P0-4.1: clean v2 PRD + tasks.json → exit 0 with ✓ lines per file', async () => {
    setupConfig()
    stubMd(CLEAN_V2_PRD, CLEAN_V2_TASKS)

    const { output, exitCode } = await runLint([ISSUE_ID])

    expect(output).toContain('✓ prd.md')
    expect(output).toContain('✓ tasks.json')
    expect(exitCode).toBe(0)
  })

  it('AC-P0-4.2: PRD missing Glossary → exit 1 with missing required section error', async () => {
    setupConfig()
    const prdNoGlossary = CLEAN_V2_PRD.replace(/## Glossary[\s\S]*?(?=## Goals)/, '')
    stubMd(prdNoGlossary, CLEAN_V2_TASKS)

    const { output, exitCode } = await runLint([ISSUE_ID])

    expect(output).toContain('prd.md: missing required section: Glossary')
    expect(exitCode).toBe(1)
  })

  it('AC-P0-4.3: tasks.json with covers_acs referencing AC-P0-9.9 → exit 1', async () => {
    setupConfig()
    const badTasks = JSON.stringify({
      issue_id: ISSUE_ID,
      schema_version: 2,
      epics: [
        {
          id: 'E1',
          tasks: [
            {
              id: 'T1.1',
              title: 'Do thing',
              files_owned: ['src/foo.ts'],
              covers_acs: ['AC-P0-1.1', 'AC-P0-1.2', 'AC-P0-9.9'],
              contract: { input: 'in', output: 'out', invariant: 'inv' },
              test_plan: ['Test foo'],
            },
          ],
        },
      ],
    })
    stubMd(CLEAN_V2_PRD, badTasks)

    const { output, exitCode } = await runLint([ISSUE_ID])

    expect(output).toContain('T1.1: covers unknown AC AC-P0-9.9')
    expect(output).not.toContain('TT1.1:')
    expect(exitCode).toBe(1)
  })

  it('AC-P0-4.4: PRD AC AC-P0-1.5 with no covering task → exit 1 with coverage error', async () => {
    setupConfig()
    const prdWithExtraAc = CLEAN_V2_PRD.replace(
      '  - [ ] `AC-P0-1.2` Second criterion',
      '  - [ ] `AC-P0-1.2` Second criterion\n  - [ ] `AC-P0-1.5` Uncovered criterion'
    )
    stubMd(prdWithExtraAc, CLEAN_V2_TASKS)

    const { output, exitCode } = await runLint([ISSUE_ID])

    expect(output).toContain('coverage: AC-P0-1.5 has no covering task')
    expect(exitCode).toBe(1)
  })

  it('AC-P0-4.5: --json on a clean issue → valid JSON of expected shape', async () => {
    setupConfig()
    stubMd(CLEAN_V2_PRD, CLEAN_V2_TASKS)

    const { output, exitCode } = await runLint([ISSUE_ID, '--json'])

    expect(exitCode).toBe(0)
    const parsed = JSON.parse(output) as {
      issues: Array<{
        issueId: string
        prd: { ok: boolean; errors: string[] }
        tasks: { ok: boolean; errors: string[] }
      }>
    }
    expect(Array.isArray(parsed.issues)).toBe(true)
    expect(parsed.issues).toHaveLength(1)
    const issue = parsed.issues[0]
    expect(issue.issueId).toBe(ISSUE_ID)
    expect(issue.prd.ok).toBe(true)
    expect(Array.isArray(issue.prd.errors)).toBe(true)
    expect(issue.prd.errors).toEqual([])
    expect(issue.tasks.ok).toBe(true)
    expect(Array.isArray(issue.tasks.errors)).toBe(true)
    expect(issue.tasks.errors).toEqual([])
  })

  it('AC-P0-4.6: missing ~/.conductor/config.json → exit 78', async () => {
    mockReadConfig.mockReturnValue(null)

    const { exitCode } = await runLint([ISSUE_ID])

    expect(exitCode).toBe(78)
  })

  it('AC-P0-4.7: v1 PRD (no schemaVersion) → exit 0 with upgrade-recommended warning', async () => {
    setupConfig()
    const v1Prd = `---
issueId: abc-123
title: Some title
---

# Title

Free-form content.
`
    const v1Tasks = JSON.stringify({
      issue_id: ISSUE_ID,
      epics: [],
    })
    stubMd(v1Prd, v1Tasks)

    const { output, exitCode } = await runLint([ISSUE_ID])

    expect(output).toContain('prd.md: schemaVersion: 1 — upgrade recommended')
    expect(exitCode).toBe(0)
  })

  it('AC-P0-2.3: tasks.json task missing files_owned → exit 1', async () => {
    setupConfig()
    const tasksMissingFilesOwned = JSON.stringify({
      issue_id: ISSUE_ID,
      schema_version: 2,
      epics: [
        {
          id: 'E1',
          tasks: [
            {
              id: 'T1.1',
              title: 'Do thing',
              covers_acs: ['AC-P0-1.1', 'AC-P0-1.2'],
              contract: { input: 'in', output: 'out', invariant: 'inv' },
              test_plan: ['Test foo'],
            },
          ],
        },
      ],
    })
    stubMd(CLEAN_V2_PRD, tasksMissingFilesOwned)

    const { output, exitCode } = await runLint([ISSUE_ID])

    expect(output).toContain('T1.1: missing files_owned')
    expect(output).not.toContain('TT1.1:')
    expect(exitCode).toBe(1)
  })

  it('TP-55 AC-P0-9.1: display id from a cwd that is not a linked repo reads prd.html from Conductor', async () => {
    setupConfig()
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-cwd-'))
    tmpDirs.push(cwd)
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    const html = '<html><head></head><body></body></html>'
    stubApi({ prdHtml: html, prdMd: '# beside the html PRD', tasks: CLEAN_V2_TASKS })

    const { output } = await runLint([ISSUE_ID])
    spy.mockRestore()

    expect(output).toContain('prd.html: missing <meta name="conductor:schema-version" content="2">')
    expect(output).not.toContain('prd.md')
    const urls = fetchMock.mock.calls.map(c => String(c[0]))
    expect(urls[0]).toBe(`${BASE}/by-display/COND-60`)
    expect(urls).toContain(`${BASE}/${WORK_ITEM_ID}/documents/by-filename/prd.html`)
    expect(urls).toContain(`${BASE}/${WORK_ITEM_ID}/tasks`)
  })

  it('AC-P0-9.1: a bare sequence number is resolved by display lookup; a UUID skips the lookup', async () => {
    setupConfig()
    stubMd(CLEAN_V2_PRD, CLEAN_V2_TASKS)
    await runLint(['60'])
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/by-display/60`)

    stubMd(CLEAN_V2_PRD, CLEAN_V2_TASKS)
    const { exitCode } = await runLint([WORK_ITEM_ID])
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/${WORK_ITEM_ID}/documents/by-filename/prd.html`)
    expect(exitCode).toBe(0)
  })

  it('AC-P0-9.1: falls back to prd.md when there is no prd.html, and lints a Work Item with no task list alone', async () => {
    setupConfig()
    stubApi({ prdMd: CLEAN_V2_PRD })
    const { output, exitCode } = await runLint([ISSUE_ID])
    expect(output).toContain('✓ prd.md')
    expect(output).toContain('PRD linted alone')
    expect(exitCode).toBe(0)
  })

  it('TP-56 AC-P0-9.2: --file lints a local file with no config and no network call', async () => {
    mockReadConfig.mockReturnValue(null)
    stubApi({})
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-file-'))
    tmpDirs.push(dir)
    const file = path.join(dir, 'draft.md')
    fs.writeFileSync(file, CLEAN_V2_PRD.replace(/## Glossary[\s\S]*?(?=## Goals)/, ''))

    const { output, exitCode } = await runLint(['--file', file])

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mockReadConfig).not.toHaveBeenCalled()
    expect(output).toContain('prd.md: missing required section: Glossary')
    expect(exitCode).toBe(1)
  })

  it('AC-P0-9.2: --file with an issue id is an error naming both', async () => {
    stubApi({})
    const { stderr, exitCode } = await runLint([ISSUE_ID, '--file', 'x.html'])
    expect(stderr).toBe('Pass either a Work Item id or --file, not both\n')
    expect(exitCode).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('AC-P0-9.2: --file on a missing path is a one-line error', async () => {
    const { stderr, exitCode } = await runLint(['--file', '/nonexistent/draft.html'])
    expect(stderr).toBe('Cannot read file /nonexistent/draft.html\n')
    expect(exitCode).toBe(1)
  })

  it('TP-79: no argument and no --file is a one-line error without any read', async () => {
    stubApi({})
    const { stderr, exitCode } = await runLint([])
    expect(stderr.trim().split('\n')).toHaveLength(1)
    expect(stderr).toContain('--file')
    expect(exitCode).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('TP-79: unknown Work Item → one-line reason, non-zero', async () => {
    setupConfig()
    stubApi({ noWorkItem: true })
    const { stderr, exitCode } = await runLint(['COND-999'])
    expect(stderr).toBe('Work Item COND-999 not found in project Test\n')
    expect(exitCode).toBe(1)
  })

  it('TP-79: Work Item with no PRD document → one-line reason, non-zero', async () => {
    setupConfig()
    stubApi({})
    const { stderr, exitCode } = await runLint([ISSUE_ID])
    expect(stderr.trim().split('\n')).toHaveLength(1)
    expect(stderr).toContain('has no PRD document')
    expect(stderr).toContain('older than this CLI')
    expect(exitCode).toBe(1)
  })

  it('TP-79: a 401 says to log in; a network failure says Conductor was unreachable', async () => {
    setupConfig()
    stubApi({ failAll: 401 })
    let r = await runLint([ISSUE_ID])
    expect(r.stderr).toContain('conductor login')
    expect(r.exitCode).toBe(1)

    stubApi({ failAll: 'network' })
    r = await runLint([ISSUE_ID])
    expect(r.stderr).toContain('Could not reach Conductor')
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
    expect(r.exitCode).toBe(1)
  })

  const BAD_MERMAID = '# Plan\n\n```mermaid\nsequenceDiagram\n  participant A\n  participant B\n  A->>B: first; second\n```\n'

  it('TP-112 finding 2: a bad mermaid block in a non-PRD .md document fails lint with file:line', async () => {
    setupConfig()
    stubApi({ prdMd: CLEAN_V2_PRD, tasks: CLEAN_V2_TASKS, docs: { 'test-plan.md': BAD_MERMAID } })
    const { output, exitCode } = await runLint([ISSUE_ID])
    expect(output).toMatch(/mermaid: test-plan\.md:\d+:/)
    expect(exitCode).toBe(1)
  })

  it('finding 2: a prd.md beside a winning prd.html is still mermaid-checked', async () => {
    setupConfig()
    stubApi({ prdHtml: '<html></html>', prdMd: BAD_MERMAID })
    const { output } = await runLint([ISSUE_ID])
    expect(output).toMatch(/mermaid: prd\.md:\d+:/)
  })

  it('finding 2: a failed fetch of one .md document is an error line and non-zero exit', async () => {
    setupConfig()
    stubApi({ prdMd: CLEAN_V2_PRD, tasks: CLEAN_V2_TASKS, docs: { 'notes.md': null } })
    const { output, exitCode } = await runLint([ISSUE_ID])
    expect(output).toContain('mermaid: notes.md: could not be read')
    expect(exitCode).toBe(1)
  })

  it('finding 2: a 404 on the document list falls back to the PRD alone with a note', async () => {
    setupConfig()
    stubApi({ prdMd: CLEAN_V2_PRD, tasks: CLEAN_V2_TASKS, listStatus: 404 })
    const { output, stderr, exitCode } = await runLint([ISSUE_ID])
    expect(stderr).toContain('note: could not list')
    expect(output).toContain('✓ prd.md')
    expect(exitCode).toBe(0)
  })

  it('finding 1: a prefix from another project is refused with one line and no PRD fetch', async () => {
    setupConfig()
    stubApi({ prdMd: CLEAN_V2_PRD, displayId: 'RE-60' })
    const { stderr, exitCode } = await runLint(['COND-60'])
    expect(stderr).toBe('COND-60 is not in the active project Test\n')
    expect(exitCode).toBe(1)
    expect(fetchMock.mock.calls.map(c => String(c[0])).some(u => u.includes('/documents'))).toBe(false)
  })

  it('finding 1: the prefix matches case-insensitively, and the report names the project', async () => {
    setupConfig()
    stubMd(CLEAN_V2_PRD, CLEAN_V2_TASKS)
    const { output, exitCode } = await runLint(['cond-60'])
    expect(exitCode).toBe(0)
    expect(output).toContain('project: Test')
  })

  it('finding 1: --json carries the project; a non-item body is "not found"; 403 is not a login hint', async () => {
    setupConfig()
    stubMd(CLEAN_V2_PRD, CLEAN_V2_TASKS)
    const r = await runLint([ISSUE_ID, '--json'])
    expect(JSON.parse(r.output).project).toBe('Test')

    fetchMock = vi.fn(async () => json(200, [{ not: 'an item' }]))
    vi.stubGlobal('fetch', fetchMock)
    const bad = await runLint(['..'])
    expect(bad.stderr).toBe('Work Item .. not found in project Test\n')

    stubApi({ failAll: 403 })
    const forbidden = await runLint([ISSUE_ID])
    expect(forbidden.stderr).toContain('not a member')
    expect(forbidden.stderr).not.toContain('conductor login')
  })
})


afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})
