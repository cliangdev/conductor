import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

// The PRD skill saves and edits through Conductor's document tools, never through a local file or the sync
// process. Text checks over the shipped assets (imitating implement-command.test.ts).
const here = path.dirname(fileURLToPath(import.meta.url))
const ASSETS = path.join(here, '..', '..', 'assets', 'claude')
const read = (rel: string): string => fs.readFileSync(path.join(ASSETS, rel), 'utf8')

const FILES = [
  'skills/conductor-prd/SKILL.md',
  'skills/conductor-prd/references/markdown.md',
  'skills/conductor-prd/references/mockups.md',
  'skills/conductor-prd/references/import.md',
  'commands/conductor/prd.md',
]
const skill = read('skills/conductor-prd/SKILL.md')
const markdown = read('skills/conductor-prd/references/markdown.md')
const mockups = read('skills/conductor-prd/references/mockups.md')
const importRef = read('skills/conductor-prd/references/import.md')
const command = read('commands/conductor/prd.md')

describe('TP-67 the PRD skill needs no daemon, creates with write_document and edits with edit_document', () => {
  it.each(FILES)('%s mentions no sync process, local issue path or local-file save', (rel) => {
    const text = read(rel)
    expect(text).not.toMatch(/daemon/i)
    expect(text).not.toMatch(/sync process/i)
    expect(text).not.toMatch(/conductor (start|status)\b/)
    expect(text).not.toMatch(/absolutePath|localPath|prdPath/)
    expect(text).not.toMatch(/\.conductor\b/)
    expect(text).not.toContain('scaffold_document')
    expect(text).not.toMatch(/shasum/)
    expect(text).not.toMatch(/\b(cp|rm) "/)
    expect(text).not.toMatch(/\b(Write|Edit) tool\b|\bEdit `|\bWrite (it|the page|the skeleton)\b/)
  })

  it('neither the skill nor the command lists the Write or Edit tool', () => {
    for (const text of [skill, command]) {
      const tools = text.match(/^allowed-tools: (.*)$/m)![1]!
      expect(tools).not.toMatch(/\b(Write|Edit)\b/)
      expect(tools).toContain('mcp__conductor__*')
    }
  })

  it('creates prd.html from the shipped template path with write_document', () => {
    expect(skill).toContain('write_document({issueId, filename: "prd.html", path: "${CLAUDE_SKILL_DIR}/template.html"})')
  })

  it('falls back to the template text as content when the path is refused, quoting the refusal', () => {
    expect(skill).toContain('path refused: the path is outside the allowed directory')
    expect(skill).toMatch(/Read `\$\{CLAUDE_SKILL_DIR\}\/template\.html`[^\n]*`content`/)
    expect(skill).toMatch(/verbatim|unchanged/)
  })

  it('edits through read_document and edit_document with the chained hash', () => {
    expect(skill).toContain('read_document')
    expect(skill).toContain('edit_document')
    expect(skill).toMatch(/baseContentHash/)
    expect(skill).toMatch(/returned `contentHash`/)
  })

  it('handles 409, 422 and 428 and never overwrites a reviewer change', () => {
    expect(skill).toMatch(/409[^\n]*read[^\n]*again/i)
    expect(skill).toMatch(/422/)
    expect(skill).toMatch(/428/)
    expect(skill).toMatch(/never overwrite/i)
  })

  it('explains oldText: exact stored text, unique, no numbered-line prefixes, atomic batch', () => {
    expect(skill).toMatch(/oldText/)
    expect(skill).toMatch(/exactly/)
    expect(skill).toMatch(/line number and tab/)
    expect(skill).toMatch(/replaceAll/)
    expect(skill).toMatch(/all or nothing/)
  })

  it('names anchors from the shipped template that are unique', () => {
    const template = read('skills/conductor-prd/template.html')
    for (const anchor of ['content="{issueId}"', '<title>{title}</title>', '<h1>{title}</h1>', '<p class="pending"><em>Pending: measurable outcomes.</em></p>']) {
      expect(skill).toContain(anchor)
      expect(template.split(anchor)).toHaveLength(2)
    }
  })

  it('replaces the compare-after-a-pause step with the hash check, in one line', () => {
    expect(skill).toMatch(/no separate check after a pause/i)
  })

  it('hands subagents the issue id and filename to read, not a path', () => {
    expect(skill).toMatch(/Fresh eyes[\s\S]*read_document\(\{issueId, filename\}\)/)
    expect(skill).toMatch(/conductor lint \{displayId\}[^\n]*from Conductor/)
  })

  it('the references save through the document tools', () => {
    expect(markdown).toContain('write_document({issueId, filename: "prd.md", content})')
    expect(mockups).toContain('write_document({issueId, filename: "mockup.html"')
    expect(importRef).toContain('write_document')
    expect(importRef).toContain('edit_document')
  })
})

describe('TP-66 the PRD skill switches HTML to markdown with delete_document', () => {
  it('creates prd.md first, verifies it, then deletes prd.html by its documentId', () => {
    const m = skill.match(/\*\*The user asks for markdown later:\*\*[\s\S]*?(?=\n   - \*\*|\n4\.)/)![0]
    expect(m).toContain('write_document')
    expect(m).toContain('delete_document({issueId, documentId})')
    expect(m).toMatch(/documentId/)
    expect(m.indexOf('write_document')).toBeLessThan(m.indexOf('delete_document'))
    expect(m).toMatch(/not found/)
  })

  it('says why prd.html must not stay', () => {
    expect(skill).toMatch(/breakdown and implement read `prd\.html` first/)
  })
})

describe('the import route saves exactly what the agent intends', () => {
  const step32 = importRef.match(/2\. `write_document\(\{issueId, filename: "prd\.html"[\s\S]*?(?=\n   3\.)/)![0]

  it('a converted page is saved as the full restructured text in content, never by path', () => {
    expect(step32).toMatch(/\*\*A converted page\*\*[^\n]*`content`/)
    expect(step32).toMatch(/restructured/)
    expect(step32).toMatch(/never `path`|not `path`/)
  })

  it('a converted page carries the new Work Item id in its conductor:issue-id meta before it is saved', () => {
    const converted = step32.split('**A converted page**')[1]!
    expect(converted).toMatch(/Work Item's id[^\n]*`conductor:issue-id`/)
    expect(converted).toMatch(/before (saving|the save)/i)
    expect(importRef).toMatch(/3\. \*\*Save the PRD\*\*[\s\S]*1\. SKILL\.md Phase 1, steps 1-2/)
  })

  it('the contents upgrade puts the CSS and script into a converted page before saving, and edits a saved one', () => {
    const upgrade = importRef.slice(importRef.indexOf('**Contents upgrade**'))
    expect(upgrade).toMatch(/converted page[^\n]*before saving/)
    expect(upgrade).toContain('edit_document')
  })

  it('path is tied only to a page kept as it is', () => {
    const withPath = step32.split('\n').filter((l) => l.includes('`path`') && !/never `path`/.test(l))
    expect(withPath).toHaveLength(1)
    expect(withPath[0]).toMatch(/kept as it is/)
  })
})
