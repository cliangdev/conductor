import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { isDesktop } = vi.hoisted(() => ({ isDesktop: vi.fn(() => false) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'p1' }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok' }) }))
vi.mock('@/contexts/PermissionsContext', () => ({
  usePermissions: () => ({ can: () => true, loading: false }),
}))
vi.mock('@/components/layout/PageContainer', () => ({ PageContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock('@/components/layout/PageHeader', () => ({
  PageHeader: ({ actions }: { actions?: React.ReactNode }) => <div>{actions}</div>,
}))
vi.mock('@/components/workflow/lifecycle/StatechartEditor', () => ({ StatechartEditor: () => <div /> }))
vi.mock('@/components/workflow/lifecycle/StatechartDiagram', () => ({ StatechartDiagram: () => <div /> }))

import NewLifecycleWorkflowPage from './page'

describe('NewLifecycleWorkflowPage', () => {
  beforeEach(() => isDesktop.mockReturnValue(false))

  it('offers no Save or Discard below md', () => {
    render(<NewLifecycleWorkflowPage />)
    expect(screen.queryByRole('button', { name: /save draft/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Workflow name')).not.toBeInTheDocument()
  })

  it('keeps Save and Discard on desktop', () => {
    isDesktop.mockReturnValue(true)
    render(<NewLifecycleWorkflowPage />)
    expect(screen.getByRole('button', { name: /save draft/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument()
  })
})
