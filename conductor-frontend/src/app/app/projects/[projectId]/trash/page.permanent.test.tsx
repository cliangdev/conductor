import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

const { getTrash, restoreFromTrash, deleteFromTrash, toastError, toastSuccess } = vi.hoisted(() => ({
  getTrash: vi.fn(),
  restoreFromTrash: vi.fn(),
  deleteFromTrash: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))
vi.mock('@/lib/trash-api', () => ({ getTrash, restoreFromTrash, deleteFromTrash }))
vi.mock('@/lib/api', () => ({ apiErrorMessage: (_e: unknown, fallback: string) => fallback }))
vi.mock('next/navigation', () => ({ useParams: () => ({ projectId: 'proj-1' }) }))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok' }) }))
let capabilities: string[] = []
vi.mock('@/contexts/PermissionsContext', () => ({
  useCan: (capability: string) => capabilities.includes(capability),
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

describe('Trash page: Delete permanently', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    capabilities = ['doc.edit', 'trash.purge']
    getTrash.mockResolvedValue({ items: [item], retentionDays: 30 })
  })

  it('shows Delete permanently to an Admin only', async () => {
    const { unmount } = render(<TrashPage />)
    expect(await screen.findByRole('button', { name: 'Delete permanently' })).toBeTruthy()
    unmount()

    capabilities = ['doc.edit']
    render(<TrashPage />)
    expect(await screen.findByText('Quarterly plan')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete permanently' })).toBeNull()
  })

  it('asks first, naming the item and saying it cannot be undone, and deletes nothing on Cancel', async () => {
    render(<TrashPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Quarterly plan/)).toBeTruthy()
    expect(within(dialog).getByText(/cannot be undone/i)).toBeTruthy()
    expect(deleteFromTrash).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(deleteFromTrash).not.toHaveBeenCalled()
    expect(screen.getByText('Quarterly plan')).toBeTruthy()
  })

  it('deletes on confirm and takes the row off the list', async () => {
    deleteFromTrash.mockResolvedValue(undefined)
    render(<TrashPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }))

    await waitFor(() => expect(deleteFromTrash).toHaveBeenCalledWith('proj-1', 'project_doc', 'pd-1', 'tok'))
    await waitFor(() => expect(screen.queryByText('Quarterly plan')).toBeNull())
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('Quarterly plan'))
  })

  it('keeps the row and shows an error when the delete fails', async () => {
    deleteFromTrash.mockRejectedValue(new Error('503'))
    render(<TrashPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }))

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to delete permanently.'))
    expect(screen.getByText('Quarterly plan')).toBeTruthy()
  })
})
