import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ResizableRail } from './ResizableRail'

const KEY = 'rail_test'

function setup() {
  render(
    <ResizableRail storageKey={KEY}>
      <span>content</span>
    </ResizableRail>
  )
  const handle = screen.getByRole('separator')
  const rail = handle.parentElement as HTMLElement
  return { handle, rail }
}

describe('ResizableRail', () => {
  beforeEach(() => localStorage.clear())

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

  it('drags, clamps, and persists on mouseup', () => {
    const { handle, rail } = setup()
    fireEvent.mouseDown(handle, { clientX: 100 })
    fireEvent.mouseMove(window, { clientX: 150 })
    expect(rail.style.width).toBe('274px')
    expect(document.body.classList.contains('select-none')).toBe(true)
    fireEvent.mouseMove(window, { clientX: 5000 })
    expect(rail.style.width).toBe('480px')
    fireEvent.mouseMove(window, { clientX: -5000 })
    expect(rail.style.width).toBe('180px')
    fireEvent.mouseUp(window)
    expect(localStorage.getItem(KEY)).toBe('180')
    expect(document.body.classList.contains('select-none')).toBe(false)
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
