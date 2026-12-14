import { describe, expect, it } from 'vitest'
import { option, selection } from '@/components/marketing/test-fixtures'
import { EMPTY_DRAFT, buildSelectionPayload, draftFromTargets, seedPinterestOptions } from './selectionState'

const pinterest = option({ platform: 'pinterest', connectionId: 'pi', boards: [{ id: 'b1', name: 'Recipes' }] })
const KEY = 'pinterest pi'

describe('Pinterest option bag', () => {
  it('seeds from the persisted target and falls back to the draft when the server echoes none', () => {
    const target = { ...selection(pinterest, 'wi'), publishOptions: { boardId: 'b1', link: 'https://a.example' } }
    expect(seedPinterestOptions([target])).toEqual({ [KEY]: { boardId: 'b1', link: 'https://a.example' } })
    const bare = { ...selection(pinterest, 'wi'), publishOptions: null }
    expect(seedPinterestOptions([bare], { [KEY]: { boardId: 'b2' } })).toEqual({ [KEY]: { boardId: 'b2' } })
  })

  it('round-trips through the draft and into the set-replace payload', () => {
    const target = { ...selection(pinterest, 'wi'), publishOptions: { boardId: 'b1', aiModified: true } }
    const draft = draftFromTargets([target], EMPTY_DRAFT)
    expect(buildSelectionPayload([pinterest], draft)).toEqual([
      expect.objectContaining({ platform: 'pinterest', connectionId: 'pi', publishOptions: { boardId: 'b1', aiModified: true } }),
    ])
  })

  it('sends no publishOptions when nothing was set', () => {
    const draft = { ...EMPTY_DRAFT, keys: new Set([KEY]) }
    const [payload] = buildSelectionPayload([pinterest], draft)
    expect(payload).not.toHaveProperty('publishOptions')
  })
})
