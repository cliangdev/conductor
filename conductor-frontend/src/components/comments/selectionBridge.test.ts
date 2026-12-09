import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { bridgeSource } from '@/components/markdown/htmlBridge'
import { buildSelectionPayload } from './selectionBridge'
import { buildQuote, flattenText } from '@/lib/textQuote'

const BOX = { top: 1, left: 2, right: 30, bottom: 12, width: 28, height: 11, x: 2, y: 1, toJSON: () => ({}) }

beforeAll(() => {
  Range.prototype.getBoundingClientRect = () => BOX as DOMRect
  Range.prototype.getClientRects = () => [BOX] as unknown as DOMRectList
  new Function(bridgeSource)()
})

describe('selection bridge anchor', () => {
  const posted: Array<Record<string, unknown>> = []
  const onMessage = (e: MessageEvent) => {
    const d = e.data as Record<string, unknown> | null
    if (d && d.source === 'conductor-bridge') posted.push(d)
  }

  beforeEach(() => {
    posted.length = 0
    window.addEventListener('message', onMessage)
    document.body.innerHTML = '<section id="s"><h2>Title</h2><p>Reached 20 of 26 users in total.</p></section>'
  })
  afterEach(() => {
    window.removeEventListener('message', onMessage)
    window.getSelection()?.removeAllRanges()
  })

  function select() {
    const t = document.querySelector('p')!.firstChild as Text
    const range = document.createRange()
    range.setStart(t, 8)
    range.setEnd(t, 22)
    window.getSelection()!.addRange(range)
    return range
  }
  const selectionPost = () =>
    vi.waitFor(() => {
      const m = posted.find((p) => p.type === 'selection')
      expect(m).toBeDefined()
      return m!
    })

  it('emits the same anchor from mouseup and from selectionchange', async () => {
    select()
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    const fromMouse = await selectionPost()

    posted.length = 0
    window.getSelection()!.removeAllRanges()
    select()
    document.dispatchEvent(new Event('selectionchange'))
    const fromTouch = await selectionPost()

    expect(fromTouch).toEqual(fromMouse)
    expect(fromMouse.exact).toBe('20 of 26 users')
    expect(fromMouse.sectionId).toBe('s')
    expect(fromMouse.sectionTitle).toBe('Title')
  })

  it('builds the payload purely from the range, whatever event asked', () => {
    const range = select()
    const flat = flattenText(document.body)
    expect(buildSelectionPayload(range, flat, buildQuote)).toEqual(buildSelectionPayload(range, flat, buildQuote))
  })

  it('returns null for a range with no visible text', () => {
    const range = document.createRange()
    range.setStart(document.body, 0)
    range.setEnd(document.body, 0)
    expect(buildSelectionPayload(range, flattenText(document.body), buildQuote)).toBeNull()
  })
})
