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
    const m = doc.match(new RegExp(`^## ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`, 'm'))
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

  it('Browser drafts: per user and document, 7 days, cleared on sign-out, kept on expiry, other tabs', () => {
    const s = section('Browser drafts')
    for (const f of ['7 days', 'Signing out', 'other tabs', 'expired session', 'different user', 'When a draft is removed', 'When a draft stays', 'Keep editing', 'Leave site?', 'never on the server', 'user and document']) expect(s, f).toContain(f)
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

describe('docs/work-item-documents.md numbers and dialog titles match the source (TP-61)', () => {
  const doc = read('docs/work-item-documents.md')
  const section = (title: string): string => {
    const start = doc.search(new RegExp(`^## ${title}`, 'm'))
    expect(start, `section "${title}"`).toBeGreaterThanOrEqual(0)
    const rest = doc.slice(start + 3)
    const next = rest.search(/^## /m)
    return next < 0 ? rest : rest.slice(0, next)
  }
  const num = (rel: string, re: RegExp): number => {
    const m = read(rel).match(re)
    expect(m, `${re} in ${rel}`).not.toBeNull()
    return Number(m![1].replace(/_/g, ''))
  }
  const FE = 'conductor-frontend/src/'

  it('Web editing: the edit size limit, the desktop width and both dialog titles', () => {
    const s = section('Web editing')
    const bytes = num(FE + 'components/workitems/WorkItemDocumentEditor.tsx', /MAX_EDITABLE_BYTES = ([\d_]+)/)
    expect(s).toContain(bytes.toLocaleString('en-US'))
    expect(s).toContain(`${bytes / 1024 / 1024} MB`)
    const up = read(FE + 'components/workitems/documentUpload.ts').match(/MAX_DOCUMENT_UPLOAD_BYTES = (\d+) \* 1024 \* 1024/)
    expect(up, 'MAX_DOCUMENT_UPLOAD_BYTES').not.toBeNull()
    expect(Number(up![1]) * 1024 * 1024).toBe(bytes)
    const width = num(FE + 'lib/useBreakpoint.ts', /min-width: (\d+)px/)
    expect(s).toContain(`${width} px`)
    const editor = read(FE + 'components/docs/DocEditor.tsx')
    for (const title of ['This doc changed since you opened it', 'This document was deleted']) {
      expect(editor, title).toContain(`title="${title}"`)
      expect(s, title).toContain(title)
    }
    expect(s).toMatch(/Rename and Delete in the tab menu are desktop only/)
  })

  it('Browser drafts: the expiry in days and the write delay', () => {
    const s = section('Browser drafts')
    const src = read(FE + 'components/workitems/useDocumentDraft.ts')
    const m = src.match(/DRAFT_MAX_AGE_MS = (\d+) \* 24 \* 60 \* 60 \* 1000/)
    expect(m, 'DRAFT_MAX_AGE_MS').not.toBeNull()
    expect(s).toContain(`${m![1]} days`)
    expect(s).not.toMatch(new RegExp(`\\b(?!${m![1]} )\\d+ days`))
    const delay = num(FE + 'components/workitems/useDocumentDraft.ts', /WRITE_DELAY_MS = (\d+)/)
    expect(s).toContain(`${delay / 1000} s`)
  })

  it('Rename: the filename byte limit, and the older-clients rule', () => {
    const s = section('Rename')
    const max = num('conductor-backend/src/main/java/com/conductor/service/DocumentFilenameRules.java', /MAX_NAME_BYTES = (\d+)/)
    expect(s).toContain(`${max} bytes`)
    const props = read('conductor-backend/src/main/resources/application.properties')
    expect(props).toContain('conductor.documents.require-base-hash-for-legacy-clients=false')
    expect(s).toContain('require-base-hash-for-legacy-clients=false')
    expect(s).toMatch(/Older clients/)
    expect(s).not.toMatch(/Older releases/)
    expect(read('conductor-tools/src/mcp/tools/documents/read.ts')).toContain('renamedFrom')
  })
})
