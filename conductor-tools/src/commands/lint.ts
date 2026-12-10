import * as fs from 'fs'
import { Command } from 'commander'
import { parse as parseHtml, HTMLElement, NodeType } from 'node-html-parser'
import { readConfig, type Config } from '../lib/config.js'
import { apiGet, ApiError } from '../lib/api.js'
import { lintMermaid } from '../lib/mermaid-lint.js'

const REQUIRED_SECTIONS = [
  'Problem',
  'Glossary',
  'Goals',
  'Non-Goals',
  'Users',
  'Reference Patterns',
  'Features',
] as const

const REQUIRED_FEATURE_LINES = [
  '**What**',
  '**Not**',
  '**Inputs**',
  '**Outputs**',
  '**Invariants**',
  '**Acceptance Criteria**',
] as const

const AC_LINE_REGEX = /^- \[[ x]\] `AC-P[01]-\d+\.\d+`/
const AC_ID_IN_LINE = /`(AC-P[01]-\d+\.\d+)`/
const AC_ID_REGEX = /^AC-P[01]-\d+\.\d+$/
const FEATURE_ID_REGEX = /^P[01]-\d+$/

// HTML PRD (schema v2): section ids in required order, with their display names.
const HTML_REQUIRED_SECTIONS = [
  ['problem', 'Problem'],
  ['glossary', 'Glossary'],
  ['goals', 'Goals'],
  ['non-goals', 'Non-Goals'],
  ['users', 'Users'],
  ['reference-patterns', 'Reference Patterns'],
  ['features', 'Features'],
] as const
const HTML_NONEMPTY_SECTIONS = new Set(['glossary', 'reference-patterns'])
const HTML_P0_FIELDS = ['What', 'Not', 'Inputs', 'Outputs', 'Invariants'] as const
// Script origins the viewer's CSP allows (script-src). Must stay in sync with the policy in
// conductor-frontend/src/components/markdown/htmlDocument.ts; docs/html-documents.md is the
// written source of truth, since the two packages cannot share code.
const HTML_SCRIPT_ORIGINS = new Set([
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdn.tailwindcss.com',
  'https://code.jquery.com',
])

export interface PrdResult {
  errors: string[]
  warnings: string[]
  acIds: string[]
  isV2: boolean
}

interface TasksResult {
  errors: string[]
  warnings: string[]
  coveredAcs: Set<string>
  isV2: boolean
}

interface IssueLintResult {
  issueId: string
  prdFile: string
  prd: { ok: boolean; errors: string[] }
  tasks: { ok: boolean; errors: string[] }
  tasksChecked: boolean
  project?: string
  mermaid: { ok: boolean; errors: string[]; warnings: string[] }
  warnings: string[]
}

/** Lint every ```mermaid block in one markdown document. */
function lintDocMermaid(file: string, content: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  for (const issue of lintMermaid(content)) {
    const formatted = `${file}:${issue.line}: ${issue.message}`
    if (issue.level === 'error') errors.push(formatted)
    else warnings.push(formatted)
  }
  return { errors, warnings }
}

export function parseFrontmatter(content: string): Record<string, string> | null {
  const lines = content.split(/\r?\n/)
  if (lines[0] !== '---') return null
  const result: Record<string, string> = {}
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') return result
    const match = lines[i].match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/)
    if (match) {
      result[match[1]] = match[2].trim()
    }
  }
  return null
}

