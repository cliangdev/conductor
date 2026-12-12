import { describe, it, expect } from 'vitest'
import { fireEvent, renderHook } from '@testing-library/react'
import { revealInList, useRevealActive } from './revealInList'

function setup(cardTop: number, cardHeight: number) {
  const list = document.createElement('div')
  const card = document.createElement('div')
  card.dataset.commentId = 'c1'
  list.appendChild(card)
  list.getBoundingClientRect = () => ({ top: 100, bottom: 500 }) as DOMRect
  card.getBoundingClientRect = () => ({ top: cardTop, bottom: cardTop + cardHeight }) as DOMRect
  list.scrollTop = 1000
  return list
}

describe('revealInList', () => {
  it('leaves a card that is already in view alone', () => {
    const list = setup(200, 100)
    revealInList(list, 'c1')
    expect(list.scrollTop).toBe(1000)
  })

  it('scrolls up to a card above the view', () => {
    const list = setup(50, 100)
    revealInList(list, 'c1')
    expect(list.scrollTop).toBe(1000 - 58)
  })

  it('scrolls down just far enough to show a card below the view', () => {
    const list = setup(450, 100)
    revealInList(list, 'c1')
    expect(list.scrollTop).toBe(1000 + 58)
  })

  it('shows a card taller than the list from its top', () => {
    const list = setup(450, 800)
    revealInList(list, 'c1')
    expect(list.scrollTop).toBe(1000 + 342)
  })

  it('does nothing for a card that is not in the list', () => {
    const list = setup(450, 100)
    revealInList(list, 'nope')
    expect(list.scrollTop).toBe(1000)
  })
})

describe('useRevealActive', () => {
  function harness() {
    const list = setup(200, 100)
    const card = list.querySelector('[data-comment-id]') as HTMLElement
    const moveCard = (top: number) => {
      card.getBoundingClientRect = () => ({ top, bottom: top + 100 }) as DOMRect
    }
    const ref = { current: list }
    const hook = renderHook(({ active, layout }) => useRevealActive(ref, active, layout), {
      initialProps: { active: null as string | null, layout: 'a' },
    })
    return { list, moveCard, hook }
  }

  it('follows the focused card when the list changes under it', () => {
    const { list, moveCard, hook } = harness()
    hook.rerender({ active: 'c1', layout: 'a' })
    expect(list.scrollTop).toBe(1000) // already in view
    moveCard(600) // e.g. its highlight was placed and the card moved down the list
    hook.rerender({ active: 'c1', layout: 'b' })
    expect(list.scrollTop).toBe(1000 + 208)
  })

  it('stops following once the reader scrolls the list', () => {
    const { list, moveCard, hook } = harness()
    hook.rerender({ active: 'c1', layout: 'a' })
    fireEvent.wheel(list)
    moveCard(600)
    hook.rerender({ active: 'c1', layout: 'b' })
    expect(list.scrollTop).toBe(1000)
  })
})
