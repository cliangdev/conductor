import { describe, it, expect } from 'vitest'
import { conflictAsClearError, editConflictAsClearError } from '../mcp/tools/doc-conflict.js'
import { ApiError } from '../mcp/api.js'

/**
 * TP-175 / AC-P0-5.8. The server's 409 for a write to a past name of a renamed document now carries the renamed
 * document's `currentContentHash` as well as `currentFilename`. Clients before 0.79.0 know nothing of `currentFilename`
 * and read a 409 without a hash as "the document no longer exists", telling the agent to write again without a hash
 * (which would create a duplicate under the old name). These are those clients' functions, copied unchanged from
 * `origin/main`'s `src/mcp/tools/doc-conflict.ts`, with the wording they really use.
 */
const CONFLICT_MESSAGE =
  'Document changed since you read it — read it again, redo your edit on the new content, then write once more.'
const DOCUMENT_GONE_MESSAGE =
  'That document no longer exists, so nothing was written. To create it, call write_document again without baseContentHash.'
const CREATED_MEANWHILE_MESSAGE =
  'Someone else created that document at the same moment, so nothing was written. Call read_document for it, then call write_document again with the contentHash it returns as baseContentHash.'
const BASE_HASH_REQUIRED_WRITE_MESSAGE =
  'This document already has content and may have changed hands, so nothing was written. Call read_document for it first, then write again with the contentHash it returns as baseContentHash.'

function oldConflictAsClearError(err: unknown, opts?: { sentBaseHash: boolean }): unknown {
  if (err instanceof Error && (err as { status?: number }).status === 428) return new Error(BASE_HASH_REQUIRED_WRITE_MESSAGE)
  if (!(err instanceof Error) || (err as { status?: number }).status !== 409) return err
  const current = (err as { currentContentHash?: unknown }).currentContentHash
  if (!opts || (typeof current === 'string' && current)) return new Error(CONFLICT_MESSAGE)
  return new Error(opts.sentBaseHash ? DOCUMENT_GONE_MESSAGE : CREATED_MEANWHILE_MESSAGE)
}

function oldEditConflictAsClearError(err: unknown, filename: string, baseContentHash: string): unknown {
  if (!(err instanceof Error) || (err as { status?: number }).status !== 409) return err
  const current = (err as { currentContentHash?: unknown }).currentContentHash
  const what =
    typeof current === 'string' && current
      ? `you read ${baseContentHash}, it is now ${current}`
      : `you read ${baseContentHash}; it may since have been deleted or recreated`
  return new Error(`${filename} changed since you read it (${what}). Read it again and redo the edit.`)
}

const renamedNow = () =>
  new ApiError(409, 'This document was renamed to log.md', { currentFilename: 'log.md', currentContentHash: 'renamed-hash' })
const renamedBefore = () => new ApiError(409, 'This document was renamed to log.md', { currentFilename: 'log.md' })

describe('a client before 0.79.0 meeting the 409 for a renamed document', () => {
  it('used to be told the document is gone (the bug the hash prevents)', () => {
    const msg = (oldConflictAsClearError(renamedBefore(), { sentBaseHash: true }) as Error).message
    expect(msg).toBe(DOCUMENT_GONE_MESSAGE)
  })

  it('write_document is now told it changed and to read it again, never to write without a hash', () => {
    const msg = (oldConflictAsClearError(renamedNow(), { sentBaseHash: true }) as Error).message
    expect(msg).toBe(CONFLICT_MESSAGE)
    expect(msg).not.toContain('no longer exists')
    expect(msg).not.toContain('without baseContentHash')
  })

  it('edit_document is now told it changed and to read it again, naming the hash', () => {
    const msg = (oldEditConflictAsClearError(renamedNow(), 'notes.md', 'old-hash') as Error).message
    expect(msg).toBe('notes.md changed since you read it (you read old-hash, it is now renamed-hash). Read it again and redo the edit.')
    expect(msg).not.toContain('deleted')
  })
})

describe('the current client on the same 409', () => {
  it('looks at the new name first, for write_document and edit_document', () => {
    const write = (conflictAsClearError(renamedNow(), { sentBaseHash: true, filename: 'notes.md' }) as Error).message
    const edit = (editConflictAsClearError(renamedNow(), 'notes.md', 'old-hash') as Error).message
    expect(write).toContain('notes.md was renamed to log.md')
    expect(edit).toContain('notes.md was renamed to log.md')
  })
})