export function validatePrd(content: string): PrdResult {
  const errors: string[] = []
  const warnings: string[] = []
  const acIds: string[] = []

  const frontmatter = parseFrontmatter(content)
  const schemaVersion = frontmatter ? frontmatter['schemaVersion'] : undefined

  if (schemaVersion !== '2') {
    warnings.push('prd.md: schemaVersion: 1 — upgrade recommended')
    return { errors, warnings, acIds, isV2: false }
  }

  const lines = content.split(/\r?\n/)

  // Find H2 sections present
  const presentSections = new Set<string>()
  for (const line of lines) {
    const m = line.match(/^## (.+)$/)
    if (m) presentSections.add(m[1].trim())
  }
  for (const section of REQUIRED_SECTIONS) {
    if (!presentSections.has(section)) {
      errors.push(`prd.md: missing required section: ${section}`)
    }
  }

  // Walk features grouped by priority. Contract-block check applies only to P0;
  // AC line + ID collection applies to all features.
  const features = collectFeatures(lines)
  for (const feature of features) {
    if (feature.priority === 'P0') {
      for (const required of REQUIRED_FEATURE_LINES) {
        const has = feature.body.some(
          l => l.includes(`- ${required}`) || l.includes(`${required}:`)
        )
        if (!has) {
          errors.push(`prd.md: feature ${feature.heading}: missing required line: ${required}`)
        }
      }
    }
    const acLines = collectAcLines(feature.body)
    for (const acLine of acLines) {
      if (!AC_LINE_REGEX.test(acLine.trimEnd())) {
        errors.push(
          `prd.md: feature ${feature.heading}: malformed acceptance criterion line: ${acLine.trim()}`
        )
      }
    }
  }

  // Collect AC IDs from declared AC lines only (lines inside an Acceptance
  // Criteria block). Mentions of AC IDs in prose (Glossary, What lines, etc.)
  // are not declarations.
  const seen = new Set<string>()
  for (const feature of features) {
    const acLines = collectAcLines(feature.body)
    for (const line of acLines) {
      const m = line.match(AC_ID_IN_LINE)
      if (!m) continue
      const id = m[1]
      if (seen.has(id)) {
        errors.push(`prd.md: duplicate AC id: ${id}`)
      } else {
        seen.add(id)
        acIds.push(id)
      }
    }
  }

  return { errors, warnings, acIds, isV2: true }
}

/** Visible text of a node, skipping <script>/<style> and (optionally) <h2> headings. */
function htmlText(node: { childNodes: unknown[] }, skipH2 = false): string {
  let out = ''
  for (const child of node.childNodes as Array<{ nodeType: number; rawText: string }>) {
    if (child.nodeType === NodeType.TEXT_NODE) {
      out += ` ${child.rawText}`
    } else if (child.nodeType === NodeType.ELEMENT_NODE) {
      const el = child as unknown as HTMLElement
      const tag = el.tagName.toLowerCase()
      if (tag === 'script' || tag === 'style' || (skipH2 && tag === 'h2')) continue
      out += ` ${htmlText(el)}`
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Validate an HTML PRD (`prd.html`, schema v2) against the same rules as the markdown validator. */
export function validatePrdHtml(content: string): PrdResult {
  const errors: string[] = []
  const warnings: string[] = []
  const acIds: string[] = []
  const F = 'prd.html'

  const root = parseHtml(content)
  const meta = (name: string): string | undefined =>
    root.querySelector(`meta[name="${name}"]`)?.getAttribute('content')?.trim()

  if (meta('conductor:schema-version') !== '2') {
    errors.push(`${F}: missing <meta name="conductor:schema-version" content="2">`)
    return { errors, warnings, acIds, isV2: false }
  }
  if (meta('conductor:doc-type') !== 'prd') {
    errors.push(`${F}: missing <meta name="conductor:doc-type" content="prd">`)
  }

  // Sections: present, in order, each with an <h2>.
  const sections = root.querySelectorAll('section[data-prd-section]')
  const byName = new Map<string, HTMLElement>()
  for (const sec of sections) {
    const name = sec.getAttribute('data-prd-section') ?? ''
    if (!byName.has(name)) byName.set(name, sec)
  }
  for (const [name, label] of HTML_REQUIRED_SECTIONS) {
    const sec = byName.get(name)
    if (!sec) {
      errors.push(`${F}: missing required section: ${label}`)
      continue
    }
    if (!sec.querySelector('h2')) {
      errors.push(`${F}: section ${label}: missing <h2> heading`)
    }
    if (HTML_NONEMPTY_SECTIONS.has(name) && htmlText(sec, true) === '' && !sec.querySelector('img, svg, table')) {
      errors.push(`${F}: section ${label}: empty — write entries or <p><em>None.</em></p>`)
    }
  }
  const requiredNames: readonly string[] = HTML_REQUIRED_SECTIONS.map(([n]) => n)
  const seenOrder = sections
    .map(sec => sec.getAttribute('data-prd-section') ?? '')
    .filter((n, i, arr) => requiredNames.includes(n) && arr.indexOf(n) === i)
  const expectedOrder = requiredNames.filter(n => seenOrder.includes(n))
  if (seenOrder.join('|') !== expectedOrder.join('|')) {
    errors.push(`${F}: sections out of order: expected ${requiredNames.join(', ')}`)
  }

  // Features and acceptance criteria.
  const featuresRoot = byName.get('features') ?? root
  const seenFeatures = new Set<string>()
  const seenAcs = new Set<string>()
  for (const art of featuresRoot.querySelectorAll('article[data-feature]')) {
    const fid = (art.getAttribute('data-feature') ?? '').trim()
    if (!FEATURE_ID_REGEX.test(fid)) {
      errors.push(`${F}: feature ${fid || '?'}: malformed feature id (expected P0-1, P1-2, ...)`)
      continue
    }
    if (seenFeatures.has(fid)) errors.push(`${F}: duplicate feature id: ${fid}`)
    seenFeatures.add(fid)
    const priority = fid.slice(0, 2)

    if (!art.querySelector('h3')) errors.push(`${F}: feature ${fid}: missing <h3> heading`)

    if (priority === 'P0') {
      const fields = new Set(
        art.querySelectorAll('dt').map(dt => htmlText(dt).replace(/:$/, '').trim().toLowerCase())
      )
      for (const field of HTML_P0_FIELDS) {
        if (!fields.has(field.toLowerCase())) {
          errors.push(`${F}: feature ${fid}: missing required field: ${field}`)
        }
      }
      if (!art.querySelector('ul[data-acs]')) {
        errors.push(`${F}: feature ${fid}: missing required field: Acceptance Criteria`)
      }
    }

    for (const li of art.querySelectorAll('ul[data-acs] > li')) {
      if (!li.hasAttribute('data-ac')) {
        errors.push(`${F}: feature ${fid}: acceptance criterion missing data-ac: ${htmlText(li).slice(0, 60)}`)
      }
    }
    for (const li of art.querySelectorAll('[data-ac]')) {
      const id = (li.getAttribute('data-ac') ?? '').trim()
      if (!AC_ID_REGEX.test(id)) {
        errors.push(`${F}: feature ${fid}: malformed acceptance criterion id: ${id || '(empty)'}`)
        continue
      }
      if (!id.startsWith(`AC-${fid}.`)) {
        errors.push(`${F}: feature ${fid}: AC ${id} does not belong to this feature`)
      }
      if (seenAcs.has(id)) {
        errors.push(`${F}: duplicate AC id: ${id}`)
      } else {
        seenAcs.add(id)
        acIds.push(id)
      }
    }
  }

  // Unfinished: /conductor:prd starts from a skeleton whose sections hold `class="pending"` lines and
  // whose metas hold brace placeholders. Warnings, so a PRD mid-interview still lints, but never clean.
  const pending = root
    .querySelectorAll('section[data-prd-section]')
    .filter(sec => sec.querySelector('.pending'))
    .map(sec => sec.getAttribute('data-prd-section') ?? '?')
  if (pending.length > 0) {
    warnings.push(`${F}: unfinished — sections still pending: ${pending.join(', ')}`)
  }
  if (/[{}]/.test(meta('conductor:issue-id') ?? '')) {
    warnings.push(`${F}: <meta name="conductor:issue-id"> still holds a placeholder`)
  }
  if (seenFeatures.size === 0) {
    warnings.push(`${F}: no features (<article data-feature>)`)
  } else if (acIds.length === 0) {
    warnings.push(`${F}: no acceptance criteria (<li data-ac>)`)
  }

  // Contents: the template's outline is built from a <nav data-prd-toc>; without it a long PRD has no
  // navigation in Conductor's review panel. A warning, not an error: older PRDs predate it.
  if (!root.querySelector('nav[data-prd-toc]')) {
    warnings.push(
      `${F}: no contents nav (<nav class="toc" data-prd-toc>); add the outline with the contents upgrade in /conductor:prd`
    )
  }

  // Self-containment: Conductor renders the page with connect-src 'none'.
  for (const script of root.querySelectorAll('script')) {
    const src = script.getAttribute('src')
    if (src) {
      let origin = ''
      try {
        origin = new URL(src).origin
      } catch {
        origin = ''
      }
      if (!HTML_SCRIPT_ORIGINS.has(origin)) {
        warnings.push(
          `${F}: script src ${src} is not from an allowed CDN (${[...HTML_SCRIPT_ORIGINS].map(o => o.replace('https://', '')).join(', ')})`
        )
      }
    }
    const code = script.innerHTML
    if (/window\.claude\b/.test(code)) {
      warnings.push(`${F}: script uses window.claude, which is unavailable in Conductor`)
    }
    if (/\bwindow\.open\s*\(/.test(code)) {
      warnings.push(`${F}: script calls window.open, but the sandbox blocks popups (use a plain https link)`)
    }
    if (/\bfetch\s*\(|XMLHttpRequest/.test(code)) {
      warnings.push(`${F}: script makes network requests, which Conductor blocks (connect-src 'none')`)
    }
  }

  return { errors, warnings, acIds, isV2: true }
}

interface Feature {
  heading: string
  priority: string | null
  body: string[]
}

function collectFeatures(lines: string[]): Feature[] {
  const features: Feature[] = []
  let currentPriority: string | null = null
  let current: Feature | null = null

  const flush = () => {
    if (current) {
      features.push(current)
      current = null
    }
  }

  for (const line of lines) {
    const h3 = line.match(/^### (.+)$/)
    if (h3) {
      flush()
      const m = h3[1].trim().match(/^(P\d+)\b/)
      currentPriority = m ? m[1] : null
      continue
    }
    const h4 = line.match(/^#### (.+)$/)
    if (h4) {
      flush()
      if (currentPriority) {
        current = { heading: h4[1].trim(), priority: currentPriority, body: [] }
      }
      continue
    }
    const h2 = line.match(/^## (.+)$/)
    if (h2) {
      flush()
      currentPriority = null
      continue
    }
    if (current) {
      current.body.push(line)
    }
  }
  flush()
  return features
}

function collectAcLines(body: string[]): string[] {
  const out: string[] = []
  let inAc = false
  for (const line of body) {
    if (/^- \*\*Acceptance Criteria\*\*/.test(line)) {
      inAc = true
      continue
    }
    if (inAc) {
      // Stop when we hit a non-indented bullet that's a different field (starts with "- **" at column 0)
      if (/^- \*\*/.test(line)) {
        inAc = false
        continue
      }
      // Indented AC lines start with at least two spaces and a dash
      if (/^\s{2,}- /.test(line)) {
        out.push(line.replace(/^\s+/, ''))
      } else if (line.trim() === '') {
        // blank line — keep going (allow blank within block)
        continue
      } else if (/^#{1,4} /.test(line)) {
        inAc = false
      }
    }
  }
  return out
}

export function validateTasks(content: string, prdAcIds: string[]): TasksResult {
  const errors: string[] = []
  const warnings: string[] = []
  const coveredAcs = new Set<string>()

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    errors.push(`tasks.json: invalid JSON: ${msg}`)
    return { errors, warnings, coveredAcs, isV2: false }
  }

  if (typeof parsed !== 'object' || parsed === null) {
    errors.push('tasks.json: top-level value must be an object')
    return { errors, warnings, coveredAcs, isV2: false }
  }

  const root = parsed as Record<string, unknown>
  const schemaVersion = root['schema_version']
  if (schemaVersion !== 2) {
    return { errors, warnings, coveredAcs, isV2: false }
  }

  const prdAcSet = new Set(prdAcIds)
  const epics = Array.isArray(root['epics']) ? (root['epics'] as unknown[]) : []
  for (const epic of epics) {
    if (typeof epic !== 'object' || epic === null) continue
    const e = epic as Record<string, unknown>
    const tasks = Array.isArray(e['tasks']) ? (e['tasks'] as unknown[]) : []
    for (const task of tasks) {
      if (typeof task !== 'object' || task === null) continue
      const t = task as Record<string, unknown>
      const id = typeof t['id'] === 'string' ? (t['id'] as string) : '?'

      const filesOwned = t['files_owned']
      if (!Array.isArray(filesOwned) || filesOwned.length === 0) {
        errors.push(`${id}: missing files_owned`)
      }

      const coversAcs = t['covers_acs']
      if (!Array.isArray(coversAcs) || coversAcs.length === 0) {
        errors.push(`${id}: missing covers_acs`)
      } else {
        for (const ac of coversAcs) {
          if (typeof ac !== 'string') continue
          coveredAcs.add(ac)
          if (!prdAcSet.has(ac)) {
            errors.push(`${id}: covers unknown AC ${ac}`)
          }
        }
      }

      const contract = t['contract']
      if (typeof contract !== 'object' || contract === null) {
        errors.push(`${id}: missing contract.input`)
        errors.push(`${id}: missing contract.output`)
        errors.push(`${id}: missing contract.invariant`)
      } else {
        const c = contract as Record<string, unknown>
        for (const field of ['input', 'output', 'invariant']) {
          const v = c[field]
          if (typeof v !== 'string' || v.trim() === '') {
            errors.push(`${id}: missing contract.${field}`)
          }
        }
      }

      const testPlan = t['test_plan']
      if (!Array.isArray(testPlan) || testPlan.length === 0) {
        errors.push(`${id}: missing test_plan`)
      }
    }
  }

  return { errors, warnings, coveredAcs, isV2: true }
}

/**
 * Lint a PRD (and, when there is one, the Work Item's task list) held in memory. `tasksContent` is null when
 * the Work Item has no task list yet: the PRD is then linted alone.
 */
function lintDocuments(
  issueId: string,
  prdFile: 'prd.html' | 'prd.md',
  prdContent: string,
  tasksContent: string | null,
  otherMarkdown: Array<{ file: string; content: string | null; error?: string }> = [],
  project?: string
): IssueLintResult {
  const useHtml = prdFile === 'prd.html'
  const tasksResult: { ok: boolean; errors: string[] } = { ok: true, errors: [] }
  const warnings: string[] = []

  const prdValidation = useHtml ? validatePrdHtml(prdContent) : validatePrd(prdContent)
  const prdResult = { ok: prdValidation.errors.length === 0, errors: prdValidation.errors }
  warnings.push(...prdValidation.warnings)

  let tasksValidation: TasksResult | null = null
  if (tasksContent !== null) {
    tasksValidation = validateTasks(tasksContent, prdValidation.acIds)
    tasksResult.errors = [...tasksValidation.errors]
    warnings.push(...tasksValidation.warnings)
  }

  // Cross-file coverage check: only when both documents are v2
  if (prdValidation.isV2 && tasksValidation && tasksValidation.isV2) {
    for (const acId of prdValidation.acIds) {
      if (!tasksValidation.coveredAcs.has(acId)) {
        tasksResult.errors.push(`coverage: ${acId} has no covering task`)
      }
    }
  }

  // Every markdown document on the Work Item is checked, the PRD included when it is markdown.
  const markdownDocs = [...otherMarkdown, ...(useHtml ? [] : [{ file: prdFile, content: prdContent }])]
    .sort((a, b) => a.file.localeCompare(b.file))
  const mermaidFindings: { errors: string[]; warnings: string[] } = { errors: [], warnings: [] }
  for (const doc of markdownDocs) {
    if (doc.content === null) {
      mermaidFindings.errors.push(`${doc.file}: ${doc.error ?? 'could not be read'}`)
      continue
    }
    const found = lintDocMermaid(doc.file, doc.content)
    mermaidFindings.errors.push(...found.errors)
    mermaidFindings.warnings.push(...found.warnings)
  }
  const mermaid = {
    ok: mermaidFindings.errors.length === 0,
    errors: mermaidFindings.errors,
    warnings: mermaidFindings.warnings,
  }

  tasksResult.ok = tasksResult.errors.length === 0
  return {
    issueId,
    prdFile,
    prd: prdResult,
    tasks: tasksResult,
    tasksChecked: tasksContent !== null,
    mermaid,
    warnings,
    project,
  }
}

class LintFailure extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message)
  }
}

interface DocumentRow {
  content?: string | null
  contentType?: string | null
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function statusOf(err: unknown): number | undefined {
  return err instanceof ApiError ? err.statusCode : undefined
}

/** Map an API failure to a one-line reason; 404s are handled by each caller. */
function describeApiFailure(err: unknown, what: string): LintFailure {
  const status = statusOf(err)
  if (status === 401) {
    return new LintFailure('Not logged in, or the API key was rejected — run `conductor login`')
  }
  if (status === 403) {
    return new LintFailure('You are not a member of the active project, or lack access to this Work Item')
  }
  if (status !== undefined) {
    return new LintFailure(`Could not read ${what}: the server answered ${status}`)
  }
  const reason = err instanceof Error ? err.message : String(err)
  return new LintFailure(`Could not reach Conductor to read ${what}: ${reason}`)
}

/**
 * A Work Item id passes through; a display id ("COND-60") or bare sequence number ("60") is looked up in the
 * active project. The backend matches on the sequence number alone, so a prefixed ref is checked against the
 * returned display id: "COND-60" must not lint another project's item #60.
 */
async function resolveWorkItemId(ref: string, config: Config): Promise<string> {
  if (UUID_REGEX.test(ref)) return ref
  const project = config.projectName || config.projectId
  let item: { id?: unknown; displayId?: unknown }
  try {
    item = await apiGet<{ id?: unknown; displayId?: unknown }>(
      `/api/v2/projects/${config.projectId}/work-items/by-display/${encodeURIComponent(ref)}`,
      config.apiKey,
      config.apiUrl
    )
  } catch (err) {
    if (statusOf(err) === 404) {
      throw new LintFailure(`Work Item ${ref} not found in project ${project}`)
    }
    throw describeApiFailure(err, `Work Item ${ref}`)
  }
  if (!item || typeof item.id !== 'string') {
    throw new LintFailure(`Work Item ${ref} not found in project ${project}`)
  }
  const dash = ref.lastIndexOf('-')
  if (dash > 0 && typeof item.displayId === 'string') {
    const wanted = ref.slice(0, dash).toLowerCase()
    const actual = item.displayId.slice(0, item.displayId.lastIndexOf('-')).toLowerCase()
    if (wanted !== actual) {
      throw new LintFailure(`${ref} is not in the active project ${project}`)
    }
  }
  return item.id
}

/** The document's text, or null when the Work Item has no document of that name. */
async function fetchDocumentText(workItemId: string, filename: string, config: Config): Promise<string | null> {
  try {
    const doc = await apiGet<DocumentRow>(
      `/api/v2/projects/${config.projectId}/work-items/${workItemId}/documents/by-filename/${encodeURIComponent(filename)}`,
      config.apiKey,
      config.apiUrl
    )
    if (doc.content === null || doc.content === undefined) {
      throw new LintFailure(`${filename} has no readable text content (content type ${doc.contentType ?? 'unknown'})`)
    }
    return doc.content
  } catch (err) {
    if (err instanceof LintFailure) throw err
    if (statusOf(err) === 404) return null
    throw describeApiFailure(err, filename)
  }
}

/** The Work Item's task list as JSON text, or null when it has none (the endpoint answers 404). */
async function fetchTasksText(workItemId: string, config: Config): Promise<string | null> {
  try {
    const tasks = await apiGet<unknown>(
      `/api/v2/projects/${config.projectId}/work-items/${workItemId}/tasks`,
      config.apiKey,
      config.apiUrl
    )
    return JSON.stringify(tasks)
  } catch (err) {
    if (statusOf(err) === 404) return null
    throw describeApiFailure(err, 'the task list')
  }
}

/** The Work Item's other markdown documents, fetched one at a time; a failed fetch becomes an error entry. */
async function fetchOtherMarkdown(
  workItemId: string,
  skip: string,
  config: Config
): Promise<Array<{ file: string; content: string | null; error?: string }>> {
  let listed: Array<{ filename?: string }>
  try {
    listed = await apiGet<Array<{ filename?: string }>>(
      `/api/v2/projects/${config.projectId}/work-items/${workItemId}/documents`,
      config.apiKey,
      config.apiUrl
    )
  } catch (err) {
    // An older server without the list endpoint: lint the PRD alone.
    if (statusOf(err) === 404) {
      process.stderr.write('note: could not list the Work Item\'s documents; markdown mermaid checks cover the PRD only\n')
      return []
    }
    throw describeApiFailure(err, 'the document list')
  }
  const names = [...new Set((Array.isArray(listed) ? listed : []).map(d => d.filename ?? ''))]
    .filter(n => n.toLowerCase().endsWith('.md') && n !== skip)
  const out: Array<{ file: string; content: string | null; error?: string }> = []
  for (const name of names) {
    try {
      const text = await fetchDocumentText(workItemId, name, config)
      out.push(text === null ? { file: name, content: null, error: 'could not be read (not found)' } : { file: name, content: text })
    } catch (err) {
      out.push({ file: name, content: null, error: `could not be read: ${err instanceof Error ? err.message : String(err)}` })
    }
  }
  return out
}

async function lintFromConductor(ref: string, config: Config): Promise<IssueLintResult> {
  const workItemId = await resolveWorkItemId(ref, config)
  // prd.html wins when both exist, as the PRD skill does.
  let prdFile: 'prd.html' | 'prd.md' = 'prd.html'
  let prd = await fetchDocumentText(workItemId, 'prd.html', config)
  if (prd === null) {
    prdFile = 'prd.md'
    prd = await fetchDocumentText(workItemId, 'prd.md', config)
  }
  if (prd === null) {
    throw new LintFailure(
      `Work Item ${ref} has no PRD document (prd.html or prd.md); if it has one, the server may be older than this CLI`
    )
  }
  const tasks = await fetchTasksText(workItemId, config)
  // The PRD is already in hand when it is markdown; it is linted by lintDocuments, so skip it here.
  const others = await fetchOtherMarkdown(workItemId, prdFile === 'prd.md' ? 'prd.md' : '', config)
  return lintDocuments(ref, prdFile, prd, tasks, others, config.projectName || config.projectId)
}

function lintFromFile(filePath: string): IssueLintResult {
  let content: string
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    throw new LintFailure(`Cannot read file ${filePath}`)
  }
  const prdFile = /\.html?$/i.test(filePath) ? 'prd.html' : 'prd.md'
  return lintDocuments(filePath, prdFile, content, null)
}

export function registerLint(program: Command): void {
  program
    .command('lint [issueId]')
    .description('Lint a Work Item\'s PRD and task list from Conductor (or a local file with --file) against schema v2')
    .option('--file <path>', 'Lint a local PRD file (.html or .md) offline, with no login')
    .option('--json', 'Output results as JSON')
    .addHelpText(
      'after',
      `
Examples:
  conductor lint COND-60
  conductor lint 60 --json
  conductor lint --file draft.html`
    )
    .action(async (issueId: string | undefined, options: { json?: boolean; file?: string }) => {
      let result: IssueLintResult
      try {
        if (options.file !== undefined) {
          if (issueId) throw new LintFailure('Pass either a Work Item id or --file, not both')
          result = lintFromFile(options.file)
        } else {
          if (!issueId) throw new LintFailure('Pass a Work Item id (e.g. COND-60) or --file <path>')
          const config = readConfig()
          if (!config) {
            throw new LintFailure('No config found at ~/.conductor/config.json — run `conductor login` first', 78)
          }
          result = await lintFromConductor(issueId, config)
        }
      } catch (err) {
        const failure = err instanceof LintFailure ? err : new LintFailure(err instanceof Error ? err.message : String(err))
        process.stderr.write(`${failure.message}\n`)
        process.exit(failure.exitCode)
        return
      }

      const results = [result]

      if (options.json) {
        const payload = {
          issues: results.map(r => ({
            issueId: r.issueId,
            prd: { ok: r.prd.ok, errors: r.prd.errors },
            tasks: { ok: r.tasks.ok, errors: r.tasks.errors },
            mermaid: { ok: r.mermaid.ok, errors: r.mermaid.errors, warnings: r.mermaid.warnings },
          })),
        }
        process.stdout.write(JSON.stringify(result.project ? { project: result.project, ...payload } : payload, null, 2) + '\n')
        const anyError = results.some(r => !r.prd.ok || !r.tasks.ok || !r.mermaid.ok)
        process.exit(anyError ? 1 : 0)
        return
      }

      let anyError = false
      if (result.project) console.log(`project: ${result.project}`)
      for (const r of results) {
        if (results.length > 1) {
          console.log(`\n${r.issueId}`)
        }

        for (const w of r.warnings) {
          console.log(w)
        }

        if (r.prd.ok && r.prd.errors.length === 0) {
          if (!r.warnings.some(w => w.startsWith(`${r.prdFile}:`))) {
            console.log(`✓ ${r.prdFile}`)
          }
        } else {
          anyError = true
          for (const e of r.prd.errors) {
            console.log(e.startsWith(`${r.prdFile}:`) || e.startsWith('coverage:') ? e : `${r.prdFile}: ${e}`)
          }
        }

        if (!r.tasksChecked) {
          console.log('- tasks: none on this Work Item, PRD linted alone')
        } else if (r.tasks.ok && r.tasks.errors.length === 0) {
          console.log('✓ tasks.json')
        } else {
          anyError = true
          for (const e of r.tasks.errors) {
            console.log(e)
          }
        }

        for (const w of r.mermaid.warnings) {
          console.log(`mermaid: ${w}`)
        }
        if (r.mermaid.ok) {
          if (r.mermaid.warnings.length === 0) {
            console.log('✓ mermaid')
          }
        } else {
          anyError = true
          for (const e of r.mermaid.errors) {
            console.log(`mermaid: ${e}`)
          }
        }
      }

      process.exit(anyError ? 1 : 0)
    })
}
