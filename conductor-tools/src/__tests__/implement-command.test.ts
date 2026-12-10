import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ASSETS = path.join(here, '..', '..', 'assets', 'claude')
const read = (rel: string): string => fs.readFileSync(path.join(ASSETS, rel), 'utf8')

describe('/conductor:implement command', () => {
  const md = read('commands/conductor/implement.md')

  it('works in worktrees, never in the user checkout', () => {
    expect(md).toContain('worktree add')
    expect(md).not.toContain('git stash')
    expect(md).not.toContain('wip: stash before conductor:implement')
  })

  it('reads the PRD over MCP and passes the full brief to coders', () => {
    expect(md).toContain('read_document({issueId, filename: "prd.html"})')
    expect(md).toContain('"prd.md"')
    expect(md).not.toContain('conductor status')
    expect(md).not.toContain('Daemon')
    expect(md).toContain('{the task\'s description verbatim')
  })

  it('reviews every task, caps the fix loop and runs the local gate before pushing', () => {
    expect(md).toContain('conductor-reviewer')
    expect(md).toContain('at most 5 rounds')
    expect(md).toContain('Three strikes')
    expect(md).toContain('Local gate')
    expect(md).toMatch(/Never merge the PR, push to the default branch, or use `--no-verify`/)
  })

  it('undoes a failed merge so a re-merge brings the whole task, and runs git only in worktrees', () => {
    expect(md).toContain('git -C <integration worktree> reset --hard HEAD~1')
    expect(md).toContain('revert the revert')
    expect(md).toContain('git -C <integration worktree> merge --abort')
    expect(md).not.toMatch(/`git (merge|revert|rebase) /)
  })

  it('catches up before the gate and survives a re-run', () => {
    expect(md.indexOf('**Catch up.**')).toBeLessThan(md.indexOf('**Local gate.**'))
    expect(md).toContain('git -C <repo> remote set-head origin --auto')
    expect(md).toContain("gh pr view feat/{displayId}")
    expect(md).toContain('Run CLAUDE.md\'s setup steps (dependency install) in the new worktree')
  })

  it('reads and saves the older-schema task list over MCP, not from a tasks.json file', () => {
    expect(md).toContain("get_work_item_tasks({issueId: <the PRD's id>})")
    expect(md).toMatch(/older-schema task list \(schema 1 or 2, read with `get_work_item_tasks`/)
    expect(md).toContain("set_work_item_tasks({issueId: <the PRD's id>, tasks})")
    expect(md).toContain('never save from a result marked partial')
    expect(md).toContain('passing the list itself (`tasks` from the read), whole')
    expect(md).not.toContain('tasks.json')
  })

  it('records decisions and a retro on the PRD with write_document, reading first when one exists', () => {
    expect(md).toContain('write_document({issueId, filename: "decisions.md"')
    expect(md).toContain('write_document({issueId, filename: "retro.md"')
    expect(md).not.toMatch(/Write `\{absolutePath\}/)
  })

  // TP-69 · AC-P0-6.4
  it('briefs the reviewer (and every agent) with the Work Item and filename, not a path', () => {
    for (const bad of ['absolutePath', 'prdPath', 'testPlanPath', 'localPath', 'localContent', '.conductor/issues']) {
      expect(md).not.toContain(bad)
    }
    const templates = md.split('### 5b. Coder')[1]!.split('### 5c.')[0]!
    expect(templates).toContain('prdIssueId: {issueId}')
    expect(templates).toMatch(/PRD filename: \{prdFilename\}/)
    expect(templates).toContain('Test plan: `test-plan.md` on the same Work Item')
    const verifier = md.split('### 5c. Verifier')[1]!.split('### 5d.')[0]!
    expect(verifier).toContain('`prdIssueId`')
    const reviewer = md.split('### 5d. Reviewer')[1]!.split('### 5e.')[0]!
    expect(reviewer).toContain('`prdIssueId`')
    expect(reviewer).toContain('`prdFilename`')
    expect(reviewer).toContain('`test-plan.md`')
    const branch = md.split('## Step 6')[1]!.split('2. **Catch up.**')[0]!
    expect(branch).toContain('`prdIssueId`')
    expect(branch).toContain('`prdFilename`')
  })

  // TP-70 · AC-P0-6.6
  it('records results with edit_document and the hash it read, never a full write over the plan', () => {
    expect(md).toContain('edit_document({issueId, filename: "test-plan.md", baseContentHash')
    expect(md).toMatch(/hash from your last read or last edit/)
    expect(md).toMatch(/409.*read.*again.*redo only/s)
    expect(md).not.toMatch(/write_document\(\{issueId, filename: "test-plan\.md"[^)]*\}\)[^.]*over/)
    expect(md).not.toMatch(/Result cell in `testPlanPath`/)
    expect(md).toContain('Never write the whole plan back with `write_document`')
  })

  it('warns about a queued change with what is true now', () => {
    expect(md).not.toContain('drain the sync queue')
    expect(md).toContain('replays its own queue')
  })
})

describe('implement subagents', () => {
  it('keeps the reviewer read-only', () => {
    const reviewer = read('agents/conductor-reviewer.md')
    const tools = reviewer.match(/^tools: (.*)$/m)?.[1] ?? ''
    expect(tools).not.toMatch(/\b(Write|Edit|Agent|Task)\b/)
    expect(reviewer).toContain('"verdict"')
  })

  it('has the coder read CLAUDE.md and drops the missing stack-skill lookup', () => {
    const coder = read('agents/conductor-coder.md')
    expect(coder).toContain('Read `CLAUDE.md`')
    expect(coder).not.toContain('conductor-tools/assets/claude/skills/springboot')
  })
})
