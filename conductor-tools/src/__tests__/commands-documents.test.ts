import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ASSETS = path.join(here, '..', '..', 'assets', 'claude')
const read = (rel: string): string => fs.readFileSync(path.join(ASSETS, rel), 'utf8')

const COMMANDS = ['breakdown', 'implement', 'fix', 'comments'] as const
const FORBIDDEN = [
  'absolutePath', 'prdPath', 'testPlanPath', 'localPath', 'localContent', '.conductor/issues',
  'scaffold_document', 'sync process', 'Daemon', 'Headless run', 'drain the sync queue',
]

describe('the four document-touching commands read and edit through MCP (AC-P0-6.4, AC-P0-6.6, AC-P0-8.1)', () => {
  for (const name of COMMANDS) {
    const md = read(`commands/conductor/${name}.md`)

    it(`${name}: no local issue path, daemon check or file write of an issue document`, () => {
      for (const bad of FORBIDDEN) expect(md, bad).not.toContain(bad)
      expect(md).not.toMatch(/conductor status/)
      expect(md).not.toMatch(/tasks\.json/)
      expect(md).not.toMatch(/with the Write tool/)
    })

    it(`${name}: frontmatter is valid`, () => {
      expect(md).toMatch(/^---\nname: conductor:\w+\ndescription: .+\nallowed-tools: .+\n---\n/)
    })
  }

  it('the orchestrating commands that no longer write files do not ask for Write', () => {
    for (const name of ['breakdown', 'implement', 'comments']) {
      const tools = read(`commands/conductor/${name}.md`).match(/^allowed-tools: (.*)$/m)![1]!.split(',').map((t) => t.trim())
      expect(tools, name).not.toContain('Write')
    }
  })

  it('every input name an agent expects appears in the template of the command that spawns it', () => {
    const spawners: Record<string, string> = {
      'conductor-coder': 'implement',
      'conductor-verifier': 'implement',
      'conductor-reviewer': 'implement',
      'conductor-critic': 'breakdown',
    }
    for (const [agent, command] of Object.entries(spawners)) {
      const agentMd = read(`agents/${agent}.md`)
      const cmdMd = read(`commands/conductor/${command}.md`)
      expect(agentMd, agent).toContain('prdIssueId')
      expect(cmdMd, agent).toContain('prdIssueId')
      expect(cmdMd, agent).toContain('test-plan.md')
    }
    expect(read('agents/conductor-coder.md')).toContain('`prd.html` or `prd.md`')
    expect(read('commands/conductor/implement.md')).toContain('prdFilename')
    expect(read('commands/conductor/breakdown.md')).toContain('prdFilename')
  })

  it('comments edits a document with edit_document per thread, not a full write', () => {
    const md = read('commands/conductor/comments.md')
    expect(md).toContain('edit_document')
    expect(md).toContain('baseContentHash')
    expect(md).not.toContain('write_document')
  })

  it('fix.md does not capture a local issue directory', () => {
    const md = read('commands/conductor/fix.md')
    expect(md).toContain('capture `status`')
    expect(md).toContain('replays its own queue')
  })
})
