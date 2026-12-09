import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { DesktopOnlyNotice } from './desktop-only-notice'

describe('DesktopOnlyNotice', () => {
  beforeEach(() => sessionStorage.clear())

  it('shows the notice and dismisses it for the session', () => {
    const { unmount } = render(<DesktopOnlyNotice />)
    expect(screen.getByText(/best edited on desktop/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }))
    expect(screen.queryByText(/best edited on desktop/i)).not.toBeInTheDocument()
    unmount()
    render(<DesktopOnlyNotice />)
    expect(screen.queryByText(/best edited on desktop/i)).not.toBeInTheDocument()
  })
})
