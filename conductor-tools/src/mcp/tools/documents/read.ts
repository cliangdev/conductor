import type { Config } from '../../config.js'
import { apiGet } from '../../api.js'

interface DocumentRow {
  id?: string
  filename?: string
  contentType?: string | null
  content?: string | null
  contentHash?: string | null
  updatedAt?: string | null
}

export const MAX_RESULT_CHARS = 150_000
export const MAX_LINE_CHARS = 10_000

export const definition = {
  name: 'read_document',
  description: 'Read a Work Item document\'s text and its contentHash (always the whole document\'s hash). Pass that hash as baseContentHash to write_document so the write is refused if someone edited the document meanwhile. Without offset/limit a document up to ~150,000 characters is returned whole and raw; a larger one returns its first part numbered, with partial=true and a notice giving the next offset. offset/limit (1-based line numbers, like Read) return numbered lines (number, tab, line) — the number and tab are not part of the document text and must not be included in edit_document\'s oldText; lines over 10,000 characters are cut. For project docs use read_project_doc.',
  inputSchema: {
    type: 'object',
    properties: {
      issueId: { type: 'string', description: 'Work Item ID' },
      filename: { type: 'string', description: 'Document filename' },
      offset: { type: 'integer', minimum: 1, description: 'First line to return (1-based). Omit to start at line 1' },
      limit: { type: 'integer', minimum: 1, description: 'Number of lines to return. Omit to read to the end (or until the size cap)' },
    },
    required: ['issueId', 'filename'],
  },
  _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARS },
}

function isNotFound(err: unknown): boolean {
  return (err as { status?: number } | null)?.status === 404 ||
    (err instanceof Error && /API error 404\b/.test(err.message))
}

const NOTICE_RESERVE = 1_500

/**
 * Lines of the document, exactly as stored: split on LF only, so a CR of a CRLF line stays at the end of
 * that line (never stripped, so edits match the source). A trailing newline does not add a line; an empty
 * document has 0 lines. Lengths are UTF-16 code units (JS string length).
 */
export function splitLines(content: string): string[] {
  if (content === '') return []
  const lines = content.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function cutLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line
  let end = MAX_LINE_CHARS
  const last = line.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1 // never split a surrogate pair
  return line.slice(0, end)
}

const escapedLength = (s: string) => JSON.stringify(s).length - 2

function numbered(n: number, line: string): string {
  return `${String(n).padStart(6, ' ')}\t${line}`
}

function parsePositiveInt(name: string, v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new Error(`${name} must be an integer of 1 or more`)
  }
  return v
}

function ranged(
  lines: string[],
  start: number,
  wanted: number,
  fixedOverhead: number
): { content: string; first: number; last: number; cutLines: number[]; clipped: boolean } {
  const budget = MAX_RESULT_CHARS - fixedOverhead - NOTICE_RESERVE
  const out: string[] = []
  const cutLines: number[] = []
  let used = 0
  let n = start
  const end = Math.min(lines.length, start + wanted - 1)
  let clipped = false
  for (; n <= end; n++) {
    const raw = lines[n - 1]!
    const text = cutLine(raw)
    const row = numbered(n, text)
    const cost = escapedLength(row) + 2 // + the joining "\n", escaped
    if (used + cost > budget && out.length > 0) { clipped = true; break }
    out.push(row)
    used += cost
    if (text.length < raw.length) cutLines.push(n)
  }
  return { content: out.join('\n'), first: start, last: start + out.length - 1, cutLines, clipped }
}

/**
 * Reads a Work Item document's content and `contentHash` in ONE request, straight from the database row —
 * pass the hash back as `baseContentHash` to write_document so a write made over someone else's edit is
 * refused instead of silently winning. The hash is always the whole document's.
 *
 * Whole read (no offset/limit) that fits in 150,000 characters of serialized result: `content` is the raw
 * stored text. Otherwise (too big, or a range was asked for) `content` is line-numbered like Read
 * (`%6d<TAB>line`, 1-based). The whole serialized result never exceeds 150,000 characters.
 */
