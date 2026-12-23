import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALLOWED_NAMES_TEXT, documentNameProblem, renameNameProblem } from './documentNames'

describe('documentNameProblem', () => {
  it.each(['notes.md', 'page.html', 'meeting notes (v2).md', 'été.md'])('accepts %j', (name) => {
    expect(documentNameProblem(name)).toBeNull()
  })

  it.each([
    ['a C1 control', 'a\u0085b.md'],
    ['a zero-width space', 'a​b.md'],
    ['a right-to-left mark', 'a‏b.md'],
    ['a bidi override', 'a‮b.md'],
    ['a bidi embedding', 'a‪b.md'],
    ['a bidi isolate', 'a⁦b.md'],
    ['a pop isolate', 'a⁩b.md'],
    ['a word joiner', 'a\u2060b.md'],
    ['a byte-order mark', 'a\ufeffb.md'],
    ['a soft hyphen', 'a\u00adb.md'],
    ['a line separator', 'a\u2028b.md'],
    ['a paragraph separator', 'a\u2029b.md'],
  ])('refuses %s', (_label, name) => {
    expect(documentNameProblem(name)).toBe(ALLOWED_NAMES_TEXT)
  })

  it('allows 255 UTF-8 bytes of multi-byte characters and refuses 256', () => {
    // "é" is 2 bytes: 126 of them plus ".md" (3 bytes) is 255; one more byte is too long.
    const atLimit = 'é'.repeat(126) + '.md'
    expect(new TextEncoder().encode(atLimit).length).toBe(255)
    expect(documentNameProblem(atLimit)).toBeNull()
    const over = 'a' + atLimit
    expect(new TextEncoder().encode(over).length).toBe(256)
    expect(documentNameProblem(over)).toBe(ALLOWED_NAMES_TEXT)
  })
})

describe('renameNameProblem', () => {
  // The server's DocumentFilenameRulesTest reads this same table, so the two rules cannot drift apart unnoticed.
  const rows: { current: string; next: string; problem: string | null }[] = JSON.parse(
    readFileSync(resolve(__dirname, '../../../../conductor-backend/src/test/resources/rename-name-rules.json'), 'utf8'),
  )

  it('has the shared table', () => {
    expect(rows.length).toBeGreaterThan(30)
  })

  it.each(rows.map((r) => [`${JSON.stringify(r.current)} -> ${JSON.stringify(r.next)}`, r] as const))('%s', (_label, row) => {
    expect(renameNameProblem(row.current, row.next)).toBe(row.problem)
  })

  it('leaves the create rule as it was', () => {
    expect(documentNameProblem('notes.txt')).toBe(ALLOWED_NAMES_TEXT)
    expect(documentNameProblem('a.htm')).toBe(ALLOWED_NAMES_TEXT)
  })
})
