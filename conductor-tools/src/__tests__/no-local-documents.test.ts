import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const toolsDir = path.join(__dirname, '..', '..')
const repoRoot = path.join(toolsDir, '..')

const TEXT_EXT = /\.(md|json|ts|tsx|js|mjs|yaml|yml|html|txt)$/

/** Every text file under `rel` (relative to the repo root), skipping build output and test files. */
function walk(rel: string): string[] {
  const abs = path.join(repoRoot, rel)
  if (!fs.existsSync(abs)) return []
  if (fs.statSync(abs).isFile()) return [rel]
  const out: string[] = []
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = path.posix.join(rel, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '.next', '__tests__', 'tests'].includes(entry.name)) continue
      // docs/private is local-only and never committed, so it is never read.
      if (child === 'docs/private') continue
      out.push(...walk(child))
    } else if (TEXT_EXT.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name)) {
      out.push(child)
    }
  }
  return out
}

function read(rel: string): string {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8')
}

function offenders(files: string[], patterns: RegExp[], allow: Record<string, string> = {}): string[] {
  const hits: string[] = []
  for (const rel of files) {
    if (rel in allow) continue
    read(rel)
      .split('\n')
      .forEach((line, i) => {
        for (const p of patterns) if (p.test(line)) hits.push(`${rel}:${i + 1} ${p} -> ${line.trim().slice(0, 100)}`)
      })
  }
  return hits
}

describe('no local document files in shipped text', () => {
  it('TP-71: shipped assets have no local-file references', () => {
    const files = walk('conductor-tools/assets')
    expect(files.length).toBeGreaterThan(10)
    const banned = [/absolutePath/, /\.conductor\/issues/, /shasum/, /daemon\.log/, /Daemon: not running/]
    expect(offenders(files, banned)).toEqual([])
  })

  it('TP-72: docs, READMEs, manifest, web app and CLI strings describe one cloud copy', () => {
    const banned = [
      /sync daemon/i,
      /file watcher/i,
      /file sync/i,
      /\.conductor\/issues/,
      /auth\/sync/i,
      /local mirror/i,
      /sync process/i,
      /mirrored by the daemon/i,
    ]
    const files = [
      'README.md',
      'CLAUDE.md',
      'conductor-tools/README.md',
      ...walk('docs'),
      ...walk('conductor-tools/assets'),
      ...walk('conductor-frontend/src'),
      // CLI user-facing strings: command help and the next steps printed after init.
      ...walk('conductor-tools/src/commands'),
      'conductor-tools/src/lib/next-steps.ts',
      // MCP tool descriptions are shown to agents.
      ...walk('conductor-tools/src/mcp'),
    ]
    const allow: Record<string, string> = {
      'docs/work-item-documents.md': 'states that there is no local mirror and no file watcher',
      'conductor-tools/src/mcp/tools/documents/scaffold.ts': 'its description warns agents not to Write to .conductor/issues',
      'conductor-tools/src/mcp/queue.ts': 'code comment telling MCP queue entries from the old file watcher\'s',
      'conductor-frontend/src/components/marketing/creatives/CreativeEditor.tsx': '"local mirror" there is a type shim, unrelated to documents',
      'conductor-tools/src/commands/init.ts': 'code comment on the upgrade path that leaves an existing .conductor/issues alone',
    }
    expect(offenders(files, banned, allow)).toEqual([])
  })

  it('TP-72: scaffold_document appears only as deprecated', () => {
    const files = [
      'README.md',
      'CLAUDE.md',
      'conductor-tools/README.md',
      ...walk('docs'),
      ...walk('conductor-tools/assets'),
      ...walk('conductor-frontend/src'),
    ]
    const bad: string[] = []
    for (const rel of files) {
      read(rel)
        .split('\n')
        .forEach((line, i) => {
          // The manifest's `"name": "scaffold_document"` line is the entry whose description says Deprecated.
          if (/scaffold_document/.test(line) && !/deprecated/i.test(line) && !/^\s*"name": "scaffold_document",$/.test(line)) bad.push(`${rel}:${i + 1} ${line.trim().slice(0, 100)}`)
        })
    }
    expect(bad).toEqual([])
  })

  it('the manifest lists the document and task tools the CLI README names', () => {
    const readme = read('conductor-tools/README.md')
    for (const tool of ['edit_document', 'set_work_item_tasks', 'get_work_item_tasks']) {
      expect(readme).toContain(`\`${tool}\``)
    }
    expect(read('README.md')).toContain('docs/work-item-documents.md')
  })

  it('prd-tracking and CLAUDE.md do not describe a tasks.json on disk', () => {
    expect(offenders(['docs/prd-tracking.md', 'CLAUDE.md'], [/tasks\.json/])).toEqual([])
  })
})
