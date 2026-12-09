import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { validatePrdHtml } from '../commands/lint.js'

// /conductor:prd copies template.html into the PRD and fills it with the section markup from SKILL.md.
// Both must pass the same lint `conductor lint` runs, so a restyle can never produce PRDs that fail it.
const here = path.dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = path.join(here, '..', '..', 'assets', 'claude', 'skills', 'conductor-prd')
const read = (rel: string): string => fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8')

function sectionMarkup(): string {
  const md = read('SKILL.md')
  const start = md.indexOf('```html\n<h1>')
  expect(start).toBeGreaterThan(-1)
  const body = md.slice(start + '```html\n'.length)
  return body.slice(0, body.indexOf('\n```'))
}

/** The skeleton with its pending sections replaced by the documented section markup: a filled PRD. */
function filledPrd(): string {
  const skeleton = read('template.html')
  const open = skeleton.indexOf('<main>\n') + '<main>\n'.length
  const close = skeleton.indexOf('</main>')
  const head = skeleton.slice(0, open).replace('content="{issueId}"', 'content="11111111-2222-3333-4444-555555555555"')
  return head + sectionMarkup() + '\n' + skeleton.slice(close)
}

describe('/conductor:prd HTML template', () => {
  it('ships a skeleton with no lint errors, which lint still flags as unfinished', () => {
    const skeleton = read('template.html')
    const result = validatePrdHtml(skeleton)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([
      expect.stringContaining('unfinished — sections still pending: problem, glossary'),
      expect.stringContaining('conductor:issue-id"> still holds a placeholder'),
      expect.stringContaining('no features'),
    ])
    expect(skeleton).toContain('class="pending"')
    expect(skeleton).not.toContain('data-feature=')
  })

  it('passes lint with no errors or warnings once filled with the section markup', () => {
    const result = validatePrdHtml(filledPrd())
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.acIds).toEqual(['AC-P0-1.1', 'AC-P0-1.2', 'AC-P1-1.1'])
  })

  it('copies the skeleton instead of retyping it, and saves through the sync process', () => {
    const md = read('SKILL.md')
    expect(md).toContain('cp "${CLAUDE_SKILL_DIR}/template.html" "{prdPath}"')
    expect(md).toContain('scaffold_document({issueId, filename: "prd.html"})')
    expect(md).not.toMatch(/write_document\(/)
    // The styles and the contents script live only in template.html.
    expect(md).not.toContain(':root{--bg:')
    expect(md).not.toContain("document.querySelector('nav[data-prd-toc]')")
  })

  it('stops when the sync process is not running', () => {
    const md = read('SKILL.md')
    expect(md).toContain('conductor status')
    expect(md).toContain('conductor start')
  })

  it('asks for the request when there is none, and settles the format before creating the file', () => {
    const md = read('SKILL.md')
    expect(md).toContain('"What are you trying to build?"')
    expect(md).toContain('No question dialog before Phase 3')
    expect(md).toContain('rm "{prdPath}"')
  })

  it('checks Conductor for changes before editing, and confirms the upload', () => {
    const md = read('SKILL.md')
    expect(md).toContain('compare its `contentHash` with `shasum -a 256 "{prdPath}"`')
    expect(md).toContain('grep -F "Synced: {prdPath}" ~/.conductor/daemon.log')
  })

  it('keeps the main skill file under the 500-line guideline', () => {
    expect(read('SKILL.md').split('\n').length).toBeLessThan(500)
  })
})
