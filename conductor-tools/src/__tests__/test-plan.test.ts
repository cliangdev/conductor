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

  it('saves with write_document, records results with edit_document, and only the orchestrator edits it', () => {
    expect(skill).toContain('read_document({issueId, filename: "test-plan.md"})')
    expect(skill).toContain('write_document({issueId, filename: "test-plan.md", content})')
    expect(skill).toContain('edit_document')
    expect(skill).toContain('baseContentHash')
    expect(skill).toContain('Never write a fresh plan over an existing one.')
    expect(skill).toContain('**Only the orchestrator edits `test-plan.md`.**')
  })

  it('requires look-and-feel cases on a real browser or device, judged against a design reference', () => {
    expect(skill).toContain('## Look and feel')
    for (const kind of ['**Visual**', '**Layout**', '**Accessibility**', '**UX**', '**Design review**']) {
      expect(skill).toContain(kind)
    }
    expect(skill).toContain('**while it is open**')
    expect(skill).toContain('**Design reference.**')
    expect(skill).toContain('Treat a jsdom or test-renderer test as proof of layout, a breakpoint, a style or dark mode.')
    expect(skill).toContain('the only way a visual baseline image may be updated')
    expect(skill).not.toContain('only where the repo already tests it')
  })

  it('has no local file, daemon or scaffold step left', () => {
    for (const stale of ['scaffold_document', 'absolutePath', 'testPlanPath', 'sync process', 'Headless run', 'with the Write tool']) {
      expect(skill).not.toContain(stale)
    }
    expect(skill).not.toMatch(/^allowed-tools:.*\b(Write|Edit)\b/m)
  })

  it('records a result by editing the row, keeping the anchor unique, and handles 409 and 422', () => {
    expect(skill).toMatch(/Result cell/)
    expect(skill).toMatch(/\| TP-n \||row's id/)
    expect(skill).toMatch(/409/)
    expect(skill).toMatch(/422/)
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
    for (const check of ['**Missing layer.**', '**Missing regression.**', '**Missing journey.**', '**Ownership.**', '**Missing look and feel.**', '**Style tested in jsdom.**', '**No design reference.**']) {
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
    expect(md).toMatch(/^allowed-tools:.*mcp__conductor__\*.*\bSkill\b/m)
  })

  it('runs journeys once on the merged branch, and only regression cases whose owner has merged', () => {
    const md = read('commands/conductor/implement.md')
    expect(md).toContain('**whose owning task has already merged**')
    expect(md).toContain('Journey cases are owned by `branch`')
    expect(md).toContain('Then re-run the local gate (the fix may break something else)')
    expect(read('skills/conductor-test-plan/SKILL.md')).toContain('Its task is always `branch`')
  })

  it('implement runs look-and-feel cases and a design review of screenshots, never updating baselines to pass', () => {
    const md = read('commands/conductor/implement.md')
    expect(md).toContain('5. **Look and feel.**')
    expect(md).toContain('Never update a baseline just to make a case pass.')
    expect(md).toContain('`conductor-reviewer` in `design` mode')
    expect(read('agents/conductor-reviewer.md')).toContain('## Design mode')
    expect(read('agents/conductor-coder.md')).toContain('never in jsdom, which has no CSS or layout')
    expect(read('skills/conductor-prd/SKILL.md')).toContain('**No mockup: the design system is the reference**')
  })

  it('coder, verifier and reviewer work from the cases', () => {
    expect(read('agents/conductor-coder.md')).toContain('**Regression cases first.**')
    expect(read('agents/conductor-verifier.md')).toContain('| Case | Layer | Result | Evidence |')
    expect(read('agents/conductor-reviewer.md')).toContain('- **Untested**: compare the tests with the test plan.')
  })
})
