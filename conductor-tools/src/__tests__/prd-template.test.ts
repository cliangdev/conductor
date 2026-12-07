import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { validatePrdHtml } from '../commands/lint.js'

// The HTML template ships inside the /conductor:prd command. Keep it passing the same lint
// `conductor lint` runs, so a template restyle can never produce PRDs that fail lint.
const here = path.dirname(fileURLToPath(import.meta.url))
const PRD_COMMAND = path.join(here, '..', '..', 'assets', 'claude', 'commands', 'conductor', 'prd.md')

function templateFromCommand(): string {
  const md = fs.readFileSync(PRD_COMMAND, 'utf8')
  const start = md.indexOf('```html\n<!doctype html>')
  expect(start).toBeGreaterThan(-1)
  const body = md.slice(start + '```html\n'.length)
  return body.slice(0, body.indexOf('\n```'))
}

describe('/conductor:prd HTML template', () => {
  it('passes the HTML PRD lint with no errors or warnings', () => {
    const result = validatePrdHtml(templateFromCommand())
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('keeps the AC ids in its features', () => {
    expect(validatePrdHtml(templateFromCommand()).acIds).toEqual(['AC-P0-1.1', 'AC-P0-1.2', 'AC-P1-1.1'])
  })

  it('saves the PRD through the sync process, never straight to the server', () => {
    const md = fs.readFileSync(PRD_COMMAND, 'utf8')
    expect(md).toContain('scaffold_document({issueId, filename: "prd.html"})')
    expect(md).toContain('absolutePath')
    expect(md).not.toMatch(/write_document\(/)
  })

  it('stops when the sync process is not running', () => {
    const md = fs.readFileSync(PRD_COMMAND, 'utf8')
    expect(md).toContain('conductor status')
    expect(md).toContain('conductor start')
  })
})
