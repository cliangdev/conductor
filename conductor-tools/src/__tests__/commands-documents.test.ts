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

  it('implement no longer lists Edit or Write in its allowed-tools (TP-123)', () => {
    const tools = read('commands/conductor/implement.md').match(/^allowed-tools: (.*)$/m)![1]!.split(',').map((t) => t.trim())
    expect(tools).not.toContain('Edit')
    expect(tools).not.toContain('Write')
  })

  describe('every agent spawn in implement.md carries the Context block (AC-P0-6.4)', () => {
    const md = read('commands/conductor/implement.md')
    const section = (from: string, to: string): string => md.split(from)[1]!.split(to)[0]!
    const line = (needle: string): string => {
      const hit = md.split('\n').filter((l) => l.includes(needle))
      expect(hit.length, needle).toBe(1)
      return hit[0]!
    }
    const sites: Record<string, string> = {
      '5b coder': section('### 5b. Coder', '### 5c.'),
      '5c verifier': section('### 5c. Verifier', '### 5d.'),
      '5d reviewer': section('### 5d. Reviewer', '### 5e.'),
      '5e fresh coder, rounds 4-5': line('Rounds 4–5'),
      '5e verifier re-run': line('2. Re-run the verifier'),
      '5e fix-mode reviewer': line('3. Re-run the reviewer with `mode: "fix"`'),
      '5f conflict coder': line("Spawn a fresh `conductor-coder` in the task's worktree"),
      'step 6 branch reviewer': section('1. **Whole-branch review.**', 'This review always looks'),
      'step 6 branch-fix coder': line('2. Run one coder on all the findings'),
      'step 6 catch-up conflict coder': line('spawn a fresh `conductor-coder` in the integration worktree'),
      'step 6 gate fix wave': line('**Red:**'),
      'step 6 missing-specs coder': line('**Missing specs.**'),
      'step 6 journey fix wave': line('**A journey fails:**'),
    }
    for (const [name, text] of Object.entries(sites)) {
      it(`${name} passes the PRD id, a filename and no path`, () => {
        expect(text).toMatch(/Context block|prdIssueId/)
        if (!text.includes('Context block')) {
          expect(text).toContain('prdFilename')
          expect(text).toContain('test-plan.md')
        }
        for (const bad of FORBIDDEN) expect(text).not.toContain(bad)
      })
    }

    it('defines the Context block once, with the names the agents list under Inputs', () => {
      const def = line('**Context block.**')
      for (const n of ['prdIssueId', 'prdFilename', 'test-plan.md', 'workItemId', 'sessionKey']) expect(def).toContain(n)
    })
  })

  it('breakdown spawns the critic with the PRD id, filename and test-plan.md', () => {
    const md = read('commands/conductor/breakdown.md')
    const critic = md.split('1. **Critic.**')[1]!.split('Show the verdict')[0]!
    expect(critic).toContain('`prdIssueId`')
    expect(critic).toContain('`prdFilename`')
    expect(critic).toContain('`test-plan.md`')
  })

  it('fix and comments spawn no agent', () => {
    for (const name of ['fix', 'comments']) {
      const md = read(`commands/conductor/${name}.md`)
      expect(md, name).not.toMatch(/subagent_type|Spawn `|\bAgent\b/)
    }
  })

  it('the queued-change warning says what is true, in every command that shows it', () => {
    for (const name of ['implement', 'breakdown', 'fix']) {
      const md = read(`commands/conductor/${name}.md`)
      expect(md, name).toContain('It is sent when the Conductor MCP server next starts')
      expect(md, name).toContain('or by the runner if `conductor start` is running')
      expect(md, name).not.toContain('does not drain it')
    }
    expect((read('commands/conductor/fix.md').match(/or by the runner if/g) ?? []).length).toBe(2)
  })

  it('implement appends to decisions.md and retro.md with an anchor that matches exactly once, never a write over them', () => {
    const md = read('commands/conductor/implement.md')
    const step8 = md.split('## Step 8')[1]!.split('4. **Step run:**')[0]!
    expect(step8).toContain('last few lines')
    expect(step8).toContain('422')
    expect(step8).toContain('partial: true')
    expect(step8).toMatch(/`retro\.md` uses the same anchor rule/)
    expect(step8).toContain('Never `write_document` over either')
  })

  it('comments anchors edits on the stored source, reconciles overlaps and widens ambiguous quotes', () => {
    const md = read('commands/conductor/comments.md')
    const step5 = md.split('## Step 5')[1]!.split('## Step 6')[0]!
    expect(step5).toContain('stored source you read, not the comment\'s rendered quote')
    expect(step5).toContain('matched against the result of the earlier ones')
    expect(step5).toContain('until it matches exactly once')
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
    expect(md).toContain('or by the runner if `conductor start` is running')
  })
})
