const CONFLICT_MESSAGE =
  'Document changed since you read it — read it again, redo your edit on the new content, then write once more.'
// Same wording as the in-app agent tool (CommentToolProvider), so both kinds of agent hear the same thing.
const DOCUMENT_GONE_MESSAGE =
  'That document no longer exists, so nothing was written. To create it, call write_document again without baseContentHash.'
const CREATED_MEANWHILE_MESSAGE =
  'Someone else created that document at the same moment, so nothing was written. Call read_document for it, then call write_document again with the contentHash it returns as baseContentHash.'

const BASE_HASH_REQUIRED_WRITE_MESSAGE =
  'This document already has content and may have changed hands, so nothing was written. Call read_document for it first, then write again with the contentHash it returns as baseContentHash.'

/**
 * A 428 (the document already has content and the write sent no base hash) says the document changed hands and
 * to read it first. A 409 on a document write that carried `baseContentHash` means someone changed the document since the
 * caller read it. Re-raise it with the instruction an agent needs; any other error passes through.
 * Duck-typed on `status` so it works for any error from the API client.
 *
 * A Work Item document write passes `sentBaseHash`: its 409 then carries `currentContentHash` when the document
 * changed, and carries none when the document is gone (the caller held a hash) or a concurrent create won (the
 * caller held none), so read-again would be wrong advice. Callers that omit it keep the single message.
 */
export function conflictAsClearError(err: unknown, opts?: { sentBaseHash: boolean; filename?: string }): unknown {
  if (err instanceof Error && (err as { status?: number }).status === 428) return new Error(BASE_HASH_REQUIRED_WRITE_MESSAGE)
  if (!(err instanceof Error) || (err as { status?: number }).status !== 409) return err
  const renamed = renamedTo(err)
  if (renamed && opts?.filename) {
    return new Error(
      `${opts.filename} was renamed to ${renamed}, so nothing was written. Call read_document for ${renamed}, ` +
        `then call write_document with that filename and the contentHash it returns as baseContentHash.`
    )
  }
  const current = (err as { currentContentHash?: unknown }).currentContentHash
  if (!opts || (typeof current === 'string' && current)) return new Error(CONFLICT_MESSAGE)
  return new Error(opts.sentBaseHash ? DOCUMENT_GONE_MESSAGE : CREATED_MEANWHILE_MESSAGE)
}

/** The document's current name when a 409 says the filename sent is one it had before a rename. */
function renamedTo(err: Error): string | undefined {
  const current = (err as { currentFilename?: unknown }).currentFilename
  return typeof current === 'string' && current ? current : undefined
}

/**
 * `edit_document`'s 409, with the filename and both hashes so the agent can see what moved. The server sends no
 * current hash when the document was deleted or a create raced, so then the message says so instead of naming one.
 */
export function editConflictAsClearError(err: unknown, filename: string, baseContentHash: string): unknown {
  if (!(err instanceof Error) || (err as { status?: number }).status !== 409) return err
  const renamed = renamedTo(err)
  if (renamed) {
    return new Error(
      `${filename} was renamed to ${renamed}, so nothing was saved. Call read_document for ${renamed}, ` +
        `then call edit_document with that filename and the contentHash it returns as baseContentHash.`
    )
  }
  const current = (err as { currentContentHash?: unknown }).currentContentHash
  const what =
    typeof current === 'string' && current
      ? `you read ${baseContentHash}, it is now ${current}`
      : `you read ${baseContentHash}; it may since have been deleted or recreated`
  return new Error(`${filename} changed since you read it (${what}). Read it again and redo the edit.`)
}

const PROJECT_DOC_BASE_HASH_REQUIRED_MESSAGE =
  'This doc already exists and may have changed hands, so nothing was written. Call read_project_doc for it first, then call write_project_doc again with the contentHash it returns as baseContentHash.'
const PROJECT_DOC_CONFLICT_MESSAGE =
  'The doc changed since you read it, so nothing was written. Call read_project_doc to read it again, redo your edit on the new content, then call write_project_doc with the new contentHash as baseContentHash.'

/** The 428 and 409 of a Project Doc overwrite, explained for an agent in terms of the project-doc tools. */
export function projectDocConflictAsClearError(err: unknown): unknown {
  const status = err instanceof Error ? (err as { status?: number }).status : undefined
  if (status === 428) return new Error(PROJECT_DOC_BASE_HASH_REQUIRED_MESSAGE)
  if (status === 409) return new Error(PROJECT_DOC_CONFLICT_MESSAGE)
  return err
}
