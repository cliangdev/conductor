import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const CLAUDE = path.join(here, '..', '..', 'assets', 'claude')
const read = (rel: string): string => fs.readFileSync(path.join(CLAUDE, rel), 'utf8')

describe('conductor-test-plan skill', () => {
  const skill = read('skills/conductor-test-plan/SKILL.md')

  it('defines every section of the plan, with a result per case', () => {
    for (const heading of [
      '## How tests run here',
      '## Surfaces touched',
      '## New behaviour',
      '## Regression',
      '## End-to-end journeys',
      '## Non-functional',
    ]) {
      expect(skill).toContain(heading)
    }
    expect(skill).toContain('| ID | Layer | Kind | Case | Covers | How | Task | Result |')
  })

  it('requires a case at every layer an acceptance criterion crosses, plus regression for dependents', () => {
    expect(skill).toContain('at **each layer it crosses**')
    expect(skill).toContain('New characterization test')
    expect(skill).toContain('Test only the API for a behaviour a user sees in the UI.')
  })

  it('saves through the sync process, and only the orchestrator edits it', () => {
    expect(skill).toContain('scaffold_document({issueId: <PRD id>, filename: "test-plan.md"})')
    // write_document only for a headless run, where there is no local file to sync.
    expect(skill.split('write_document(').length - 1).toBe(1)
    expect(skill).toContain('**Headless run** (no local project')
    expect(skill).toContain('Never write a fresh plan over an existing one.')
    expect(skill).toContain('**Only the orchestrator edits `test-plan.md`.**')
  })
})

describe('test plan wiring', () => {
  it('breakdown drafts the plan with the slices, lists cases in each brief, and saves it', () => {
    const md = read('commands/conductor/breakdown.md')
    expect(md).toContain('Skill(skill: "conductor-test-plan")')
    expect(md).toContain('**Verify:** (this task\'s cases in `test-plan.md`)')
    expect(md).toContain('## Step 6b — Write the Test Plan')
    expect(md).toContain('- the draft test plan.')
    expect(md).toMatch(/^allowed-tools:.*\bSkill\b/m)
  })

  it('the critic checks layers, regression, journeys and ownership', () => {
    const critic = read('agents/conductor-critic.md')
    for (const check of ['**Missing layer.**', '**Missing regression.**', '**Missing journey.**', '**Ownership.**']) {
      expect(critic).toContain(check)
    }
  })

  it('implement runs cases per task, regression after each merge, and journeys on the running app', () => {
    const md = read('commands/conductor/implement.md')
    expect(md).toContain('## Test cases (from test-plan.md)')
    expect(md).toContain('the regression cases for the surfaces it changed')
    expect(md).toContain('**End-to-end journeys.**')
    expect(md).toContain('Never mark a journey `pass` without driving it.')
    expect(md).toContain('a link to `test-plan.md` on the PRD')
    expect(md).toMatch(/^allowed-tools:.*\bSkill\b.*\bEdit\b/m)
  })

  it('runs journeys once on the merged branch, and only regression cases whose owner has merged', () => {
    const md = read('commands/conductor/implement.md')
    expect(md).toContain('**whose owning task has already merged**')
    expect(md).toContain('Journey cases are owned by `branch`')
    expect(md).toContain('Then re-run the local gate (the fix may break something else)')
    expect(read('skills/conductor-test-plan/SKILL.md')).toContain('Its task is always `branch`')
  })

  it('coder, verifier and reviewer work from the cases', () => {
    expect(read('agents/conductor-coder.md')).toContain('**Regression cases first.**')
    expect(read('agents/conductor-verifier.md')).toContain('| Case | Layer | Result | Evidence |')
    expect(read('agents/conductor-reviewer.md')).toContain('- **Untested**: compare the tests with the test plan.')
  })
})
