import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const CLAUDE = path.join(here, '..', '..', 'assets', 'claude')
const read = (rel: string): string => fs.readFileSync(path.join(CLAUDE, rel), 'utf8')
const SKILL = 'conductor-plain-language'

const frontmatter = (md: string): string => md.split('---')[1] ?? ''
const listField = (md: string, field: string): string[] =>
  (frontmatter(md).match(new RegExp(`^${field}: (.*)$`, 'm'))?.[1] ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

// Commands and skills that talk to a person load the shared skill with the Skill tool.
const LOADERS = [
  'commands/conductor/breakdown.md',
  'commands/conductor/implement.md',
  'commands/conductor/fix.md',
  'commands/conductor/comments.md',
  'commands/conductor/knowledge.md',
  'commands/conductor/workflow.md',
  'skills/conductor-prd/SKILL.md',
  'skills/conductor-test-plan/SKILL.md',
  'skills/conductor-marketing-create/SKILL.md',
  'skills/conductor-marketing-publish/SKILL.md',
  'skills/conductor-marketing-report/SKILL.md',
]

// Agents whose text a person reads preload it.
const PRELOADERS = ['critic', 'reviewer', 'verifier', 'marketing-strategist', 'marketing-creative-director']

// Agents that write for another agent, or write creative copy, do not.
const NOT_LOADED = ['coder', 'researcher', 'marketing-ideator', 'marketing-scriptwriter', 'marketing-art-director']

describe('conductor-plain-language', () => {
  const skill = read(`skills/${SKILL}/SKILL.md`)

  it('is a model-invoked skill named after its directory', () => {
    expect(frontmatter(skill)).toMatch(new RegExp(`^name: ${SKILL}$`, 'm'))
    expect(frontmatter(skill)).toMatch(/^user-invocable: false$/m)
    expect(frontmatter(skill)).not.toMatch(/disable-model-invocation: true/)
  })

  it('holds the chat rules, the document rules and the exemptions', () => {
    expect(skill).toMatch(/^## Part A: Chat/m)
    expect(skill).toMatch(/^## Part B: Documents/m)
    expect(skill).toMatch(/^## Part C: What the rules never touch/m)
  })

  it('never shortens failures, gaps or security findings', () => {
    expect(skill).toMatch(/Never shorten these:\n\s+- failures, Known gaps, and security findings/)
  })

  it('exempts creative copy and machine-read formats', () => {
    expect(skill).toMatch(/\*\*Creative copy\.\*\*/)
    expect(skill).toMatch(/\*\*Machine-read formats\.\*\*/)
    expect(skill).toMatch(/\*\*A subagent's report to the command that called it\.\*\* Give every item in full/)
  })

  it('stays short enough to load on every run', () => {
    expect(skill.split('\n').length).toBeLessThanOrEqual(120)
  })

  for (const rel of LOADERS) {
    it(`${rel}: has the Skill tool and loads the skill`, () => {
      const md = read(rel)
      expect(listField(md, 'allowed-tools')).toContain('Skill')
      expect(md).toContain(`\`${SKILL}\``)
    })
  }

  for (const agent of PRELOADERS) {
    it(`conductor-${agent}: preloads the skill`, () => {
      expect(frontmatter(read(`agents/conductor-${agent}.md`))).toMatch(new RegExp(`^skills:\\n  - ${SKILL}$`, 'm'))
    })
  }

  for (const agent of NOT_LOADED) {
    it(`conductor-${agent}: does not preload the skill`, () => {
      expect(read(`agents/conductor-${agent}.md`)).not.toContain(SKILL)
    })
  }

  it('end-of-run summaries lead with the next action', () => {
    expect(read('commands/conductor/implement.md')).toMatch(/## Final Summary[\s\S]*```\nNext: review the PR/)
    expect(read('commands/conductor/breakdown.md')).toMatch(/```\nNext: run \/conductor:implement/)
    expect(read('commands/conductor/fix.md')).toMatch(/```\nNext: re-review the PR/)
  })
})
