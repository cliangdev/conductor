import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { StepOutputsTable } from './StepOutputsTable'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))

describe('StepOutputsTable below md', () => {
  it('renders outputs as cards and keeps long values collapsible', () => {
    const long = 'x'.repeat(500)
    const { container } = render(<StepOutputsTable outputs={{ status: 'ok', blob: long }} />)
    expect(container.querySelector('table')).not.toBeInTheDocument()
    const cards = screen.getAllByTestId('responsive-card')
    expect(cards).toHaveLength(2)
    expect(within(cards[0]).getByText('status')).toBeInTheDocument()
    expect(within(cards[0]).getByText('ok')).toBeInTheDocument()
    expect(cards[1].querySelector('details')).toBeInTheDocument()
  })
})
