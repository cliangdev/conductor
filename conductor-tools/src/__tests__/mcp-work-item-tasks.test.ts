import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../mcp/api.js', () => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
}))
vi.mock('../mcp/queue.js', () => ({ queueChange: vi.fn().mockReturnValue(1) }))

import { setWorkItemTasks, getWorkItemTasks, MAX_RESULT_CHARS, TASK_TOOLS, findTaskHandler } from '../mcp/tools/tasks.js'
import { apiGet, apiPut } from '../mcp/api.js'
import { queueChange } from '../mcp/queue.js'
import type { Config } from '../mcp/config.js'

const config: Config = {
  apiKey: 'k', projectId: 'proj_test', projectName: 'Test', email: 'u@example.com',
  apiUrl: 'http://localhost:8080', localPath: '/nonexistent-not-used',
}
const URL = '/api/v2/projects/proj_test/work-items/iss_1/tasks'

/** A schema-3 list shaped like a real /conductor:breakdown plan, sized to roughly `targetBytes`. */
function schema3List(targetBytes: number): Record<string, unknown> {
  const epics: Record<string, unknown>[] = []
  let n = 0
  const build = (): Record<string, unknown> => ({
    issue_id: 'prd-1', issue_title: 'Big plan', created_at: '2026-12-10T18:35:07+00:00', schema_version: 3, status: 'PENDING', epics,
  })
  while (JSON.stringify(build()).length < targetBytes) {
    const e = epics.length + 1
    const tasks = Array.from({ length: 6 }, () => {
      n++
      return {
        id: `COND-${n}`, workItemId: `wi-${n}`, title: `Task number ${n} with a descriptive title`,
        description: `Does thing ${n}. `.repeat(25), priority: 'HIGH', complexity: 'small',
        depends_on: n > 1 ? [`COND-${n - 1}`] : [], status: 'PENDING',
        files_owned: [`src/a${n}.ts`, `src/b${n}.ts`], covers_acs: [`AC-P0-${n}.1`],
        contract: { input: 'x', output: 'y', invariant: 'z' }, test_plan: [`TP-${n}: \`npx vitest run\``],
        criteria: [{ text: `criterion ${n}`, type: 'auto', met: false }],
      }
    })
    epics.push({ id: `E${e}`, workItemId: `wie-${e}`, title: `Epic ${e}`, goal: 'g', depends_on: [], status: 'PENDING', tasks })
  }
  return build()
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset()
  vi.mocked(apiPut).mockReset()
  vi.mocked(queueChange).mockClear()
})

describe('set_work_item_tasks', () => {
  it('stores a 135 KB task list exactly as given and returns a small acknowledgement', async () => {
    const list = schema3List(135_000)
    expect(JSON.stringify(list).length).toBeGreaterThanOrEqual(135_000)
    vi.mocked(apiPut).mockResolvedValue({ message: 'saved' })

    const result = await setWorkItemTasks({ issueId: 'iss_1', tasks: list }, config)

    expect(apiPut).toHaveBeenCalledTimes(1)
    const [path, body] = vi.mocked(apiPut).mock.calls[0]!
    expect(path).toBe(URL)
    expect(JSON.stringify(body)).toBe(JSON.stringify(list))
    expect(body).toBe(list)
    expect(result).toMatchObject({ saved: true, taskCount: (list['epics'] as { tasks: unknown[] }[]).reduce((s, e) => s + e.tasks.length, 0) })
    expect(JSON.stringify(result).length).toBeLessThan(500)
  })

  it('passes schema 1 and 2 lists through unchanged', async () => {
    vi.mocked(apiPut).mockResolvedValue({ message: 'saved' })
    const old = { schema_version: 1, status: 'PENDING', epics: [{ id: 'E1', tasks: [{ id: 'T1', status: 'PENDING' }] }] }
    await setWorkItemTasks({ issueId: 'iss_1', tasks: old }, config)
    expect(vi.mocked(apiPut).mock.calls[0]![1]).toEqual(old)
  })

  it('refuses a non-object without calling the API', async () => {
    for (const bad of ['{"a":1}', [], null, 3]) {
      await expect(setWorkItemTasks({ issueId: 'iss_1', tasks: bad }, config)).rejects.toThrow(/task-list JSON object/)
    }
    expect(apiPut).not.toHaveBeenCalled()
  })

  it('fails clearly and never queues on a network failure', async () => {
    vi.mocked(apiPut).mockRejectedValue(new TypeError('fetch failed'))
    await expect(setWorkItemTasks({ issueId: 'iss_1', tasks: { epics: [] } }, config)).rejects.toThrow(/NOT saved and was not queued/)
    expect(queueChange).not.toHaveBeenCalled()
  })

  it('explains a 404', async () => {
    vi.mocked(apiPut).mockRejectedValue(Object.assign(new Error('API error 404'), { status: 404 }))
    await expect(setWorkItemTasks({ issueId: 'iss_1', tasks: { epics: [] } }, config)).rejects.toThrow(/not found/)
  })
})

