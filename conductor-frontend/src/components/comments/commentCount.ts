import type { Comment } from './types'

/**
 * How many comments a thread holds: the comment that starts it plus its replies. Counts shown to readers
 * ("Comments · 12", "Whole document · 4") add these up, as GitHub and Confluence do; the ‹ › stepper counts threads.
 */
export const commentsIn = (thread: Comment): number => 1 + (thread.replies?.length ?? 0)

/** Comments in a list of rail entries, where a draft not yet saved is one comment. */
export const commentsInEntries = (entries: ReadonlyArray<{ kind: string; comment?: Comment }>): number =>
  entries.reduce((n, e) => n + (e.kind === 'draft' || !e.comment ? 1 : commentsIn(e.comment)), 0)
