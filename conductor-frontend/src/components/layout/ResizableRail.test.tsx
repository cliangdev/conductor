import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { ResizableRail } from './ResizableRail'

const KEY = 'rail_test'
const ptr = (clientX: number, extra: Record<string, unknown> = {}) => ({
  button: 0,
  isPrimary: true,
  pointerId: 1,
  clientX,
  ...extra,
})

function setup() {
  const utils = render(
    <ResizableRail storageKey={KEY} contentClassName="overflow-y-auto">
      <span>content</span>
    </ResizableRail>
  )
  const handle = screen.getByRole('separator')
  const rail = handle.parentElement as HTMLElement
  return { handle, rail, ...utils }
}

describe('ResizableRail', () => {
  const originalWidth = window.innerWidth

  beforeEach(() => {
    localStorage.clear()
    window.innerWidth = 2000
  })
  afterEach(() => {
    window.innerWidth = originalWidth
    vi.restoreAllMocks()
    document.body.classList.remove('select-none')
  })

  it('renders default width', () => {
    const { rail } = setup()
    expect(rail.style.width).toBe('224px')
  })

  it('restores stored width', () => {
    localStorage.setItem(KEY, '300')
    const { rail } = setup()
    expect(rail.style.width).toBe('300px')
  })

  it('ignores a NaN stored value', () => {
    localStorage.setItem(KEY, 'abc')
    const { rail } = setup()
    expect(rail.style.width).toBe('224px')
  })

  it('keeps the handle outside the scrolling content wrapper', () => {
    const { handle, rail } = setup()
    expect(handle.parentElement).toBe(rail)
    expect(rail.className).not.toContain('overflow-y-auto')
    expect(screen.getByText('content').parentElement?.className).toContain('overflow-y-auto')
  })

  it('drags with pointer events, clamps, and persists on pointerup', () => {
    const { handle, rail } = setup()
    fireEvent.pointerDown(handle, ptr(100))
    fireEvent.pointerMove(handle, ptr(150))
    expect(rail.style.width).toBe('274px')
    expect(document.body.classList.contains('select-none')).toBe(true)
    fireEvent.pointerMove(handle, ptr(5000))
    expect(rail.style.width).toBe('480px')
    fireEvent.pointerMove(handle, ptr(-5000))
    expect(rail.style.width).toBe('180px')
    fireEvent.pointerUp(handle, ptr(-5000))
    expect(localStorage.getItem(KEY)).toBe('180')
    expect(document.body.classList.contains('select-none')).toBe(false)
  })

  it('does not start a drag on right-click', () => {
    const { handle, rail } = setup()
    fireEvent.pointerDown(handle, ptr(100, { button: 2 }))
    fireEvent.pointerMove(handle, ptr(200))
    expect(rail.style.width).toBe('224px')
    expect(document.body.classList.contains('select-none')).toBe(false)
  })

  it('ends the drag on pointercancel', () => {
    const { handle, rail } = setup()
    fireEvent.pointerDown(handle, ptr(100))
    fireEvent.pointerMove(handle, ptr(120))
    fireEvent.pointerCancel(handle, ptr(120))
    expect(document.body.classList.contains('select-none')).toBe(false)
    expect(localStorage.getItem(KEY)).toBe('244')
    fireEvent.pointerMove(handle, ptr(300))
    expect(rail.style.width).toBe('244px')
  })

  it('removes select-none when unmounted mid-drag', () => {
    const { handle, unmount } = setup()
    fireEvent.pointerDown(handle, ptr(100))
    expect(document.body.classList.contains('select-none')).toBe(true)
    unmount()
    expect(document.body.classList.contains('select-none')).toBe(false)
  })

  it('caps the max at 35% of a narrow window', () => {
    window.innerWidth = 800
    const { handle, rail } = setup()
    expect(handle.getAttribute('aria-valuemax')).toBe('280')
    fireEvent.pointerDown(handle, ptr(0))
    fireEvent.pointerMove(handle, ptr(5000))
    expect(rail.style.width).toBe('280px')
  })

  it('clamps display on window resize without saving', () => {
    localStorage.setItem(KEY, '400')
    const { rail } = setup()
    expect(rail.style.width).toBe('400px')
    act(() => {
      window.innerWidth = 800
      window.dispatchEvent(new Event('resize'))
    })
    expect(rail.style.width).toBe('280px')
    expect(localStorage.getItem(KEY)).toBe('400')
  })

  it('restores the saved width after opening in a narrow window and widening it', () => {
    localStorage.setItem(KEY, '400')
    window.innerWidth = 800
    const { rail } = setup()
    expect(rail.style.width).toBe('280px')
    act(() => {
      window.innerWidth = 2000
      window.dispatchEvent(new Event('resize'))
    })
    expect(rail.style.width).toBe('400px')
  })

  it('survives blocked storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const { handle, rail } = setup()
    expect(rail.style.width).toBe('224px')
    expect(() => {
      fireEvent.pointerDown(handle, ptr(100))
      fireEvent.pointerMove(handle, ptr(130))
      fireEvent.pointerUp(handle, ptr(130))
    }).not.toThrow()
    expect(rail.style.width).toBe('254px')
  })

  it('resets on double-click', () => {
    localStorage.setItem(KEY, '300')
    const { handle, rail } = setup()
    fireEvent.doubleClick(handle)
    expect(rail.style.width).toBe('224px')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('resizes with arrow keys and persists', () => {
    const { handle, rail } = setup()
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(rail.style.width).toBe('240px')
    expect(localStorage.getItem(KEY)).toBe('240')
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(rail.style.width).toBe('208px')
    expect(handle.getAttribute('aria-valuenow')).toBe('208')
  })
})
