import type { Config } from '../config.js'
import { apiGet, apiPut } from '../api.js'

export const MAX_RESULT_CHARS = 150_000

const tasksPath = (config: Config, issueId: string) =>
  `/api/v2/projects/${config.projectId}/work-items/${encodeURIComponent(issueId)}/tasks`

export const setDefinition = {
  name: 'set_work_item_tasks',
  description:
    'Replace a Work Item\'s whole task list (the plan mirror /conductor:breakdown writes; schema 1, 2 or 3 stored unchanged). Last write wins: there is no lost-update protection, so get_work_item_tasks first and send the full list back. Not queued offline. Returns only {taskCount, bytes}, never the list; verify with get_work_item_tasks.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item ID' },
      tasks: { type: 'object', description: 'The whole task-list object (e.g. {schema_version, epics:[...]}), sent exactly as given' },
    },
    required: ['issueId', 'tasks'],
  },
}

export const getDefinition = {
  name: 'get_work_item_tasks',
  description:
    'Read a Work Item\'s task list (the plan mirror written by /conductor:breakdown). Returned whole when it fits in 150,000 characters; otherwise a compact outline (id, title, status, depends_on per epic and task) marked partial, and pass id (an epic or task id) to get that one entry in full. No list: {found:false}.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item ID' },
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

export async function getWorkItemTasks(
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
    return { issueId: params.issueId, found: true, id: params.id, partial: true, entry: pick(entry), notice: `Entry "${params.id}" exceeds ${MAX_RESULT_CHARS} characters; only its id, title, status and depends_on are shown.` }
  }

  const whole = { issueId: params.issueId, found: true, taskCount, tasks: list }
  if (JSON.stringify(whole).length <= MAX_RESULT_CHARS) return whole

  const notice =
    `PARTIAL: the list is over ${MAX_RESULT_CHARS} characters, so this is an outline (id, title, status, depends_on). ` +
    'Call get_work_item_tasks with id set to an epic or task id for its full entry.'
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
