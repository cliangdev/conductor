import type { ApiError } from '@/lib/api'

/**
 * The filename a refused document write says the document has now (COND-193): the name that was written to is one the
 * document had before a rename. Null for any other error. Nothing was written when the server says so.
 */
export function currentFilenameOf(err: unknown): string | null {
  const { status, extensions } = err as Partial<ApiError>
  const current = extensions?.currentFilename
  return status === 409 && typeof current === 'string' && current ? current : null
}
