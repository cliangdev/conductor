import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { TOOLS } from '../mcp/index.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/**
 * Reads the live exported tool registry (TOOLS in src/mcp/index.ts) and diffs it against
 * assets/cli-manifest.json's mcpTools[] in both directions, so a rename or
 * addition in the registry can't silently drift from the published manifest
 * (which drives the Settings -> CLI reference page).
 */
function getRegisteredToolNames(): string[] {
  const names = TOOLS.map((t) => t.name)
  if (names.length === 0) throw new Error('The exported TOOLS registry is empty')
  return names
}

function getManifestToolNames(): string[] {
  const manifestPath = path.join(__dirname, '..', '..', 'assets', 'cli-manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    mcpTools: { name: string }[]
  }
  return manifest.mcpTools.map((t) => t.name)
}

describe('cli-manifest.json mcpTools sync', () => {
  it('every tool registered in mcp/index.ts is listed in cli-manifest.json', () => {
    const registered = getRegisteredToolNames()
    const manifest = getManifestToolNames()
    const missing = registered.filter((n) => !manifest.includes(n))
    expect(
      missing,
      `Tools registered in src/mcp/index.ts but missing from assets/cli-manifest.json mcpTools[]:\n${missing.map((n) => `  - ${n}`).join('\n')}`
    ).toEqual([])
  })

  it('cli-manifest.json does not reference a tool name absent from mcp/index.ts', () => {
    const registered = getRegisteredToolNames()
    const manifest = getManifestToolNames()
    const stale = manifest.filter((n) => !registered.includes(n))
    expect(
      stale,
      `assets/cli-manifest.json mcpTools[] references tool names no longer registered in src/mcp/index.ts:\n${stale.map((n) => `  - ${n}`).join('\n')}`
    ).toEqual([])
  })
})

describe('Settings -> CLI init and start text (P0-11)', () => {
  const manifestPath = path.join(__dirname, '..', '..', 'assets', 'cli-manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    commands: { name: string; description: string }[]
    mcpTools: { name: string; description: string }[]
  }
  const command = (n: string) => manifest.commands.find((c) => c.name === n)?.description ?? ''
  const tool = (n: string) => manifest.mcpTools.find((t) => t.name === n)?.description ?? ''
  const page = fs.readFileSync(
    path.join(__dirname, '..', '..', '..', 'conductor-frontend', 'src', 'app', 'app', 'projects', '[projectId]', 'settings', 'cli', 'page.tsx'),
    'utf8'
  )

  it('describes init and start as the P0-11 table does', () => {
    expect(command('init')).toBe(
      'Set up this repo: log in if needed, pick or create the project, write .mcp.json, and install the /conductor:* commands, skills and agents'
    )
    expect(command('start')).toMatch(/workflow runner/)
    expect(command('start')).toMatch(/self-hosted workflow jobs and web renders/)
    for (const n of ['init', 'start', 'stop', 'status']) {
      expect(command(n)).not.toMatch(/daemon|watch|sync/i)
    }
  })

  it('marks scaffold_document deprecated and describes the document tools', () => {
    expect(tool('scaffold_document')).toMatch(/^Deprecated/)
    expect(tool('edit_document')).toContain('baseContentHash')
    expect(tool('set_work_item_tasks')).toBeTruthy()
    expect(tool('get_work_item_tasks')).toBeTruthy()
  })

  it('the Settings page no longer says init starts a sync daemon', () => {
    expect(page).not.toMatch(/sync daemon/i)
    expect(page).toContain('conductor start')
    expect(page).toContain('self-hosted')
  })
})
