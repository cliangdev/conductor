import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MyReviewsList } from './MyReviewsList'

const replace = vi.fn()
const bp = { isMobile: true, isDesktop: false }
const apiGet = vi.fn()
const views: Record<string, unknown> = {}

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' }, accessToken: 'tok' }) }))
vi.mock('@/lib/useBreakpoint', () => ({ useBreakpoint: () => bp }))
vi.mock('@/lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }))
vi.mock('@/lib/workflows', async (orig) => ({
  ...(await orig<typeof import('@/lib/workflows')>()),
  useWorkflowViewsSettled: () => ({ views, settled: true }),
  useSidebarWorkNav: () => ({
    entries: [{ slug: 'ENGINEERING', label: 'Issues', noun: 'Issue', area: 'ENGINEERING', createdAt: '' }],
    loading: false,
  }),
}))

const FALLBACK = '/app/projects/p1/engineering/issues?view=plans'
const base = { type: 'TASK', createdAt: '2026-01-01', updatedAt: '2026-01-01', workflow: 'ENGINEERING' }

beforeEach(() => {
  replace.mockReset()
  apiGet.mockReset()
  for (const k of Object.keys(views)) delete views[k]
  bp.isMobile = true
  bp.isDesktop = false
})

describe('MyReviewsList', () => {
  it('lists pending reviews first, each linked, at phone width', async () => {
    apiGet.mockResolvedValue([
      { ...base, id: 'a', title: 'Assigned one', status: 'IN_PROGRESS', displayId: 'ENG-1', assignee: { userId: 'me', name: 'Me' } },
      { ...base, id: 'b', title: 'Review me', status: 'IN_REVIEW', displayId: 'ENG-2', reviewers: [{ userId: 'me', name: 'Me' }] },
      { ...base, id: 'c', title: 'Already reviewed', status: 'IN_REVIEW', displayId: 'ENG-3', reviewers: [{ userId: 'me', name: 'Me', reviewVerdict: 'APPROVED' }] },
    ])
    render(<MyReviewsList projectId="p1" fallbackHref={FALLBACK} />)
    const links = await screen.findAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual([
      expect.stringContaining('Review me'),
      expect.stringContaining('Assigned one'),
    ])
    expect(links[0]).toHaveAttribute('href', '/app/projects/p1/engineering/issues/ENG-2')
    expect(replace).not.toHaveBeenCalled()
  })

  it('falls back to the normal home when there is nothing for the user', async () => {
    apiGet.mockResolvedValue([])
    render(<MyReviewsList projectId="p1" fallbackHref={FALLBACK} />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(FALLBACK))
  })

  it('falls back when loading fails', async () => {
    apiGet.mockRejectedValue(new Error('boom'))
    render(<MyReviewsList projectId="p1" fallbackHref={FALLBACK} />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(FALLBACK))
  })

  it('leaves desktop unchanged: goes straight to the normal home without loading reviews', async () => {
    bp.isMobile = false
    bp.isDesktop = true
    render(<MyReviewsList projectId="p1" fallbackHref={FALLBACK} />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(FALLBACK))
    expect(apiGet).not.toHaveBeenCalled()
  })

  it('reads terminal statuses from the Workflow definition, not a name list', async () => {
    views.ENGINEERING = {
      statuses: [
        { id: 'SHELVED', label: 'Shelved', category: 'open', terminal: true },
        { id: 'DONE', label: 'Done', category: 'open' },
      ],
    }
    apiGet.mockResolvedValue([
      { ...base, id: 'a', title: 'Shelved', status: 'SHELVED', displayId: 'ENG-1', assignee: { userId: 'me', name: 'Me' } },
      { ...base, id: 'b', title: 'Done but open here', status: 'DONE', displayId: 'ENG-2', assignee: { userId: 'me', name: 'Me' } },
    ])
    render(<MyReviewsList projectId="p1" fallbackHref={FALLBACK} />)
    const links = await screen.findAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0].textContent).toContain('Done but open here')
  })
})
