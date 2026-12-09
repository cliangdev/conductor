import { describe, it, expect } from 'vitest'
import { registerPinnedBar } from './pinnedBars'

const read = (name: string) => document.documentElement.style.getPropertyValue(name)

describe('registerPinnedBar', () => {
  it('keeps the other bar value when one unmounts, and clears when none are left', () => {
    const post = registerPinnedBar({ fixed: true })
    const review = registerPinnedBar({ fixed: false })
    post.update(60)
    review.update(90)
    expect(read('--review-bar-h')).toBe('90px')
    expect(read('--fixed-bar-h')).toBe('60px')

    review.release()
    expect(read('--review-bar-h')).toBe('60px')
    expect(read('--fixed-bar-h')).toBe('60px')

    post.release()
    expect(read('--review-bar-h')).toBe('')
    expect(read('--fixed-bar-h')).toBe('')
  })

  it('a sticky bar never contributes to the fixed-bar padding variable', () => {
    const review = registerPinnedBar({ fixed: false })
    review.update(80)
    expect(read('--review-bar-h')).toBe('80px')
    expect(read('--fixed-bar-h')).toBe('')
    review.release()
  })
})