export async function readDocument(
  params: { issueId: string; filename: string; offset?: number; limit?: number },
  config: Config
): Promise<Record<string, unknown>> {
  const offset = parsePositiveInt('offset', params.offset)
  const limit = parsePositiveInt('limit', params.limit)
  let doc: DocumentRow
  try {
    doc = await apiGet<DocumentRow>(
      `/api/v2/projects/${config.projectId}/work-items/${params.issueId}/documents/by-filename/${encodeURIComponent(params.filename)}`,
      config
    )
  } catch (err) {
    if (isNotFound(err)) {
      throw new Error(
        `Document "${params.filename}" was not found. Either it does not exist on Work Item ${params.issueId}, ` +
          `or that Work Item id is wrong or not accessible to you, or the server is older than this CLI and has no ` +
          `by-filename read. Do not assume the document is missing.`
      )
    }
    throw err
  }
  if (doc.content === null || doc.content === undefined) {
    throw new Error(
      `"${params.filename}" has no readable text content (content type ${doc.contentType ?? 'unknown'})`
    )
  }
  return windowText(
    doc.content,
    {
      documentId: doc.id,
      filename: doc.filename,
      contentType: doc.contentType,
      contentHash: doc.contentHash ?? null,
      updatedAt: doc.updatedAt ?? null,
      // A name the document had before a rename opens it; the result shows what it is called now.
      ...(doc.filename && doc.filename !== params.filename ? { renamedFrom: params.filename } : {}),
    },
    { offset, limit },
    'read_document'
  )
}

/**
 * Applies read_document's window to already-fetched text: the whole raw text when it fits the cap and no range
 * was asked for, otherwise numbered lines with `partial`/`nextOffset`. `meta` is merged into every result;
 * `toolName` is the tool the "continue" notice tells the agent to call again.
 */
export function windowText(
  text: string,
  meta: Record<string, unknown>,
  range: { offset?: number; limit?: number },
  toolName: string
): Record<string, unknown> {
  const { offset, limit } = range
  const lines = splitLines(text)
  const totalLines = lines.length
  const base = { ...meta, totalLines }

  if (offset === undefined && limit === undefined) {
    const whole = { ...base, content: text }
    if (JSON.stringify(whole).length <= MAX_RESULT_CHARS) return whole
  }

  const start = offset ?? 1
  if (start > totalLines) {
    return {
      ...base,
      content: '',
      notice: `offset ${start} is past the last line; the document has ${totalLines} line(s). Nothing returned.`,
    }
  }
  const overhead = JSON.stringify({ ...base, content: '', partial: true, notice: '' }).length
  const r = ranged(lines, start, limit ?? totalLines, overhead)
  const notes: string[] = []
  if (r.clipped) {
    notes.push(
      `PARTIAL: returned lines ${r.first}-${r.last} of ${totalLines} (size cap of ${MAX_RESULT_CHARS} characters). ` +
        `Call ${toolName} again with offset=${r.last + 1} to continue.`
    )
  } else if (offset === undefined && limit === undefined) {
    notes.push(`Returned lines ${r.first}-${r.last} of ${totalLines}.`)
  }
  if (r.cutLines.length > 0) {
    const shown = r.cutLines.slice(0, 20).join(', ') + (r.cutLines.length > 20 ? ', ...' : '')
    notes.push(
      `Line(s) ${shown} exceed ${MAX_LINE_CHARS} characters and were cut to the first ${MAX_LINE_CHARS}; ` +
        `the rest of such a line cannot be read by line range.`
    )
  }
  const result: Record<string, unknown> = { ...base, content: r.content }
  if (r.clipped) {
    result['partial'] = true
    result['nextOffset'] = r.last + 1
  }
  if (notes.length > 0) result['notice'] = notes.join(' ')
  return result
}

export const handler = (params: Record<string, unknown>, config: Config) =>
  readDocument(
    {
      issueId: params['issueId'] as string,
      filename: params['filename'] as string,
      offset: params['offset'] as number | undefined,
      limit: params['limit'] as number | undefined,
    },
    config
  )
