import { Blob } from 'node:buffer'
import type { Config } from './config.js'
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '../lib/version.js'

/** One field-scoped validation failure, as a Brand Kit 422 (`FieldValidationProblem`) reports it. */
export interface ApiFieldError {
  field?: string
  message: string
}

/** One rule-scoped validation failure, as a Creative 422 reports it. */
export interface ApiViolation {
  field?: string
  ruleId?: string
  message: string
}

/**
 * An HTTP error from the Conductor API. `message` is the server's own sentence — an RFC 7807
 * problem's `detail`, falling back to `title`, falling back to the raw response body — so a caller
 * can relay it to a person without re-parsing JSON. `status`, `code`, `detail` and `title` are kept
 * as fields for callers that need to branch on more than the message. `fieldErrors`/`violations` are
 * kept too, verbatim from the problem body, when the endpoint's 422 shape carries them — so a caller
 * can format its own per-field message instead of re-parsing `message` as JSON (it usually isn't).
 */
export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly detail?: string
  readonly title?: string
  readonly fieldErrors?: ApiFieldError[]
  readonly violations?: ApiViolation[]
  /** The document's current hash, carried by a document-write 409 (RFC 7807 extension property). */
  readonly currentContentHash?: string
  /** A document-write 409 for a past name: the document's name now (it was renamed). */
  readonly currentFilename?: string
  /** A wiki write or restore 409's `conflicts` (path, currentVersion, currentContent), RFC 7807 extension property. */
  readonly conflicts?: unknown[]

  constructor(
    status: number,
    message: string,
    opts: {
      code?: string
      detail?: string
      title?: string
      fieldErrors?: ApiFieldError[]
      violations?: ApiViolation[]
      currentContentHash?: string
      currentFilename?: string
      conflicts?: unknown[]
    } = {}
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = opts.code
    this.detail = opts.detail
    this.title = opts.title
    this.fieldErrors = opts.fieldErrors
    this.violations = opts.violations
    this.currentContentHash = opts.currentContentHash
    this.currentFilename = opts.currentFilename
    this.conflicts = opts.conflicts
  }
}

function asFieldErrors(value: unknown): ApiFieldError[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((v): v is ApiFieldError => !!v && typeof v === 'object' && typeof (v as ApiFieldError).message === 'string')
}

function asViolations(value: unknown): ApiViolation[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((v): v is ApiViolation => !!v && typeof v === 'object' && typeof (v as ApiViolation).message === 'string')
}

/**
 * Parses a non-ok response body as an RFC 7807 problem (`{ type, title, status, detail, code? }`) when
 * possible, otherwise treats it as plain text. Never throws — a body that is neither is just "no detail".
 * Also lifts `fieldErrors`/`violations` off the body when present, cheaply — no extra parsing pass, just
 * reading two more keys off the object already parsed for `detail`/`title`/`code`.
 */
async function parseProblem(
  response: Response
): Promise<{
  message: string
  code?: string
  detail?: string
  title?: string
  fieldErrors?: ApiFieldError[]
  violations?: ApiViolation[]
  currentContentHash?: string
  currentFilename?: string
  conflicts?: unknown[]
}> {
  const text = await response.text().catch(() => '')
  if (text) {
    try {
      const body = JSON.parse(text) as Record<string, unknown>
      const detail = typeof body['detail'] === 'string' ? body['detail'] : undefined
      const title = typeof body['title'] === 'string' ? body['title'] : undefined
      const code = typeof body['code'] === 'string' ? body['code'] : undefined
      const fieldErrors = asFieldErrors(body['fieldErrors'])
      const violations = asViolations(body['violations'])
      const currentContentHash = typeof body['currentContentHash'] === 'string' ? body['currentContentHash'] : undefined
      const currentFilename = typeof body['currentFilename'] === 'string' ? body['currentFilename'] : undefined
      const conflicts = Array.isArray(body['conflicts']) ? (body['conflicts'] as unknown[]) : undefined
      const message = detail || title || text
      return { message, code, detail, title, fieldErrors, violations, currentContentHash, currentFilename, conflicts }
    } catch {
      // Not JSON — the raw text is the only detail there is.
      return { message: text }
    }
  }
  return { message: `${response.status} ${response.statusText}`.trim() }
}

