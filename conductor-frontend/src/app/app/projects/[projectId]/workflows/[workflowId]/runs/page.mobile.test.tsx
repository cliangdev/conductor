import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { WorkflowRunDto } from '@/types/workflow'

const push = vi.fn()

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))
vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1', workflowId: 'wf-1' }),
  usePathname: () => '/app/projects/proj-1/workflows/wf-1/runs',
  useRouter: () => ({ push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 't' }) }))
vi.mock('@/contexts/WorkflowContext', () => ({
  useWorkflow: () => ({ workflow: { name: 'Nightly digest', enabled: true }, loading: false, refetch: vi.fn(), setWorkflow: vi.fn() }),
}))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/components/auth/Can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onSelect }: { children: React.ReactNode; onSelect?: () => void }) => (
    <button type="button" onClick={onSelect}>{children}</button>
  ),
}))

const run: WorkflowRunDto = {
  id: 'RUNN0002', workflowId: 'wf-1', triggerType: 'schedule', status: 'RUNNING',
  startedAt: '2026-07-26T00:00:00Z',
} as WorkflowRunDto

vi.mock('@/lib/workflows', async () => {
  const actual = await vi.importActual<typeof import('@/lib/workflows')>('@/lib/workflows')
  return {
    ...actual,
    listWorkflowRuns: () => Promise.resolve([run]),
    listScheduleSkips: () => Promise.resolve([]),
  }
})

import RunListPage from './page'

describe('RunListPage below md', () => {
  it('renders runs as cards with the cancel action visible and no table', async () => {
    const { container } = render(<RunListPage />)
    const card = (await screen.findAllByTestId('responsive-card'))[0]
    expect(container.querySelector('table')).not.toBeInTheDocument()
    expect(within(card).getByText('RUNN0002')).toBeInTheDocument()
    expect(within(card).getByText('Trigger')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Cancel run' })).toBeInTheDocument()
    fireEvent.click(within(card).getByText('Trigger'))
    expect(push).toHaveBeenCalledWith('/app/projects/proj-1/workflows/wf-1/runs/RUNN0002')
  })
})
