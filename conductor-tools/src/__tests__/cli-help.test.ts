import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { Command } from 'commander'
import { registerInit } from '../commands/init.js'
import { registerStart } from '../commands/start.js'
import { registerStop } from '../commands/stop.js'
import { registerStatus } from '../commands/status.js'

/**
 * TP-49 / AC-P0-11.2: the help for start, stop and status describes the workflow runner, never a file watcher
 * or document sync; and the CLI manifest (which feeds Settings -> CLI) says the same as the commands.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function program(): Command {
  const p = new Command()
  p.exitOverride()
  registerInit(p)
  registerStart(p)
  registerStop(p)
  registerStatus(p)
  return p
}

function fullHelp(name: string): string {
  const cmd = program().commands.find((c) => c.name() === name)!
  let out = ''
  cmd.configureOutput({ writeOut: (s) => { out += s }, writeErr: (s) => { out += s } })
  cmd.outputHelp()
  return out
}

const FORBIDDEN = [/watch/i, /\bsync/i, /file sync/i]

describe('TP-49 help text for start, stop and status', () => {
  for (const name of ['start', 'stop', 'status']) {
    it(`${name} --help mentions no file watcher or document sync`, () => {
      const text = fullHelp(name)
      for (const re of FORBIDDEN) expect(text, `${name} help matched ${re}`).not.toMatch(re)
      expect(text).not.toMatch(/document/i)
    })
  }

  it('start and stop describe the workflow runner; status lists runner state, queued MCP calls and unsent edits', () => {
    expect(fullHelp('start')).toMatch(/workflow runner/i)
    expect(fullHelp('start')).toMatch(/self-hosted/i)
    expect(fullHelp('stop')).toMatch(/workflow runner/i)
    const status = fullHelp('status')
    expect(status).toMatch(/runner state/i)
    expect(status).toMatch(/queued MCP calls/i)
    expect(status).toMatch(/unsent/i)
  })

  it('init no longer says it starts a daemon', () => {
    const text = fullHelp('init')
    expect(text).not.toMatch(/daemon|watch|\bsync/i)
  })
})

describe('CLI manifest entries match the commands', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'cli-manifest.json'), 'utf8')
  ) as { commands: { name: string; description: string }[] }

  for (const name of ['init', 'start', 'stop', 'status']) {
    it(`manifest description of ${name} equals the command's description`, () => {
      const entry = manifest.commands.find((c) => c.name === name)!
      const cmd = program().commands.find((c) => c.name() === name)!
      expect(entry.description).toBe(cmd.description())
    })
  }
})
