import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const cancel = vi.fn(() => Promise.resolve())

vi.mock('next/dynamic', () => ({ default: () => () => <div data-testid="diagram" /> }))
vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'p1', workflowId: 'w1', runId: 'r1' }),
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 't' }) }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/components/auth/Can', () => ({ Can: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/lib/workflows', async () => {
  const actual = await vi.importActual<typeof import('@/lib/workflows')>('@/lib/workflows')
  return { ...actual, cancelWorkflowRun: (...a: unknown[]) => (cancel as (...x: unknown[]) => Promise<void>)(...a) }
})
vi.mock('@/lib/api', () => ({
  apiErrorMessage: () => 'err',
  apiGet: () => Promise.resolve({
    id: 'r1', status: 'RUNNING', triggerType: 'manual', startedAt: '2026-01-01T00:00:00Z',
    workflowYaml: 'name: x\njobs: {}\n',
    jobs: [{ id: 'j1', jobId: 'build', status: 'RUNNING', startedAt: '2026-01-01T00:00:00Z', steps: [] }],
  }),
}))

import RunDetailPage from './page'

describe('RunDetailPage below md', () => {
  it('keeps Cancel run full-width and clickable, and the diagram contained', async () => {
    render(<RunDetailPage />)
    const btn = await screen.findByRole('button', { name: 'Cancel run' })
    expect(btn).toHaveClass('max-md:w-full')
    fireEvent.click(btn)
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('p1', 'w1', 'r1', 't'))
    expect(screen.getByTestId('diagram').parentElement).toHaveClass('overflow-hidden', 'max-w-full', 'min-w-0')
    expect(screen.getByText('build')).toHaveClass('min-w-0')
  })
})
