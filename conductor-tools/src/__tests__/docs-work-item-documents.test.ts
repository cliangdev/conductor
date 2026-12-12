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
