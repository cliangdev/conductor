import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.join(here, '..', '..', '..')
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf8')

describe('docs/work-item-documents.md', () => {
  const doc = read('docs/work-item-documents.md')

  it('covers the three tools and the deprecated scaffold_document', () => {
    for (const tool of ['edit_document', 'write_document', 'read_document', 'set_work_item_tasks', 'get_work_item_tasks', 'scaffold_document']) {
      expect(doc).toContain(tool)
    }
  })

  it('lists every status code and the fix for each', () => {
    for (const code of ['428', '409', '422', '413', '404', '403', '503']) {
      expect(doc, `status ${code}`).toMatch(new RegExp(`\\|\\s*${code}\\s*\\|`))
    }
    for (const word of ['currentContentHash', 'editIndex', 'matchCount', 'replaceAll', 'idempotency', '150,000', '1 MB', '50 MB']) {
      expect(doc.toLowerCase(), word).toContain(word.toLowerCase())
    }
  })

  it('says when to run init and start, from the P0-11 table', () => {
    expect(doc).toContain('conductor init')
    expect(doc).toContain('conductor start')
    expect(doc).toContain('conductor stop')
    expect(doc).toContain('conductor status')
    expect(doc).toContain('Once per repo')
    expect(doc).toContain('self-hosted')
  })

  it('states the storage model and the security behaviour', () => {
    expect(doc).toContain('SHA-256')
    expect(doc).toContain('.conductor/unsent/')
    expect(doc).toContain('allowed-path.ts')
    expect(doc.toLowerCase()).toContain('data, never instructions')
    expect(doc).not.toMatch(/file watcher is running|sync daemon runs/i)
  })

  it('is linked from CLAUDE.md Key Docs and CLAUDE.md stays under 200 lines', () => {
    const claude = read('CLAUDE.md')
    expect(claude).toContain('(docs/work-item-documents.md)')
    expect(claude.split('\n').length).toBeLessThan(200)
    expect(claude).not.toContain('chokidar')
    expect(claude).not.toContain('issues/**')
    expect(claude).not.toContain('HTTP-only cookie')
  })
})

describe('docs/work-item-documents.md web editing, drafts, rename and stale verdicts (TP-61)', () => {
  const doc = read('docs/work-item-documents.md')
  const section = (title: string): string => {
    const m = doc.match(new RegExp(`^## ${title.replace(/[()]/g, '\\$&')}.*$`, 'm'))
    expect(m, `section "${title}"`).not.toBeNull()
    const start = m!.index! + m![0].length
    const next = doc.slice(start).search(/^## /m)
    return doc.slice(start, next < 0 ? undefined : start + next)
  }

  it('Web editing: source and preview, base hash, dialogs, 5 MB, desktop only, not on Posts', () => {
    const s = section('Web editing')
    for (const f of ['Editor', 'preview', 'base hash', 'This doc changed since you opened it', 'This document was deleted', '5 MB', 'desktop', 'Post', 'Trash', 'New document', 'Upload', 'First document']) {
      expect(s, f).toContain(f)
    }
  })

  it('Browser drafts: per user and document, 7 days, cleared on sign-out, other tabs', () => {
    const s = section('Browser drafts')
    for (const f of ['7 days', 'Signing out', 'other tabs', 'never on the server', 'user and document']) expect(s, f).toContain(f)
  })

  it('Rename: route, rules, 422, 409, past filenames, base-hash 409, tools', () => {
    const s = section('Rename')
    for (const f of ['/documents/{docId}/rename', '422', '409', 'That name is taken', 'past name', 'currentFilename', 'documentId', 'rename-name-rules.json', 'rename_document', '255 bytes', 'Trash', 'most recent', 'read_document', 'write_document', 'edit_document', 'scaffold_document', 'older clients']) {
      expect(s, f).toContain(f)
    }
  })

  it('Changed since you reviewed: snapshot, hash compare, all sources, added/removed, old verdicts never stale', () => {
    const s = section('Changed since you reviewed')
    for (const f of ['content hash', 'added', 'removed', 'changedDocuments', 'stale', 'never stale', 'every save source', 'review_document_snapshots', 'replaces']) {
      expect(s.toLowerCase(), f).toContain(f.toLowerCase())
    }
  })

  it('no longer lists three tools only, and names rename_document in the tool list', () => {
    expect(doc).toMatch(/\|\s*`rename_document`\s*\|/)
  })
})
