import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.join(here, '..', '..', '..')
const doc = fs.readFileSync(path.join(REPO, 'docs/design-system.md'), 'utf8')

describe('docs/design-system.md page chrome rule for Work Items (TP-12)', () => {
  it('no longer says Work Items have no create/edit forms', () => {
    expect(doc).not.toMatch(/no create\/edit forms/i)
    expect(doc).not.toMatch(/not in the UI/i)
  })

  it('says agents author Work Items by default and Editors may edit them in the UI', () => {
    const rule = doc.split('\n').find((l) => l.includes('Work Items are authored by agents')) ?? ''
    expect(rule).toMatch(/by default/i)
    expect(rule).toContain('Editors may edit')
    for (const part of ['title', 'parent', 'description', 'documents']) expect(rule, part).toContain(part)
    expect(rule).toMatch(/review, triage/i)
  })
})
