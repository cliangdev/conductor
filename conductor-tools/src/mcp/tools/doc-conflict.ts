/**
 * A 409 on a document write that carried `baseContentHash` means someone changed the document since the
 * caller read it. Re-raise it with the instruction an agent needs; any other error passes through.
 * Duck-typed on `status` so it works for any error from the API client.
 */
export function conflictAsClearError(err: unknown): unknown {
  if (err instanceof Error && (err as { status?: number }).status === 409) {
    return new Error(
      'Document changed since you read it — read it again, redo your edit on the new content, then write once more.'
    )
  }
  return err
}

/**
 * `edit_document`'s 409, with the filename and both hashes so the agent can see what moved. The server sends no
 * current hash when the document was deleted or a create raced, so then the message says so instead of naming one.
 */
export function editConflictAsClearError(err: unknown, filename: string, baseContentHash: string): unknown {
  if (!(err instanceof Error) || (err as { status?: number }).status !== 409) return err
  const current = (err as { currentContentHash?: unknown }).currentContentHash
  const what =
    typeof current === 'string' && current
      ? `you read ${baseContentHash}, it is now ${current}`
      : `you read ${baseContentHash}; it may since have been deleted or recreated`
  return new Error(`${filename} changed since you read it (${what}). Read it again and redo the edit.`)
}
