import { describe, it, expect } from 'vitest'
import { documentKindOf } from './documentKind'

describe('documentKindOf', () => {
  it.each([
    ['prd.html', 'PRD'], ['prd.md', 'PRD'], ['test-plan.md', 'Test plan'], ['critique.md', 'Critique'],
    ['decisions.md', 'Decisions'], ['retro.md', 'Retro'], ['tasks.json', 'Tasks'],
  ])('%s is a %s', (filename, kind) => expect(documentKindOf(filename)).toBe(kind))

  it('gives other files no chip', () => {
    expect(documentKindOf('notes.md')).toBeUndefined()
  })
})
