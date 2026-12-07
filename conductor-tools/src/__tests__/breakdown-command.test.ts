import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const COMMANDS = path.join(here, '..', '..', 'assets', 'claude', 'commands', 'conductor')
const AGENTS = path.join(here, '..', '..', 'assets', 'claude', 'agents')

describe('/conductor:breakdown command', () => {
  const md = fs.readFileSync(path.join(COMMANDS, 'breakdown.md'), 'utf8')

  it('reads the PRD from Conductor, not from a local file', () => {
    expect(md).toContain('read_document({issueId, filename: "prd.html"})')
    expect(md).not.toContain('Read `{absolutePath}prd.html`')
  })

  it('slices vertically and writes a brief into each task description', () => {
    expect(md).toContain('tracer bullet')
    expect(md).not.toMatch(/schema → service → API → UI/)
    for (const field of ['**Covers:**', '**Key interfaces:**', '**Verify:**', '**Files (hints):**', '**Out of scope:**']) {
      expect(md).toContain(field)
    }
  })

  it('gives the critic the inputs its slicing checks need', () => {
    const critic = fs.readFileSync(path.join(AGENTS, 'conductor-critic.md'), 'utf8')
    expect(critic).toContain('mcp__conductor__read_document')
    expect(critic).toContain('**Layered task.**')
    expect(critic).toContain('**Security coverage.**')
    expect(md).toContain('the layers it touches, and its file hints')
  })
})
