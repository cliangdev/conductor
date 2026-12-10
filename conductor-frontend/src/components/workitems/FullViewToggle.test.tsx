import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FullViewToggle } from './FullViewToggle'

describe('FullViewToggle', () => {
  it('is not hidden at any screen size when closed', () => {
    render(<FullViewToggle open={false} onToggle={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Full view' })
    expect(button.className).not.toMatch(/(^|\s)(max-\w+:)?hidden(\s|$)|sm:inline-flex/)
  })

  it('is labelled Exit full view when open', () => {
    render(<FullViewToggle open onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Exit full view' })).toBeInTheDocument()
  })
})
