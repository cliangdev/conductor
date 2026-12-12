import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { pageRoutesOnDisk, ROUTE_MANIFEST, ROUTE_VARIANTS } from './routes.manifest'

const APP_DIR = path.resolve(__dirname, '../../src/app/app')

function missingRoutes(onDisk: string[], manifest: string[]): string[] {
  return onDisk.filter((r) => !manifest.includes(r))
}

describe('route manifest', () => {
  const manifest = ROUTE_MANIFEST.map((e) => e.route)

  it('has an entry for every page.tsx under src/app/app', () => {
    const missing = missingRoutes(pageRoutesOnDisk(APP_DIR, fs, path), manifest)
    expect(missing, `Add to tests/e2e/routes.manifest.ts: ${missing.join(', ')}`).toEqual([])
  })

  it('names the route of a page.tsx that has no entry', () => {
    const fake = pageRoutesOnDisk(APP_DIR, fs, path).concat('/app/projects/[projectId]/fake-page')
    expect(missingRoutes(fake, manifest)).toEqual(['/app/projects/[projectId]/fake-page'])
  })

  it('detects a page.tsx added on disk', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-'))
    fs.mkdirSync(path.join(tmp, 'projects/[projectId]/brand-new'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'projects/[projectId]/brand-new/page.tsx'), '')
    expect(missingRoutes(pageRoutesOnDisk(tmp, fs, path), manifest)).toEqual(['/app/projects/[projectId]/brand-new'])
  })

  it('has no entries for pages that no longer exist', () => {
    const onDisk = pageRoutesOnDisk(APP_DIR, fs, path)
    expect(manifest.filter((r) => !onDisk.includes(r))).toEqual([])
  })

  it('opens every variant on a route the manifest lists', () => {
    expect(ROUTE_VARIANTS.filter((v) => !manifest.includes(v.route))).toEqual([])
  })

  it('has no duplicate entries', () => {
    expect(new Set(manifest).size).toBe(manifest.length)
  })
})
