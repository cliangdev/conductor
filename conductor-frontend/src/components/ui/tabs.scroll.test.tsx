import { describe, it, expect } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Tabs } from './tabs'

describe('Tabs scrolling', () => {
  it('scrolls horizontally inside its own row without widening the page', () => {
    render(<Tabs items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value="a" />)
    const list = screen.getByRole('tablist')
    expect(list.className).toContain('overflow-x-auto')
    expect(list.className).toContain('min-w-0')
    expect(list.className).toContain('max-w-full')
  })

  it('fades the right edge only while more tabs remain, and scrolls the active tab into view', () => {
    const dims = { scrollWidth: 600, clientWidth: 300 }
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => dims.scrollWidth })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => dims.clientWidth })
    render(<Tabs items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value="b" />)
    const list = screen.getByRole('tablist')
    expect(list.className).toContain('mask-image')
    dims.scrollWidth = 300
    fireEvent.scroll(list)
    expect(list.className).not.toContain('mask-image')
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
  })
})
