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
let canEdit = true
vi.mock('@/contexts/PermissionsContext', () => ({
  useCan: (capability: string) => capability === 'doc.edit' && canEdit,
}))
vi.mock('@/components/ui/toast', () => ({ toastError, toastSuccess }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/PageTitleContext', () => ({ useSetPageTitle: () => {} }))

import TrashPage from './page'

const item = {
  kind: 'project_doc',
  id: 'pd-1',
  name: 'Quarterly plan',
  location: 'Docs/Specs',
  deletedBy: { id: 'u1', name: 'Ada Lovelace' },
  deletedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
  daysLeft: 28,
}

describe('Trash page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    canEdit = true
  })

  it('lists kind, name, location, deleted by, deleted on and days left', async () => {
    getTrash.mockResolvedValue({ items: [item], retentionDays: 30 })

    render(<TrashPage />)

    expect(await screen.findByText('Quarterly plan')).toBeTruthy()
    expect(screen.getByText('Doc')).toBeTruthy()
    expect(screen.getByText('Docs/Specs')).toBeTruthy()
    expect(screen.getByText('Ada Lovelace')).toBeTruthy()
    expect(screen.getByText('2h ago')).toBeTruthy()
    expect(screen.getByText('28 days left')).toBeTruthy()
    expect(getTrash).toHaveBeenCalledWith('proj-1', 'tok')
  })

  it('restores an item for an editor and takes it off the list', async () => {
    getTrash.mockResolvedValue({ items: [item], retentionDays: 30 })
    restoreFromTrash.mockResolvedValue({ kind: 'project_doc', id: 'pd-1', name: 'Quarterly plan (restored)', location: 'Docs/Specs' })

    render(<TrashPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))

    await waitFor(() => expect(restoreFromTrash).toHaveBeenCalledWith('proj-1', 'project_doc', 'pd-1', 'tok'))
    await waitFor(() => expect(screen.queryByText('Quarterly plan')).toBeNull())
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('Quarterly plan (restored)'))
  })

  it('has no Restore button for someone who cannot edit docs', async () => {
    canEdit = false
    getTrash.mockResolvedValue({ items: [item], retentionDays: 30 })

    render(<TrashPage />)

    expect(await screen.findByText('Quarterly plan')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull()
  })

  it('says so when the trash is empty', async () => {
    getTrash.mockResolvedValue({ items: [], retentionDays: 30 })

    render(<TrashPage />)

    expect(await screen.findByText('Trash is empty')).toBeTruthy()
    expect(screen.getAllByText(/30 days/).length).toBeGreaterThan(0)
  })

  it('shows an error with a retry when the list cannot load', async () => {
    getTrash.mockRejectedValueOnce(new Error('boom'))
    getTrash.mockResolvedValueOnce({ items: [item], retentionDays: 30 })

    render(<TrashPage />)

    expect(await screen.findByText('Failed to load the trash.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Quarterly plan')).toBeTruthy()
  })

  it('keeps the item and says so when a restore fails', async () => {
    getTrash.mockResolvedValue({ items: [item], retentionDays: 30 })
    restoreFromTrash.mockRejectedValue(new Error('nope'))

    render(<TrashPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to restore.'))
    expect(screen.getByText('Quarterly plan')).toBeTruthy()
  })

  it('names an agent that deleted it', async () => {
    getTrash.mockResolvedValue({
      items: [{ ...item, deletedBy: { id: null, name: 'docs-bot' }, daysLeft: 1 }],
      retentionDays: 30,
    })

    render(<TrashPage />)

    expect(await screen.findByText('docs-bot')).toBeTruthy()
    expect(screen.getByText('1 day left')).toBeTruthy()
  })
})
