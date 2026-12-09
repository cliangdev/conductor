import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Tabs } from './tabs'

describe('Tabs scrolling', () => {
  it('scrolls horizontally inside its own row without widening the page', () => {
    render(<Tabs items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} value="a" />)
    const list = screen.getByRole('tablist')
    expect(list.className).toContain('overflow-x-auto')
    expect(list.className).toContain('min-w-0')
    expect(list.className).toContain('max-w-full')
  })
})
