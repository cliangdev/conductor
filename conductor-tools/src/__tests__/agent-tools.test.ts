import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ASSETS = path.join(here, '..', '..', 'assets')
const read = (rel: string): string => fs.readFileSync(path.join(ASSETS, rel), 'utf8')

const AGENTS = ['coder', 'reviewer', 'verifier', 'critic'] as const
const toolsOf = (agent: string): string[] =>
  (read(`claude/agents/conductor-${agent}.md`).match(/^tools: (.*)$/m)?.[1] ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

describe('engineering subagents read issue documents through MCP', () => {
  for (const agent of AGENTS) {
    const body = read(`claude/agents/conductor-${agent}.md`)

    it(`${agent}: the tools line includes read_document`, () => {
      expect(toolsOf(agent)).toContain('mcp__conductor__read_document')
    })

    it(`${agent}: tells the agent to read the PRD and test plan with read_document`, () => {
      expect(body).toMatch(/read_document\(\{issueId[^)]*filename/)
      expect(body).toMatch(/never look for (them|issue documents) on disk/i)
    })

    it(`${agent}: names no local issue path`, () => {
      for (const stale of ['absolutePath', '.conductor/issues', 'tasks.json', 'prdPath', 'testPlanPath', 'scaffold_document']) {
        expect(body).not.toContain(stale)
      }
    })
  }

  it('coder, reviewer and verifier cannot write or edit issue documents', () => {
    for (const agent of ['coder', 'reviewer', 'verifier']) {
      const tools = toolsOf(agent)
      expect(tools).not.toContain('mcp__conductor__write_document')
      expect(tools).not.toContain('mcp__conductor__edit_document')
    }
  })

  it('the critic writes critique.md, reading it first so an existing one is overwritten with its hash', () => {
    const critic = read('claude/agents/conductor-critic.md')
    expect(toolsOf('critic')).toContain('mcp__conductor__write_document')
    expect(critic).toContain('baseContentHash')
    expect(critic).toMatch(/404/)
  })

  it('every mcp__conductor__ tool on these tools lines exists in the CLI manifest', () => {
    const manifest = JSON.parse(read('cli-manifest.json')) as { mcpTools: { name: string }[] }
    const known = new Set(manifest.mcpTools.map((t) => t.name))
    for (const agent of AGENTS) {
      for (const tool of toolsOf(agent).filter((t) => t.startsWith('mcp__conductor__'))) {
        expect(known, `${agent}: ${tool}`).toContain(tool.replace('mcp__conductor__', ''))
      }
    }
  })
})
