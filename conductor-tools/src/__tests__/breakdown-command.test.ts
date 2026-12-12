import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const COMMANDS = path.join(here, '..', '..', 'assets', 'claude', 'commands', 'conductor')
const AGENTS = path.join(here, '..', '..', 'assets', 'claude', 'agents')

describe('/conductor:breakdown command', () => {
  const md = fs.readFileSync(path.join(COMMANDS, 'breakdown.md'), 'utf8')

  it('reads the PRD over MCP, with no local file and no daemon check', () => {
    expect(md).toContain('read_document({issueId, filename: "prd.html"})')
    expect(md).toContain('Always call `get_work_item({issueId})`')
    expect(md).not.toContain('conductor status')
    expect(md).not.toContain('absolutePath')
  })

  // TP-114 · AC-P0-8.1
  it('saves the task-list mirror with set_work_item_tasks, not a tasks.json file', () => {
    expect(md).toContain('set_work_item_tasks({issueId, tasks})')
    expect(md).toContain('get_work_item_tasks')
    expect(md).not.toMatch(/tasks\.json/)
    expect(md).not.toMatch(/Write tool/)
    expect(md).toContain('write_document({issueId, filename: "test-plan.md"')
    expect(md).toContain('edit_document')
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
