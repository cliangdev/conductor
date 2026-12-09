import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { isDesktop } = vi.hoisted(() => ({ isDesktop: vi.fn(() => false) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('next/navigation', () => ({ useParams: () => ({ projectId: 'p1', workflowId: 'w1' }) }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok' }) }))
vi.mock('@/contexts/PermissionsContext', () => ({ usePermissions: () => ({ can: () => true }) }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/lib/workflows', () => ({
  isLifecycleWorkflow: () => true,
  publishWorkflow: vi.fn(),
  updateLifecycleWorkflow: vi.fn(),
}))
const ctx = vi.hoisted(() => ({
  workflow: { id: 'w1', name: 'W', definition: { id: 'W', statuses: [], transitions: [] } },
  setWorkflow: () => {},
  loading: false,
}))
vi.mock('@/contexts/WorkflowContext', () => ({ useWorkflow: () => ctx }))
vi.mock('@/components/workflow/lifecycle/StatechartEditor', () => ({ StatechartEditor: () => <div /> }))
vi.mock('@/components/workflow/lifecycle/StatechartDiagram', () => ({ StatechartDiagram: () => <div /> }))

import LifecycleEditorPage from './page'

describe('LifecycleEditorPage', () => {
  beforeEach(() => isDesktop.mockReturnValue(false))

  it('offers no Save draft or Publish below md', async () => {
    render(<LifecycleEditorPage />)
    expect(await screen.findByText('Diagram')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save draft/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument()
  })

  it('keeps Save draft and Publish on desktop', async () => {
    isDesktop.mockReturnValue(true)
    render(<LifecycleEditorPage />)
    expect(await screen.findByRole('button', { name: /save draft/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Publish' })).toBeInTheDocument()
  })
})
