import { describe, it, expect } from 'vitest'
import type { VersionContent } from '@/lib/document-versions-api'
import { changedSections, sectionsText } from './changedSections'

const read = (n: number, content: string): VersionContent => ({
  version: { number: n, author: { label: 'A' }, source: 'web', createdAt: '2026-12-01T10:00:00Z' }, content,
})

describe('changedSections', () => {
  it('names the heading above an edited paragraph (html)', () => {
    const before = '<h2>Scope</h2><p>one</p><h2>Pricing</h2><p>ten dollars</p>'
    const after = '<h2>Scope</h2><p>one</p><h2>Pricing</h2><p>twelve dollars</p>'
    expect(changedSections(read(1, before), read(2, after), 'html')).toEqual(['Pricing'])
  })

  it('lists each changed section once, in document order', () => {
    const before = '<h1>A</h1><p>x</p><p>y</p><h3>B</h3><p>z</p>'
    const after = '<h1>A</h1><p>x2</p><p>y2</p><h3>B</h3><p>z2</p>'
    expect(changedSections(read(1, before), read(2, after), 'html')).toEqual(['A', 'B'])
  })

  it('uses the old heading for a removed-only block', () => {
    const before = '<h2>Risks</h2><p>keep</p><p>gone entirely</p><h2>Next</h2><p>same</p>'
    const after = '<h2>Risks</h2><p>keep</p><h2>Next</h2><p>same</p>'
    expect(changedSections(read(1, before), read(2, after), 'html')).toEqual(['Risks'])
  })

  it('works on markdown through its rendered form', () => {
    const before = '# Title\n\n## Goals\n\nship it\n\n## Notes\n\nfine'
    const after = '# Title\n\n## Goals\n\nship it now\n\n## Notes\n\nfine'
    expect(changedSections(read(1, before), read(2, after), 'markdown')).toEqual(['Goals'])
  })

  it('names nothing when the document has no headings, nothing changed, or there is no previous version', () => {
    expect(changedSections(read(1, '<p>a</p>'), read(2, '<p>b</p>'), 'html')).toEqual([])
    expect(changedSections(read(1, '<h2>H</h2><p>a</p>'), read(2, '<h2>H</h2><p>a</p>'), 'html')).toEqual([])
    expect(changedSections(null, read(1, '<h2>H</h2><p>a</p>'), 'html')).toEqual([])
  })
})

describe('sectionsText', () => {
  it('says what one section was edited, counts several, and says nothing for none', () => {
    expect(sectionsText([])).toBeUndefined()
    expect(sectionsText(['Pricing'])).toBe('edited Pricing')
    expect(sectionsText(['A', 'B', 'C'])).toBe('3 sections')
  })

  it('truncates a long heading to about 40 characters', () => {
    const text = sectionsText(['x'.repeat(80)])!
    expect(text.length).toBeLessThanOrEqual('edited '.length + 40)
    expect(text.endsWith('…')).toBe(true)
  })
})
