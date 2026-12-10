import type { Config } from '../config.js'
import { apiGet, apiPut } from '../api.js'

export const MAX_RESULT_CHARS = 150_000

const tasksPath = (config: Config, issueId: string) =>
  `/api/v2/projects/${config.projectId}/work-items/${encodeURIComponent(issueId)}/tasks`

export const setDefinition = {
  name: 'set_work_item_tasks',
  description:
    'Replace a Work Item\'s whole task list (the /conductor:breakdown plan mirror). Last write wins; not queued offline; never send a list rebuilt from a partial read. Returns a small acknowledgement.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item id (UUID, not the display id)' },
      tasks: { type: 'object', description: 'The task-list object itself (the `tasks` value of a get_work_item_tasks result, e.g. {schema_version, epics:[...]}), sent exactly as given. Not the whole result' },
    },
    required: ['issueId', 'tasks'],
  },
}

export const getDefinition = {
  name: 'get_work_item_tasks',
  description:
    'Read a Work Item\'s task list (the /conductor:breakdown plan mirror). Whole when it fits in 150,000 characters; otherwise a partial outline: pass id (epic, then task) for an entry. Partial results must never be saved back. No list: {found:false}.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item id (UUID, not the display id)' },
      id: { type: 'string', description: 'Epic or task id (e.g. "E1", "COND-120") to return just that entry in full' },
    },
    required: ['issueId'],
  },
  _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS },
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

function isNotFound(err: unknown): boolean {
  return (err as { status?: number } | null)?.status === 404 ||
    (err instanceof Error && /API error 404\b/.test(err.message))
}

/** Epics of a list; schema 1 to 3 keep tasks under epics[].tasks, an older flat list under tasks[]. */
function epicsOf(list: Json): Json[] {
  return Array.isArray(list['epics']) ? (list['epics'] as unknown[]).filter(isObject) : []
}

function tasksOf(epic: Json): Json[] {
  return Array.isArray(epic['tasks']) ? (epic['tasks'] as unknown[]).filter(isObject) : []
}

function countTasks(list: Json): number {
  const epics = epicsOf(list)
  if (epics.length > 0) return epics.reduce((n, e) => n + tasksOf(e).length, 0)
  return Array.isArray(list['tasks']) ? list['tasks'].length : 0
}

export async function setWorkItemTasks(
  params: { issueId: string; tasks: unknown },
  config: Config
): Promise<Record<string, unknown>> {
  if (!isObject(params.tasks)) {
    throw new Error('tasks must be the task-list JSON object (not a string, array or null). Nothing was saved.')
  }
  const list: Json = params.tasks
  const marker = ['partial', 'notice', 'outline'].find((k) => (k === 'partial' ? list[k] === true : k in list))
  if (marker) {
    throw new Error(
      `tasks carries "${marker}", which only a partial get_work_item_tasks result has. Never save a partial read or a list rebuilt from one: ` +
        'read the whole list (get_work_item_tasks without id, when it is not partial) and save that. Nothing was saved.'
    )
  }
  const wrapped = ['found', 'entry'].find((k) => k in list) ??
    (isObject(list['tasks']) ? 'tasks' : undefined)
  if (wrapped) {
    throw new Error(
      `tasks has a top-level "${wrapped}"${wrapped === 'tasks' ? ' that is an object' : ''}, which is the shape of a get_work_item_tasks result, not of a task list. ` +
        'Pass the `tasks` value from get_work_item_tasks, not the whole result. Nothing was saved.'
    )
  }
  // No size limit exists on the endpoint, so none is enforced here.
  const bytes = Buffer.byteLength(JSON.stringify(params.tasks), 'utf8')
  try {
    await apiPut(tasksPath(config, params.issueId), params.tasks, config)
  } catch (err) {
    if (isNotFound(err)) {
      throw new Error(`Work Item ${params.issueId} was not found or is not accessible to you. Nothing was saved.`)
    }
    if (err instanceof TypeError) {
      // Document-like write: fail loudly, never queue (a replay would overwrite newer edits).
      throw new Error(`Could not reach Conductor (${err.message}). The task list was NOT saved and was not queued; retry when online.`)
    }
    throw err
  }
  return { issueId: params.issueId, saved: true, taskCount: countTasks(params.tasks), bytes }
}

function findEntry(list: Json, id: string): Json | undefined {
  for (const epic of epicsOf(list)) {
    if (epic['id'] === id) return epic
    for (const task of tasksOf(epic)) if (task['id'] === id) return task
  }
  if (Array.isArray(list['tasks'])) {
    return (list['tasks'] as unknown[]).filter(isObject).find((t) => t['id'] === id)
  }
  return undefined
}

const NOT_WHOLE = 'This is NOT the whole list: never pass it, or a list rebuilt from it, to set_work_item_tasks.'

const pick = (o: Json) => ({ id: o['id'], title: o['title'], status: o['status'], depends_on: o['depends_on'] })

