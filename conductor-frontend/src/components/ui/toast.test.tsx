import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ToastProvider, useToast } from './toast'

function Trigger() {
  const { showToast } = useToast()
  return (
    <button onClick={() => showToast('Moved to the trash', 'success', { label: 'View trash', href: '/app/projects/p1/trash' })}>
      go
    </button>
  )
}

describe('toast action', () => {
  it('shows a link beside the message and closes the toast when it is used', () => {
    render(<ToastProvider><Trigger /></ToastProvider>)
    fireEvent.click(screen.getByText('go'))

    const link = screen.getByRole('link', { name: 'View trash' })
    expect(link).toHaveAttribute('href', '/app/projects/p1/trash')

    fireEvent.click(link)
    expect(screen.queryByText('Moved to the trash')).not.toBeInTheDocument()
  })
})
