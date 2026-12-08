import { describe, it, expect } from 'vitest'
import { workflowProperties } from './workflowProperties'
import type { WorkflowView } from '@/types/workItem'

const base: WorkflowView = {
  slug: 'w', noun: 'Item', defaultView: 'list', version: 1, types: ['TASK'], statuses: [], transitions: [],
}

describe('workflowProperties', () => {
  it('infers everything when the key is absent', () => {
    const s = workflowProperties(base)
    expect([...s].sort()).toEqual(['appetite', 'dependencies', 'health', 'milestone', 'parent', 'priority', 'schedule'])
  })
  it('treats null like absent', () => {
    expect(workflowProperties({ ...base, properties: null }).has('priority')).toBe(true)
  })
  it('honours an empty list', () => {
    expect(workflowProperties({ ...base, properties: [] }).size).toBe(0)
  })
  it('returns exactly the declared list', () => {
    expect([...workflowProperties({ ...base, properties: ['schedule'] })]).toEqual(['schedule'])
  })
  it('drops schedule when inferring for a publishing Workflow', () => {
    const s = workflowProperties({ ...base, assetTypes: ['instagram_post'] })
    expect(s.has('schedule')).toBe(false)
    expect(s.has('priority')).toBe(true)
  })
  it('shows nothing optional while the view is loading', () => {
    expect(workflowProperties(undefined).size).toBe(0)
    expect(workflowProperties(undefined, false).size).toBe(0)
  })
  it('falls back to every property, schedule included, when the view could not be loaded', () => {
    const s = workflowProperties(undefined, true)
    expect(s.has('schedule')).toBe(true)
    expect(s.has('priority')).toBe(true)
  })
})
