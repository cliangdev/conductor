import { describe, it, expect } from 'vitest'
import { holdAtEdge, layoutRail, RAIL_GAP, type RailLayoutItem } from './layoutRail'

function noOverlap(items: RailLayoutItem[], positions: Record<string, number>, gap = RAIL_GAP) {
  const sorted = items.slice().sort((a, b) => positions[a.id] - positions[b.id])
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]
    expect(positions[sorted[i].id]).toBeGreaterThanOrEqual(positions[prev.id] + prev.height + gap)
  }
}

describe('layoutRail', () => {
  it('leaves well-spaced cards at their anchors', () => {
    const items = [
      { id: 'a', top: 0, height: 50 },
      { id: 'b', top: 200, height: 50 },
    ]
    const { positions, totalHeight } = layoutRail(items, null)
    expect(positions).toEqual({ a: 0, b: 200 })
    expect(totalHeight).toBe(250)
  })

  it('never overlaps cards, whichever is active', () => {
    const items = [
      { id: 'a', top: 100, height: 80 },
      { id: 'b', top: 110, height: 120 },
      { id: 'c', top: 120, height: 60 },
      { id: 'd', top: 400, height: 40 },
    ]
    for (const active of [null, 'a', 'b', 'c', 'd']) {
      noOverlap(items, layoutRail(items, active).positions)
    }
  })

  it('pins the active card exactly at its anchor and pushes the others away', () => {
    const items = [
      { id: 'a', top: 100, height: 80 },
      { id: 'b', top: 110, height: 80 },
      { id: 'c', top: 120, height: 80 },
    ]
    const { positions } = layoutRail(items, 'b')
    expect(positions.b).toBe(110)
    expect(positions.c).toBe(110 + 80 + RAIL_GAP)
    expect(positions.a).toBe(110 - 80 - RAIL_GAP)
  })

  it('keeps an 8px gap by default and honours a custom one', () => {
    const items = [
      { id: 'a', top: 0, height: 40 },
      { id: 'b', top: 0, height: 40 },
    ]
    expect(layoutRail(items, 'a').positions.b).toBe(48)
    expect(layoutRail(items, 'a', 16).positions.b).toBe(56)
  })

  it('does not push cards above the floor', () => {
    const items = [
      { id: 'a', top: 10, height: 100 },
      { id: 'b', top: 20, height: 100 },
      { id: 'c', top: 30, height: 100 },
    ]
    // Pinning c would push a and b to negative tops; the floor stacks them down from 0 instead.
    const { positions } = layoutRail(items, 'c')
    expect(Math.min(...Object.values(positions))).toBeGreaterThanOrEqual(0)
    noOverlap(items, positions)
    expect(positions.a).toBe(0)
    // A custom floor.
    expect(layoutRail(items, null, RAIL_GAP, 40).positions.a).toBe(40)
  })

  it('orders by anchor, not by input order', () => {
    const items = [
      { id: 'late', top: 300, height: 50 },
      { id: 'early', top: 10, height: 50 },
    ]
    const { positions } = layoutRail(items, null)
    expect(positions.early).toBeLessThan(positions.late)
  })

  it('treats an unknown active id as no active card', () => {
    const items = [{ id: 'a', top: 5, height: 20 }]
    expect(layoutRail(items, 'zzz').positions.a).toBe(5)
  })

  it('handles an empty rail', () => {
    expect(layoutRail([], null)).toEqual({ positions: {}, totalHeight: 0 })
  })
})

describe('holdAtEdge', () => {
  const card = (top: number, height = 100) => ({ id: 'a', top, height })

  it('leaves a card below the edge where it is', () => {
    expect(holdAtEdge([card(250)], 200)[0].top).toBe(250)
  })

  it('holds a card at the edge while its highlight is less than its height above it', () => {
    expect(holdAtEdge([card(199)], 200)[0].top).toBe(200)
    expect(holdAtEdge([card(100)], 200)[0].top).toBe(200)
  })

  it('then leaves it at its own place, out of view, so it stops taking room', () => {
    expect(holdAtEdge([card(99)], 200)[0].top).toBe(99)
    expect(holdAtEdge([card(0)], 200)[0].top).toBe(0)
  })

  it('does not let a card that has scrolled out of view push the cards below it', () => {
    const items = [
      { id: 'a', top: 0, height: 600 }, // its highlight is far above the edge
      { id: 'c', top: 710, height: 100 },
    ]
    const { positions } = layoutRail(holdAtEdge(items, 700), null)
    expect(positions.c).toBe(710)
  })

  it('does not lift a card out of view up to a tall held card before it', () => {
    const items = [
      { id: 'tall', top: 90, height: 400 }, // held at 400
      { id: 'gone', top: 100, height: 50 }, // out of view
    ]
    const held = holdAtEdge(items, 400)
    expect(held[0].top).toBe(400)
    expect(held[1].top).toBe(100)
  })

  it('never puts the focused card above the edge, however far above its highlight is', () => {
    // A highlight above a tall rail header at scrollTop 0 can never be scrolled down to the edge.
    expect(holdAtEdge([card(50)], 350, 'a')[0].top).toBe(350)
    expect(holdAtEdge([card(50)], 350)[0].top).toBe(50)
  })

  it('keeps document order for cards of different heights', () => {
    const items = [
      { id: 'a', top: 350, height: 100 }, // held at 400
      { id: 'b', top: 385, height: 20 }, // held at 400 too
    ]
    const held = holdAtEdge(items, 400)
    expect(held[0].top).toBe(400)
    expect(held[1].top).toBeGreaterThanOrEqual(held[0].top)
    const { positions } = layoutRail(held, null)
    expect(positions.a).toBeLessThan(positions.b)
  })
})
