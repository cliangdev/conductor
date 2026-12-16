import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { getAssetSrcDir } from '../lib/plugin-assets.js'

const assetDir = getAssetSrcDir()
const createDir = path.join(assetDir, 'skills', 'conductor-marketing-create')

function read(rel: string): string {
  return fs.readFileSync(path.join(assetDir, rel), 'utf8')
}

function modelOf(agent: string): string | undefined {
  const fm = read(`agents/conductor-marketing-${agent}.md`).match(/^---\n([\s\S]*?)\n---/)
  return fm?.[1]?.match(/^model:\s*(\S+)\s*$/m)?.[1]
}

/** The model each marketing agent is pinned to. The skill and the guide describe these tiers. */
const TIERS: Record<string, string> = {
  strategist: 'opus',
  ideator: 'opus',
  'creative-director': 'fable',
  scriptwriter: 'fable',
  'art-director': 'opus',
}

describe('marketing agent model tiers', () => {
  it.each(Object.entries(TIERS))('%s is pinned to %s', (agent, model) => {
    expect(modelOf(agent)).toBe(model)
  })

  it('the judge never runs on the ideators\' tier', () => {
    expect(modelOf('creative-director')).toBeDefined()
    expect(modelOf('creative-director')).not.toBe(modelOf('ideator'))
  })

  it('the creative director has the draft-review mode and the scriptwriter the hooks mode', () => {
    expect(read('agents/conductor-marketing-creative-director.md')).toContain('## Mode: draft-review')
    expect(read('agents/conductor-marketing-scriptwriter.md')).toContain('## Mode: hooks')
  })

  it('both flows send the finished draft to the reviewer', () => {
    for (const ref of ['team-run.md', 'direct.md']) {
      const text = fs.readFileSync(path.join(createDir, 'references', ref), 'utf8')
      expect(text, ref).toMatch(/conductor-marketing-creative-director"\)`?,\s+mode\s+`draft-review`/)
    }
  })

  it('the direct flow has the scriptwriter write the hooks', () => {
    const text = fs.readFileSync(path.join(createDir, 'references', 'direct.md'), 'utf8')
    expect(text).toMatch(/conductor-marketing-scriptwriter"\)`?,\s+mode\s+`hooks`/)
  })

  it('the team flow states the tiers the agent files pin', () => {
    const text = fs.readFileSync(path.join(createDir, 'references', 'team-run.md'), 'utf8')
    expect(text).toContain('the director and the scriptwriter run on Fable')
    expect(text).toContain('the ideators and the art director run on Opus')
    expect(text).not.toContain('use the top model tier')
  })

  it('the marketer guide states the same tiers', () => {
    const guide = fs.readFileSync(path.join(assetDir, '..', '..', '..', 'docs', 'creatives-guide.md'), 'utf8')
    for (const [agent, model] of Object.entries(TIERS)) {
      const label = agent.replace('-', ' ')
      const tier = model[0]!.toUpperCase() + model.slice(1)
      expect(guide, agent).toMatch(new RegExp(`\\| ${label}s? \\| ${tier} \\|`))
    }
    expect(guide).not.toMatch(/strategist, the judge and the scriptwriter use the top model/)
  })
})