describe('get_work_item_tasks', () => {
  it('returns a 135 KB list whole, valid JSON, within the declared size', async () => {
    const list = schema3List(135_000)
    vi.mocked(apiGet).mockResolvedValue(list)
    const result = await getWorkItemTasks({ issueId: 'iss_1' }, config)
    expect(apiGet).toHaveBeenCalledWith(URL, config)
    expect(result['tasks']).toEqual(list)
    expect(result['partial']).toBeUndefined()
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(TASK_TOOLS.find((t) => t.name === 'get_work_item_tasks')!._meta).toEqual({ 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS })
  })

  it('returns a marked outline for a list over the cap, and one entry in full by id', async () => {
    const list = schema3List(400_000)
    vi.mocked(apiGet).mockResolvedValue(list)

    const result = await getWorkItemTasks({ issueId: 'iss_1' }, config)
    const text = JSON.stringify(result)
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(result['partial']).toBe(true)
    expect(result['notice']).toMatch(/PARTIAL/)
    expect(result['tasks']).toBeUndefined()
    expect(text).toContain('"COND-1"')
    expect(text).not.toContain('Does thing 1.')

    const one = await getWorkItemTasks({ issueId: 'iss_1', id: 'COND-2' }, config)
    expect((one['entry'] as { description: string }).description).toContain('Does thing 2.')
    const epic = await getWorkItemTasks({ issueId: 'iss_1', id: 'E1' }, config)
    expect((epic['entry'] as { tasks: unknown[] }).tasks).toHaveLength(6)
    const missing = await getWorkItemTasks({ issueId: 'iss_1', id: 'NOPE' }, config)
    expect(missing['notice']).toMatch(/No epic or task/)
  })

  it('says so when the Work Item has no task list', async () => {
    vi.mocked(apiGet).mockRejectedValue(Object.assign(new Error('API error 404'), { status: 404 }))
    const result = await getWorkItemTasks({ issueId: 'iss_1' }, config)
    expect(result).toMatchObject({ found: false })
    expect(String(result['notice'])).toMatch(/No task list/)
  })

  it('rethrows other errors', async () => {
    vi.mocked(apiGet).mockRejectedValue(new Error('API error 500'))
    await expect(getWorkItemTasks({ issueId: 'iss_1' }, config)).rejects.toThrow(/500/)
  })
})

