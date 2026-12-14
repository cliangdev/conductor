import { describe, it, expect } from 'vitest'
import type { Comment } from './types'
import { commentsIn, commentsInEntries } from './commentCount'

const thread = (replies: number) => ({ replies: Array.from({ length: replies }, (_, i) => ({ id: `r${i}` })) }) as unknown as Comment

describe('comment counts include replies', () => {
  it('a thread is its first comment plus its replies', () => {
    expect(commentsIn(thread(0))).toBe(1)
    expect(commentsIn(thread(3))).toBe(4)
  })

  it('a list of entries adds up every thread, and a draft is one comment', () => {
    expect(commentsInEntries([
      { kind: 'thread', comment: thread(1) },
      { kind: 'thread', comment: thread(0) },
      { kind: 'draft' },
    ])).toBe(4)
    expect(commentsInEntries([])).toBe(0)
  })
})
