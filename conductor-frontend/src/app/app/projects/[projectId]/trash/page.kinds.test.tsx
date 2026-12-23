import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const { getTrash, restoreFromTrash, toastError, toastSuccess } = vi.hoisted(() => ({
  getTrash: vi.fn(),
  restoreFromTrash: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))
vi.mock('@/lib/trash-api', () => ({ getTrash, restoreFromTrash }))
vi.mock('@/lib/api', () => ({ apiErrorMessage: (_e: unknown, fallback: string) => fallback }))
vi.mock('next/navigation', () => ({ useParams: () => ({ projectId: 'proj-1' }) }))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok' }) }))
vi.mock('@/contexts/PermissionsContext', () => ({ useCan: (capability: string) => capability === 'doc.edit' }))
vi.mock('@/components/ui/toast', () => ({ toastError, toastSuccess }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/PageTitleContext', () => ({ useSetPageTitle: () => {} }))

import TrashPage from './page'

const deletedAt = new Date(Date.now() - 3 * 3600_000).toISOString()

const workItemDocument = {
  kind: 'work_item_document',
  id: 'd-1',
  name: 'prd.md',
  location: 'COND-12 / prd.md',
  link: '/app/projects/proj-1/engineering/issues/COND-12',
  deletedBy: { id: 'u1', name: 'Ada Lovelace' },
  deletedAt,
  daysLeft: 29,
}

const wikiPage = {
  kind: 'wiki_page',
  id: 'w-1',
  name: 'Launch plan',
  location: 'notes/launch-plan.md',
  link: '/app/projects/proj-1/knowledge',
  deletedBy: { id: null, name: 'librarian' },
  deletedAt,
  daysLeft: 12,
}

describe('Trash page: Work Item documents and wiki pages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists a Work Item document with its display id and filename, and a wiki page with its path', async () => {
    getTrash.mockResolvedValue({ items: [workItemDocument, wikiPage], retentionDays: 30 })

    render(<TrashPage />)

    expect(await screen.findAllByText('prd.md')).not.toHaveLength(0)
    expect(screen.getAllByText('Work Item document').length).toBeGreaterThan(0)
    expect(screen.getAllByText('COND-12 / prd.md').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Wiki page').length).toBeGreaterThan(0)
    expect(screen.getAllByText('notes/launch-plan.md').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Launch plan').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Ada Lovelace').length).toBeGreaterThan(0)
    expect(screen.getAllByText('librarian').length).toBeGreaterThan(0)
  })

  it('links the location to the Work Item or the Knowledge Center', async () => {
    getTrash.mockResolvedValue({ items: [workItemDocument, wikiPage], retentionDays: 30 })

    render(<TrashPage />)

    const workItemLink = (await screen.findAllByText('COND-12 / prd.md'))[0].closest('a')
    expect(workItemLink?.getAttribute('href')).toBe('/app/projects/proj-1/engineering/issues/COND-12')
    const wikiLink = screen.getAllByText('notes/launch-plan.md')[0].closest('a')
    expect(wikiLink?.getAttribute('href')).toBe('/app/projects/proj-1/knowledge')
  })

  it('restores a wiki page by its kind and shows the path it came back at', async () => {
    getTrash.mockResolvedValue({ items: [wikiPage], retentionDays: 30 })
    restoreFromTrash.mockResolvedValue({
      kind: 'wiki_page',
      id: 'w-1',
      name: 'Launch plan',
      location: 'notes/launch-plan-restored.md',
    })

    render(<TrashPage />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Restore' }))[0])

    await waitFor(() => expect(restoreFromTrash).toHaveBeenCalledWith('proj-1', 'wiki_page', 'w-1', 'tok'))
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('notes/launch-plan-restored.md'))
    await waitFor(() => expect(screen.queryByText('Launch plan')).toBeNull())
  })
  it('restores a Work Item document by its kind, lists it no more and confirms it by name', async () => {
    getTrash.mockResolvedValue({ items: [workItemDocument], retentionDays: 30 })
    restoreFromTrash.mockResolvedValue({
      kind: 'work_item_document',
      id: 'd-1',
      name: 'prd.md',
      location: 'COND-12 / prd.md',
    })

    render(<TrashPage />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Restore' }))[0])

    await waitFor(() => expect(restoreFromTrash).toHaveBeenCalledWith('proj-1', 'work_item_document', 'd-1', 'tok'))
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('prd.md'))
    await waitFor(() => expect(screen.queryByText('COND-12 / prd.md')).toBeNull())
  })
})