describe('partial reads (never lossy, always reachable)', () => {
  /** A schema-2 plan whose first epic alone is far over the cap. */
  const bigEpicPlan = () => ({
    schema_version: 2, status: 'PENDING',
    epics: [
      { id: 'E1', title: 'Huge', status: 'PENDING', tasks: Array.from({ length: 400 }, (_, i) => ({ id: `T${i + 1}`, title: `Task ${i + 1}`, status: 'PENDING', depends_on: [], description: 'x'.repeat(1000) })) },
      { id: 'E2', title: 'Small', status: 'PENDING', tasks: [{ id: 'S1', title: 'small', status: 'PENDING' }] },
    ],
  })

  it('an over-cap epic lookup lists every task id, within the cap, and says not to save it', async () => {
    vi.mocked(apiGet).mockResolvedValue(bigEpicPlan())
    const r = await getWorkItemTasks({ issueId: 'iss_1', id: 'E1' }, config)
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(r['partial']).toBe(true)
    const ids = ((r['entry'] as { tasks: { id: string }[] }).tasks).map((t) => t.id)
    expect(ids).toHaveLength(400)
    expect(ids[399]).toBe('T400')
    expect(String(r['notice'])).toMatch(/never pass it.*set_work_item_tasks/)
    const task = await getWorkItemTasks({ issueId: 'iss_1', id: 'T400' }, config)
    expect(task['partial']).toBeUndefined()
    expect((task['entry'] as { id: string }).id).toBe('T400')
  })

  it('trims the task outline of an epic when even that is over the cap, and says so', async () => {
    const plan = { epics: [{ id: 'E1', title: 'Giant', tasks: Array.from({ length: 6000 }, (_, i) => ({ id: `TASK-NUMBER-${i}`, title: 't'.repeat(40), status: 'PENDING', depends_on: [`TASK-NUMBER-${i - 1}`] })) }] }
    vi.mocked(apiGet).mockResolvedValue(plan)
    const r = await getWorkItemTasks({ issueId: 'iss_1', id: 'E1' }, config)
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(String(r['notice'])).toMatch(/Only the first \d+ of 6000 tasks.*rest are not listed here/)
  })

  it('an outline-only plan still reaches a task through epic then task', async () => {
    const plan = {
      epics: Array.from({ length: 3000 }, (_, i) => ({
        id: `EPIC-${i}`, title: 'e'.repeat(60), status: 'PENDING', depends_on: [`EPIC-${i - 1}`],
        tasks: i === 2999 ? [{ id: 'LAST', title: 'last', status: 'PENDING', description: 'the full entry' }] : [],
      })),
    }
    vi.mocked(apiGet).mockResolvedValue({ ...plan, pad: 'x'.repeat(200_000) })
    const top = await getWorkItemTasks({ issueId: 'iss_1' }, config)
    expect(JSON.stringify(top).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(top['partial']).toBe(true)
    expect(String(top['notice'])).toMatch(/never pass it.*set_work_item_tasks/)
    const epic = await getWorkItemTasks({ issueId: 'iss_1', id: 'EPIC-2999' }, config)
    expect(JSON.stringify(epic)).toContain('"LAST"')
    const task = await getWorkItemTasks({ issueId: 'iss_1', id: 'LAST' }, config)
    expect((task['entry'] as { description: string }).description).toBe('the full entry')
  })

  it('set_work_item_tasks refuses an object carrying the partial marker and sends nothing', async () => {
    const partials = [
      { partial: true, epics: [] },
      { notice: 'PARTIAL: ...', epics: [] },
      { outline: { epics: [] } },
    ]
    for (const tasks of partials) {
      await expect(setWorkItemTasks({ issueId: 'iss_1', tasks }, config)).rejects.toThrow(/partial get_work_item_tasks result/)
    }
    expect(apiPut).not.toHaveBeenCalled()
  })
})

describe('get result wrappers are not task lists', () => {
  const list = { schema_version: 3, status: 'PENDING', epics: [{ id: 'E1', tasks: [{ id: 'T1', status: 'PENDING' }] }] }

  it('refuses the whole get result, and an entry result, sending nothing', async () => {
    for (const tasks of [
      { issueId: 'iss_1', found: true, taskCount: 1, tasks: list },
      { issueId: 'iss_1', found: true, id: 'T1', entry: { id: 'T1' } },
      { tasks: list },
    ]) {
      await expect(setWorkItemTasks({ issueId: 'iss_1', tasks }, config)).rejects.toThrow(/`tasks` value from get_work_item_tasks, not the whole result/)
    }
    expect(apiPut).not.toHaveBeenCalled()
  })

  it('still accepts a flat {tasks: [...]} list', async () => {
    vi.mocked(apiPut).mockResolvedValue({ message: 'saved' })
    const flat = { schema_version: 1, tasks: [{ id: 'T1' }, { id: 'T2' }] }
    const r = await setWorkItemTasks({ issueId: 'iss_1', tasks: flat }, config)
    expect(vi.mocked(apiPut).mock.calls[0]![1]).toEqual(flat)
    expect(r['taskCount']).toBe(2)
  })

  it('round trip: get, change one status, set result.tasks sends exactly the modified list', async () => {
    vi.mocked(apiGet).mockResolvedValue(structuredClone(list))
    vi.mocked(apiPut).mockResolvedValue({ message: 'saved' })
    const got = await getWorkItemTasks({ issueId: 'iss_1' }, config)
    const tasks = got['tasks'] as typeof list
    tasks.epics[0]!.tasks[0]!.status = 'COMPLETED'
    await setWorkItemTasks({ issueId: 'iss_1', tasks }, config)
    const expected = structuredClone(list)
    expected.epics[0]!.tasks[0]!.status = 'COMPLETED'
    expect(vi.mocked(apiPut).mock.calls[0]![1]).toEqual(expected)
  })
})

describe('the cap holds on every return', () => {
  it('30,000 epics', async () => {
    const epics = Array.from({ length: 30_000 }, (_, i) => ({ id: `EPIC-${i}`, title: `Epic number ${i}`, status: 'PENDING', depends_on: [], tasks: [] }))
    vi.mocked(apiGet).mockResolvedValue({ epics })
    const r = await getWorkItemTasks({ issueId: 'iss_1' }, config)
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(r['partial']).toBe(true)
    expect(String(r['notice'])).toMatch(/NOT the whole list/)
  })

  it('one epic with a 300 KB title, top level and by id', async () => {
    const epics = [{ id: 'E1', title: 't'.repeat(300_000), status: 'PENDING', tasks: [{ id: 'T1', title: 'x' }] }]
    vi.mocked(apiGet).mockResolvedValue({ epics })
    for (const id of [undefined, 'E1']) {
      const r = await getWorkItemTasks({ issueId: 'iss_1', id }, config)
      expect(JSON.stringify(r).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
      expect(r['partial']).toBe(true)
    }
  })
})

describe('registration', () => {
  it('resolves both tools by name and nothing else', () => {
    expect(findTaskHandler('set_work_item_tasks')).toBeTypeOf('function')
    expect(findTaskHandler('get_work_item_tasks')).toBeTypeOf('function')
    expect(findTaskHandler('constructor')).toBeUndefined()
  })
})
