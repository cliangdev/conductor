import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const COMMANDS = path.join(here, '..', '..', 'assets', 'claude', 'commands', 'conductor')
const AGENTS = path.join(here, '..', '..', 'assets', 'claude', 'agents')

describe('/conductor:breakdown command', () => {
  const md = fs.readFileSync(path.join(COMMANDS, 'breakdown.md'), 'utf8')

  it('reads the PRD from the local file the sync process uploads', () => {
    expect(md).toContain('`prdPath` is `{absolutePath}prd.html`')
    expect(md).toContain('Always call `get_work_item({issueId})`')
    expect(md).not.toContain('read_document(')
    expect(md).toContain('conductor status')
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
    expect(critic.match(/^tools: (.*)$/m)?.[1].split(',').map((t) => t.trim())).toContain('mcp__conductor__read_document')
    expect(critic).toContain('**Layered task.**')
    expect(critic).toContain('**Security coverage.**')
    expect(critic).toContain('A `blockedBy` **cycle**')
    expect(md).toContain('the layers it touches, and its file hints')
  })
})
