import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { WorkflowDefinitionDto } from '@/types/workflow'

const push = vi.fn()
let searchParams = new URLSearchParams()

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))
vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1' }),
  usePathname: () => '/app/projects/proj-1/workflows',
  useRouter: () => ({ push, replace: vi.fn() }),
  useSearchParams: () => searchParams,
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 't' }) }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/components/auth/Can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import * as api from '@/lib/api'
import WorkflowsPage from './page'

const base = { projectId: 'proj-1', enabled: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
const automation: WorkflowDefinitionDto = {
  ...base, id: 'wf-a', name: 'Nightly digest', yaml: 'on:\n  schedule: "0 0 * * *"\n', kind: 'AUTOMATION',
}
const lifecycle: WorkflowDefinitionDto = {
  ...base, id: 'wf-l', name: 'Issue tracker', kind: 'LIFECYCLE', state: 'PUBLISHED',
  definition: { statuses: [{ id: 'OPEN' }, { id: 'DONE' }], noun: 'Issue' },
}

describe('WorkflowsPage below md', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    searchParams = new URLSearchParams()
    vi.mocked(api.apiGet).mockImplementation((url: string) =>
      Promise.resolve(url.includes('/runs') ? [] : [automation, lifecycle]),
    )
  })

  it('renders automation workflows as cards with the enable switch always visible', async () => {
    const { container } = render(<WorkflowsPage />)
    const card = (await screen.findByText('Nightly digest')).closest('[data-testid="responsive-card"]') as HTMLElement
    expect(container.querySelector('table')).not.toBeInTheDocument()
    expect(within(card).getByRole('switch', { name: 'Disable workflow' })).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('switch'))
    expect(push).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByText('Nightly digest'))
    expect(push).toHaveBeenCalledWith('/app/projects/proj-1/workflows/wf-a/runs')
  })

  it('renders lifecycle workflows as cards', async () => {
    searchParams = new URLSearchParams('tab=lifecycle')
    const { container } = render(<WorkflowsPage />)
    const card = (await screen.findByText('Issue tracker')).closest('[data-testid="responsive-card"]') as HTMLElement
    expect(container.querySelector('table')).not.toBeInTheDocument()
    expect(within(card).getByText('Noun')).toBeInTheDocument()
    expect(within(card).getByText('Issue')).toBeInTheDocument()
  })
})
