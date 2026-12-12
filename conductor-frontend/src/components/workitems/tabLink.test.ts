import { describe, it, expect, vi, afterEach } from 'vitest'
import { readTabLink, resolveLinkedDoc, tabLinkUrl, writeTabLink } from './tabLink'

const BASE = 'http://localhost/app/projects/p1/engineering/issues/ENG-1'

const DOCS = [
  { id: 'd1', filename: 'prd.md', contentType: 'text/markdown' },
  { id: 'd2', filename: 'design.html', contentType: 'text/html' },
  { id: 'd3', filename: 'spec.pdf', contentType: 'application/pdf' },
]

afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('readTabLink', () => {
  it('reads ?doc= as the filename (A1)', () => {
    expect(readTabLink('?doc=design.md')).toEqual({ doc: 'design.md', tab: null })
  })

  it('decodes a filename with spaces, brackets and unicode, and round-trips it (A2)', () => {
    for (const name of ['Design v2 (final).md', 'résumé – notes.md', 'a&b=c?.md']) {
      const url = tabLinkUrl(BASE, { doc: name })
      expect(readTabLink(new URL(url, BASE).search).doc).toBe(name)
    }
    expect(readTabLink('?doc=Design%20v2%20(final).md').doc).toBe('Design v2 (final).md')
  })

  it('accepts only the linkable tabs (A3)', () => {
    expect(readTabLink('?tab=activity').tab).toBe('activity')
    expect(readTabLink('?tab=plan').tab).toBe('plan')
    expect(readTabLink('?tab=bogus').tab).toBeNull()
    expect(readTabLink('?tab=').tab).toBeNull()
    expect(readTabLink('?doc=').doc).toBeNull()
    expect(readTabLink('')).toEqual({ doc: null, tab: null })
  })
})

describe('resolveLinkedDoc', () => {
  it('finds by id, then by filename; unknown and binary documents resolve to nothing (A4)', () => {
    expect(resolveLinkedDoc(DOCS, 'd2')?.id).toBe('d2')
    expect(resolveLinkedDoc(DOCS, 'prd.md')?.id).toBe('d1')
    expect(resolveLinkedDoc(DOCS, 'missing.md')).toBeNull()
    expect(resolveLinkedDoc(DOCS, 'spec.pdf')).toBeNull()
    expect(resolveLinkedDoc(DOCS, 'd3')).toBeNull()
    expect(resolveLinkedDoc(DOCS, null)).toBeNull()
  })

  it('prefers an id match over a filename match (A5)', () => {
    const docs = [
      { id: 'x', filename: 'notes.md', contentType: 'text/markdown' },
      { id: 'notes.md', filename: 'other.md', contentType: 'text/markdown' },
    ]
    expect(resolveLinkedDoc(docs, 'notes.md')?.id).toBe('notes.md')
  })
})

describe('tabLinkUrl', () => {
  it('sets doc and keeps every other parameter and the hash (A6)', () => {
    const url = tabLinkUrl(`${BASE}?comment=c1&utm_source=x&tab=plan#h`, { doc: 'prd.md' })
    const parsed = new URL(url, BASE)
    expect(parsed.pathname).toBe('/app/projects/p1/engineering/issues/ENG-1')
    expect(parsed.searchParams.get('doc')).toBe('prd.md')
    expect(parsed.searchParams.get('comment')).toBe('c1')
    expect(parsed.searchParams.get('utm_source')).toBe('x')
    expect(parsed.searchParams.has('tab')).toBe(false)
    expect(parsed.hash).toBe('#h')
  })

  it('setting a tab drops doc (A7)', () => {
    const parsed = new URL(tabLinkUrl(`${BASE}?doc=a.md`, { tab: 'activity' }), BASE)
    expect(parsed.searchParams.has('doc')).toBe(false)
    expect(parsed.searchParams.get('tab')).toBe('activity')
  })
})

describe('tabLinkUrl with no link', () => {
  it('clears doc and tab and keeps the rest', () => {
    const parsed = new URL(tabLinkUrl(`${BASE}?doc=a.md&tab=activity&utm_source=x#h`, null), BASE)
    expect(parsed.searchParams.has('doc')).toBe(false)
    expect(parsed.searchParams.has('tab')).toBe(false)
    expect(parsed.searchParams.get('utm_source')).toBe('x')
    expect(parsed.hash).toBe('#h')
  })
})

describe('writeTabLink', () => {
  it('replaces the URL in place and never pushes a history entry', () => {
    window.history.replaceState(null, '', '/app/projects/p1/engineering/issues/ENG-1')
    const push = vi.spyOn(window.history, 'pushState')
    writeTabLink({ doc: 'design.html' })
    expect(window.location.search).toBe('?doc=design.html')
    expect(push).not.toHaveBeenCalled()
  })

  it('does nothing when the URL already says so (A8)', () => {
    window.history.replaceState(null, '', '/app/projects/p1/engineering/issues/ENG-1?doc=prd.md')
    const replace = vi.spyOn(window.history, 'replaceState')
    writeTabLink({ doc: 'prd.md' })
    expect(replace).not.toHaveBeenCalled()
  })
})
