import { describe, it, expect } from 'vitest'
import { resolveLinkedDoc } from './tabLink'

const doc = (id: string, filename: string, pastFilenames?: string[]) => ({
  id, filename, contentType: 'text/markdown', pastFilenames,
})

describe('resolveLinkedDoc with past names (TP-37)', () => {
  it('?doc=notes.md opens the document now named meeting-notes.md', () => {
    const docs = [doc('d1', 'meeting-notes.md', ['notes.md']), doc('d2', 'other.md')]
    expect(resolveLinkedDoc(docs, 'notes.md')?.id).toBe('d1')
  })

  it('a current filename wins over another document\'s past name', () => {
    const docs = [doc('d1', 'meeting-notes.md', ['notes.md']), doc('d2', 'notes.md')]
    expect(resolveLinkedDoc(docs, 'notes.md')?.id).toBe('d2')
  })

  it('an id wins over any name', () => {
    const docs = [doc('notes.md', 'x.md'), doc('d1', 'y.md', ['notes.md'])]
    expect(resolveLinkedDoc(docs, 'notes.md')?.id).toBe('notes.md')
  })

  it('a name no document ever had resolves to nothing', () => {
    expect(resolveLinkedDoc([doc('d1', 'a.md', ['b.md'])], 'c.md')).toBeNull()
  })

  it('a past name of a document that is not markdown or HTML opens nothing', () => {
    const png = { id: 'd1', filename: 'b.png', contentType: 'image/png', pastFilenames: ['a.png'] }
    expect(resolveLinkedDoc([png], 'a.png')).toBeNull()
  })
})
