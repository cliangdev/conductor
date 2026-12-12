import { describe, it, expect } from 'vitest'
import { diffHtml } from './htmlDiff'

const ok = (o: string, n: string) => {
  const r = diffHtml(o, n)
  if ('skipped' in r) throw new Error('skipped')
  return r
}

describe('diffHtml', () => {
  it('marks an inserted word', () => {
    expect(ok('<p>a b</p>', '<p>a new b</p>')).toEqual({ html: '<p>a <ins data-change="0">new </ins>b</p>', changes: 1 })
  })
  it('marks a deleted word', () => {
    const r = ok('<p>a old b</p>', '<p>a b</p>')
    expect(r.changes).toBe(1)
    expect(r.html).toContain('<del data-change="0">old </del>')
  })
  it('marks a replacement as a deletion and an insertion, numbered in order', () => {
    const r = ok('<p>one two three</p>', '<p>one 2 three</p>')
    expect(r.changes).toBe(2)
    expect(r.html).toMatch(/<del data-change="0">two<\/del><ins data-change="1">2<\/ins>/)
  })
  it('takes tags from the new side and drops removed tags, keeping their text', () => {
    const r = ok('<h1 id="x">Title</h1><p>gone</p>', '<h2 class="y">Title</h2>')
    expect(r.html).toContain('<h2 class="y">')
    expect(r.html).not.toContain('<h1')
    expect(r.html).not.toContain('<p>')
    expect(r.html).toContain('<del data-change="0">gone</del>')
  })
  it('does not decode or re-encode entities', () => {
    const r = ok('<p>x</p>', '<p>x &lt;script&gt;alert(1)&lt;/script&gt;</p>')
    expect(r.html).toContain('<ins data-change="0"> &lt;script&gt;alert(1)&lt;/script&gt;</ins>')
    expect(r.html).not.toContain('<script')
  })
  it('keeps a quoted > inside a tag atomic', () => {
    const r = ok('<a title="a>b">x</a>', '<a title="a>b">y</a>')
    expect(r.html).toContain('<a title="a>b">')
  })
  it('takes script and style elements from the new side unchanged', () => {
    const r = ok('<style>a{color:red}</style><script>var a = 1</script><p>x</p>',
      '<style>a{color:blue}</style><script>var a = 2</script><p>x</p>')
    expect(r).toEqual({ html: '<style>a{color:blue}</style><script>var a = 2</script><p>x</p>', changes: 0 })
  })
  it('does not diff inside head, svg or template', () => {
    const r = ok('<head><title>Old</title></head><svg><text>a</text></svg>', '<head><title>New</title></head><svg><text>b</text></svg>')
    expect(r).toEqual({ html: '<head><title>New</title></head><svg><text>b</text></svg>', changes: 0 })
  })
  it('reports no changes for identical input and leaves it unmarked', () => {
    const doc = '<p>same <b>words</b> here</p>'
    expect(ok(doc, doc)).toEqual({ html: doc, changes: 0 })
  })
  it('ignores whitespace-only changes', () => {
    expect(ok('<p>a</p><p>b</p>', '<p>a</p>\n<p>b</p>').changes).toBe(0)
  })
  it('skips when over maxTokens', () => {
    expect(diffHtml('<p>a b c d e f</p>', '<p>a b c d e f</p>', { maxTokens: 5 })).toEqual({ skipped: true })
  })
  it('skips when an input is over 2 MB', () => {
    expect(diffHtml('<p>x</p>', 'a'.repeat(2 * 1024 * 1024 + 1))).toEqual({ skipped: true })
  })
  it('skips quickly on a near-total rewrite', () => {
    const words = (p: string) => Array.from({ length: 10000 }, (_, i) => `${p}${i}`).join(' ')
    const start = Date.now()
    expect(diffHtml(`<p>${words('a')}</p>`, `<p>${words('b')}</p>`)).toEqual({ skipped: true })
    expect(Date.now() - start).toBeLessThan(2000)
  })
  it('tokenises unterminated tags in linear time', () => {
    const start = Date.now()
    expect(diffHtml('<a '.repeat(50000), '<a '.repeat(50000) + 'x', { maxTokens: 1e6 })).not.toBeNull()
    expect(diffHtml('<a "'.repeat(50000) + '>', '<a "'.repeat(50000) + '>', { maxTokens: 1e6 })).not.toBeNull()
    expect(Date.now() - start).toBeLessThan(1000)
  })
  it('keeps an HTML comment atomic', () => {
    const r = ok('<p>a</p>', '<!-- x y --><p>a</p>')
    expect(r).toEqual({ html: '<!-- x y --><p>a</p>', changes: 0 })
  })
  it('treats a lone < in text as text', () => {
    const r = ok('<p>a</p>', '<p>a < b</p>')
    expect(r.html).toContain('<ins data-change="0"> < b</ins>')
  })
})
