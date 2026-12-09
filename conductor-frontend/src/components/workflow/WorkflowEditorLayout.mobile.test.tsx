import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { isDesktop } = vi.hoisted(() => ({ isDesktop: vi.fn(() => false) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('./MonacoYamlEditor', () => ({ default: () => <div data-testid="monaco" /> }))
vi.mock('./WorkflowDiagram', () => ({ default: () => <div data-testid="diagram" /> }))

import WorkflowEditorLayout from './WorkflowEditorLayout'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const props = { initialYaml: 'name: demo\njobs: {}', onSave: vi.fn(), onDiscard: vi.fn(), saving: false, error: null }

describe('WorkflowEditorLayout below md (AC-P0-5.3)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    isDesktop.mockReturnValue(false)
  })

  it('shows read-only YAML and the notice with no edit controls', () => {
    render(<WorkflowEditorLayout {...props} />)
    expect(screen.getByTestId('workflow-yaml-readonly').textContent).toContain('name: demo')
    expect(screen.getByText(/best edited on desktop/i)).toBeInTheDocument()
    expect(screen.queryByTestId('monaco')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
  })

  it('still renders the editor on desktop', async () => {
    isDesktop.mockReturnValue(true)
    render(<WorkflowEditorLayout {...props} />)
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(await screen.findByTestId('monaco')).toBeInTheDocument()
    expect(screen.queryByText(/best edited on desktop/i)).not.toBeInTheDocument()
  })
})