function outline(list: Json, withTasks: boolean): Json {
  return {
    epics: epicsOf(list).map((e) => ({
      ...pick(e),
      taskCount: tasksOf(e).length,
      ...(withTasks ? { tasks: tasksOf(e).map(pick) } : {}),
    })),
  }
}

/** An entry over the cap: its own fields plus an outline of its tasks, cut to fit, so every task id stays reachable. */
function partialEntry(issueId: string, id: string, entry: Json): Record<string, unknown> {
  const { tasks, ...own } = entry
  const outlined = Array.isArray(tasks) ? (tasks as unknown[]).filter(isObject).map(pick) : []
  const build = (shown: number, notice: string) => ({
    issueId, found: true, id, partial: true,
    entry: { ...pick(own), ...(outlined.length > 0 ? { tasks: outlined.slice(0, shown) } : {}) },
    notice,
  })
  const base = `Entry "${id}" is over ${MAX_RESULT_CHARS} characters, so only id, title, status and depends_on are shown` +
    (outlined.length > 0 ? ' for the epic and each task; ask for a task by its id for its full entry.' : '.')
  const full = build(outlined.length, `${base} ${NOT_WHOLE}`)
  if (JSON.stringify(full).length <= MAX_RESULT_CHARS) return full
  let shown = outlined.length
  while (shown > 0) {
    shown = Math.floor(shown / 2)
    const cut = build(shown, `${base} Only the first ${shown} of ${outlined.length} tasks are listed (the outline is still too large); the rest are not listed here and can be fetched only by a known id. ${NOT_WHOLE}`)
    if (JSON.stringify(cut).length <= MAX_RESULT_CHARS) return cut
  }
  return build(0, `${base} No tasks could be listed. ${NOT_WHOLE}`)
}

/** The cap holds on every return: a result still over it after all trimming is replaced by counts and a notice. */
export async function getWorkItemTasks(
  params: { issueId: string; id?: string },
  config: Config
): Promise<Record<string, unknown>> {
  const result = await readTasks(params, config)
  if (JSON.stringify(result).length <= MAX_RESULT_CHARS) return result
  return {
    found: true,
    partial: true,
    taskCount: result['taskCount'] ?? null,
    notice: `PARTIAL: the result is over ${MAX_RESULT_CHARS} characters even trimmed (very many epics or very long titles), so only this notice is returned. ${NOT_WHOLE}`,
  }
}

async function readTasks(
  params: { issueId: string; id?: string },
  config: Config
): Promise<Record<string, unknown>> {
  let list: unknown
  try {
    list = await apiGet<unknown>(tasksPath(config, params.issueId), config)
  } catch (err) {
    if (isNotFound(err)) {
      return { issueId: params.issueId, found: false, notice: `No task list on Work Item ${params.issueId} (or the Work Item is not accessible to you).` }
    }
    throw err
  }
  if (!isObject(list)) return { issueId: params.issueId, found: false, notice: 'The stored task list is empty.' }
  const taskCount = countTasks(list)

  if (params.id !== undefined) {
    const entry = findEntry(list, params.id)
    if (!entry) return { issueId: params.issueId, found: true, notice: `No epic or task with id "${params.id}" in this list. Call without id for the outline.` }
    const result = { issueId: params.issueId, found: true, id: params.id, entry }
    if (JSON.stringify(result).length <= MAX_RESULT_CHARS) return result
    return partialEntry(params.issueId, params.id, entry)
  }

  const whole = { issueId: params.issueId, found: true, taskCount, tasks: list }
  if (JSON.stringify(whole).length <= MAX_RESULT_CHARS) return whole

  const notice =
    `PARTIAL: the list is over ${MAX_RESULT_CHARS} characters, so this is an outline (id, title, status, depends_on). ` +
    `Call get_work_item_tasks with id set to an epic id (its task outline) and then a task id (its full entry). ${NOT_WHOLE}`
  for (const withTasks of [true, false]) {
    const compact = { issueId: params.issueId, found: true, partial: true, taskCount, notice, outline: outline(list, withTasks) }
    if (JSON.stringify(compact).length <= MAX_RESULT_CHARS) return compact
  }
  return { issueId: params.issueId, found: true, partial: true, taskCount, notice: `${notice} Even the epic outline is too large to show.` }
}

type Handler = (params: Record<string, unknown>, config: Config) => Promise<Record<string, unknown>>

export const TASK_TOOLS = [setDefinition, getDefinition]

export const TASK_HANDLERS: Record<string, Handler> = {
  [setDefinition.name]: (p, c) => setWorkItemTasks({ issueId: p['issueId'] as string, tasks: p['tasks'] }, c),
  [getDefinition.name]: (p, c) => getWorkItemTasks({ issueId: p['issueId'] as string, id: p['id'] as string | undefined }, c),
}

export function findTaskHandler(name: string): Handler | undefined {
  return Object.prototype.hasOwnProperty.call(TASK_HANDLERS, name) ? TASK_HANDLERS[name] : undefined
}
