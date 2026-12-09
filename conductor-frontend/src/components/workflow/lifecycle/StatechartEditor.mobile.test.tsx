import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { isDesktop } = vi.hoisted(() => ({ isDesktop: vi.fn(() => false) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('./StatechartDiagram', () => ({ StatechartDiagram: () => <div data-testid="diagram" /> }))

import { StatechartEditor } from './StatechartEditor'
import { emptyDefinition } from '@/lib/workflowDefinition'

describe('StatechartEditor below md (AC-P0-5.3)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    isDesktop.mockReturnValue(false)
  })

  it('renders the diagram read-only with the notice and no edit controls', () => {
    render(<StatechartEditor value={emptyDefinition()} onChange={vi.fn()} />)
    expect(screen.getByTestId('diagram')).toBeInTheDocument()
    expect(screen.getByText(/best edited on desktop/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add status/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('still renders the editor on desktop', () => {
    isDesktop.mockReturnValue(true)
    render(<StatechartEditor value={emptyDefinition()} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: /add status/i })).toBeInTheDocument()
    expect(screen.queryByText(/best edited on desktop/i)).not.toBeInTheDocument()
  })
})
