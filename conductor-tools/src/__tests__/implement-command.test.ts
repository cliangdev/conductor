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

  it('reads the synced local PRD and passes the full brief to coders', () => {
    expect(md).toContain('Read `{absolutePath}prd.html`')
    expect(md).not.toMatch(/(read|write)_document\(/)
    expect(md).toContain('conductor status')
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

  it('records decisions and a retro on the PRD', () => {
    expect(md).toContain('Write `{absolutePath}decisions.md`')
    expect(md).toContain('Write `{absolutePath}retro.md`')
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
