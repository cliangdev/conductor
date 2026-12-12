import { describe, it, expect } from 'vitest'
import { groupVersions } from './groupVersions'
import type { VersionSummary } from '@/lib/document-versions-api'

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, 0) + minutes * 60_000).toISOString()
const v = (number: number, minutes: number, label: string, userId: string | null = null): VersionSummary => ({
  number, author: { userId, label }, source: 'agent', createdAt: at(minutes),
})

describe('groupVersions', () => {
  it('breaks a group when the gap to the next save is over 10 minutes, and keeps exactly 10 together', () => {
    const entries = groupVersions([v(4, 30, 'Claude'), v(3, 20, 'Claude'), v(2, 9, 'Claude'), v(1, 0, 'Claude')])
    expect(entries.map((e) => (e.kind === 'group' ? e.versions.map((x) => x.number) : [e.version.number])))
      .toEqual([[4, 3], [2, 1]])
  })

  it('does not group saves by different authors, and tells two people with one label apart by id', () => {
    const entries = groupVersions([v(3, 2, 'Bryan', 'u1'), v(2, 1, 'Bryan', 'u2'), v(1, 0, 'Claude')])
    expect(entries.every((e) => e.kind === 'single')).toBe(true)
  })
})
