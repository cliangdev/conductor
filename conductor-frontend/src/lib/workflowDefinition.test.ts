import { describe, it, expect } from 'vitest'
import { definitionFromWorkflowView } from './workflowDefinition'
import type { WorkflowView } from '@/types/workItem'

const view: WorkflowView = {
  slug: 'W', noun: 'Item', defaultView: 'list', version: 1, types: ['TASK'], statuses: [], transitions: [],
}

describe('definitionFromWorkflowView properties', () => {
  it('keeps an absent key absent', () => {
    expect('properties' in definitionFromWorkflowView(view)).toBe(false)
    expect('properties' in definitionFromWorkflowView({ ...view, properties: null })).toBe(false)
  })
  it('preserves an empty list', () => {
    expect(definitionFromWorkflowView({ ...view, properties: [] }).properties).toEqual([])
  })
  it('copies a declared list', () => {
    expect(definitionFromWorkflowView({ ...view, properties: ['schedule', 'priority'] }).properties).toEqual(['schedule', 'priority'])
  })
})