async function requestWithStatus<T>(
  method: string,
  urlPath: string,
  body: unknown | undefined,
  config: Config
): Promise<{ data: T; status: number }> {
  const url = `${config.apiUrl}${urlPath}`
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    'Content-Type': 'application/json',
    [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE,
  }

  const response = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  if (!response.ok) {
    const problem = await parseProblem(response)
    throw new ApiError(response.status, problem.message, problem)
  }

  // 204 as well as DELETE: an endpoint that answers "done, nothing to say" (e.g. confirming an upload)
  // has no body to parse, and calling .json() on it throws.
  if (method === 'DELETE' || response.status === 204) {
    return { data: undefined as T, status: response.status }
  }

  return { data: (await response.json()) as T, status: response.status }
}

async function request<T>(
  method: string,
  urlPath: string,
  body: unknown | undefined,
  config: Config
): Promise<T> {
  return (await requestWithStatus<T>(method, urlPath, body, config)).data
}

/**
 * True for a permanent client error (HTTP 4xx) surfaced by {@link request}. These are not transient — a
 * validation/permission/not-found failure will never succeed on retry — so callers must NOT queue them for
 * offline replay; surface the message instead.
 */
export function isClientError(err: unknown): boolean {
  if (err instanceof ApiError) return err.status >= 400 && err.status < 500
  // Fallback for an error that didn't come through requestWithStatus (e.g. a caller-constructed Error).
  return err instanceof Error && /API error 4\d\d\b/.test(err.message)
}

export async function apiGet<T>(urlPath: string, config: Config): Promise<T> {
  return request<T>('GET', urlPath, undefined, config)
}

export async function apiPost<T>(urlPath: string, body: unknown, config: Config): Promise<T> {
  return request<T>('POST', urlPath, body, config)
}

/** Like {@link apiPost}, but also returns the response status -- for the rare caller that needs to
 *  distinguish e.g. 201 (created) from 200 (claim-or-return hit an existing row) in the response body. */
export async function apiPostWithStatus<T>(
  urlPath: string,
  body: unknown,
  config: Config
): Promise<{ data: T; status: number }> {
  return requestWithStatus<T>('POST', urlPath, body, config)
}

export async function apiPatch<T>(urlPath: string, body: unknown, config: Config): Promise<T> {
  return request<T>('PATCH', urlPath, body, config)
}

export async function apiPut<T>(urlPath: string, body: unknown, config: Config): Promise<T> {
  return request<T>('PUT', urlPath, body, config)
}

/** Like {@link apiPut}, but also returns the response status (201 created vs 200 updated). */
export async function apiPutWithStatus<T>(
  urlPath: string,
  body: unknown,
  config: Config
): Promise<{ data: T; status: number }> {
  return requestWithStatus<T>('PUT', urlPath, body, config)
}

export async function apiDelete(urlPath: string, config: Config): Promise<void> {
  await request<void>('DELETE', urlPath, undefined, config)
}

/**
 * PUTs raw bytes to an absolute upload URL — a signed bucket URL, or the backend's local passthrough.
 * Deliberately sends no Authorization header: the URL itself is the capability, and a bucket signature is
 * computed over an exact header set, so an extra one invalidates it.
 */
export async function putBytes(
  url: string,
  contentType: string,
  bytes: Uint8Array
): Promise<void> {
  // Copy into a plain ArrayBuffer: the incoming view may be a slice of a pooled Node Buffer.
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)

  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: buffer,
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Upload PUT failed ${response.status}: ${text}`)
  }
}

/**
 * POSTs a single file as multipart/form-data. Deliberately does not set Content-Type: fetch has to
 * generate it itself so the multipart boundary matches the body it builds.
 */
export async function apiPostFile<T>(
  urlPath: string,
  file: { fieldName: string; filename: string; contentType: string; bytes: Uint8Array },
  config: Config
): Promise<T> {
  // Copy into a plain ArrayBuffer: the incoming view may be backed by a pooled Node Buffer, which is
  // both a type mismatch for Blob and a slice of a larger allocation.
  const buffer = new ArrayBuffer(file.bytes.byteLength)
  new Uint8Array(buffer).set(file.bytes)

  const form = new FormData()
  form.append(
    file.fieldName,
    new Blob([buffer], { type: file.contentType }) as unknown as globalThis.Blob,
    file.filename
  )

  const response = await fetch(`${config.apiUrl}${urlPath}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}` },
    body: form,
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`API error ${response.status}: ${text}`)
  }

  return (await response.json()) as T
}
