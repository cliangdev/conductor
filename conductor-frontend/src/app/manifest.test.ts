import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import manifest from './manifest'

describe('web app manifest', () => {
  const m = manifest()

  it('is named Conductor and launches standalone into the workspace redirect', () => {
    expect(m.name).toBe('Conductor')
    expect(m.display).toBe('standalone')
    expect(m.start_url).toBe('/app/projects')
  })

  it('declares 192, 512 and maskable icons whose files exist in public/', () => {
    const icons = m.icons ?? []
    expect(icons.some((i) => i.sizes === '192x192')).toBe(true)
    expect(icons.some((i) => i.sizes === '512x512' && i.purpose === 'any')).toBe(true)
    expect(icons.some((i) => i.purpose === 'maskable')).toBe(true)
    for (const icon of icons) {
      expect(existsSync(join(process.cwd(), 'public', icon.src))).toBe(true)
    }
  })
})
