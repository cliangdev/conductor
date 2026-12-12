import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const api = vi.hoisted(() => ({
  getDoc: vi.fn(), setDocTaskState: vi.fn(), listDocVersionPage: vi.fn(), readDocVersion: vi.fn(),
  restoreDocVersion: vi.fn(), nameDocVersion: vi.fn(),
}))
const perms = vi.hoisted(() => ({ canEdit: true }))
vi.mock('@/lib/docs-api', () => api)
const http = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
  apiGet: http.apiGet, apiPost: vi.fn(), apiPatch: vi.fn(), apiDelete: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useParams: () => ({ projectId: 'proj-1', docId: 'pd-1' }) }))
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok', user: { id: 'u1', name: 'Ada' } }) }))
vi.mock('@/contexts/PermissionsContext', () => ({
  useCan: () => perms.canEdit,
  usePermissions: () => ({ roles: ['ADMIN'] }),
}))
vi.mock('@/lib/perf', () => ({ markPageReady: () => {} }))
vi.mock('@/components/ui/toast', () => ({ toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="rendered">{content}</div>,
}))
import DocDetailPage from './page'

const doc = { id: 'pd-1', projectId: 'proj-1', title: 'Plan', content: 'current text', contentHash: 'hash9' }
const base = Date.UTC(2026, 11, 1, 12, 0)
function version(number: number, minutes: number, label: string, userId: string | null = null, extra = {}) {
  return {
    id: `id-${number}`, number, author: { userId, label }, source: 'agent', sizeBytes: null,
    createdAt: new Date(base + minutes * 60_000).toISOString(), ...extra,
  }
}
/** v14 by a person, then v2..v13 by an agent within 10 minutes. */
function twelveThenOne() {
  const list = [version(14, 60, 'Bryan', 'u1')]
  for (let n = 13; n >= 2; n--) list.push(version(n, 40 + (n - 2) * 0.5, 'Claude'))
  return list
}

async function openHistory() {
  render(<DocDetailPage />)
  await screen.findByText('current text')
  await userEvent.click(screen.getByRole('button', { name: 'History' }))
}

describe('Project Doc page History', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    perms.canEdit = true
    window.history.replaceState(null, '', '/')
    http.apiGet.mockResolvedValue([])
    api.getDoc.mockResolvedValue(doc)
    api.listDocVersionPage.mockResolvedValue({ versions: twelveThenOne() })
    api.readDocVersion.mockImplementation(async (_p, _d, id: string) => ({
      version: version(Number(id.replace('id-', '')), 0, 'Claude'), content: `body of ${id}`,
    }))
  })

  it('groups 12 agent saves and 1 person save into 2 entries, and expanding shows the 12 (AC-P0-4.1)', async () => {
    await openHistory()
    await screen.findByText('v14')
    expect(screen.getByText(/12 saves/)).toBeInTheDocument()
    expect(screen.queryByText('v7')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Claude/ }))
    for (let n = 2; n <= 13; n++) expect(screen.getByText(`v${n}`)).toBeInTheDocument()
    expect(api.listDocVersionPage).toHaveBeenCalledWith('proj-1', 'pd-1', 'tok', null, undefined)
  })

  it('views a version by its id, read-only, in place of the current doc', async () => {
    await openHistory()
    await userEvent.click(await screen.findByRole('button', { name: 'View version 14' }))
    expect(await screen.findByText('body of id-14')).toBeInTheDocument()
    expect(api.readDocVersion).toHaveBeenCalledWith('proj-1', 'pd-1', 'id-14', 'tok')
  })

  it('restores version 3 against the hash the page holds, then reloads the doc (AC-P0-4.3)', async () => {
    api.listDocVersionPage.mockResolvedValue({
      versions: [version(9, 90, 'Bryan', 'u1'), version(3, 0, 'Ada', 'u2')],
    })
    api.restoreDocVersion.mockResolvedValue({ version: version(10, 100, 'Bryan', 'u1', { source: 'restore', restoredFrom: 3 }), alreadyCurrent: false })
    await openHistory()
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 3' }))
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))

    await vi.waitFor(() => expect(api.restoreDocVersion).toHaveBeenCalledWith('proj-1', 'pd-1', 'id-3', 'hash9', 'tok'))
    await vi.waitFor(() => expect(api.getDoc).toHaveBeenCalledTimes(2))
  })

  it('reloads the comments after a restore so their anchors follow the new text', async () => {
    api.listDocVersionPage.mockResolvedValue({ versions: [version(9, 90, 'Bryan', 'u1'), version(3, 0, 'Ada', 'u2')] })
    api.restoreDocVersion.mockResolvedValue({ version: version(10, 100, 'Bryan', 'u1', { source: 'restore', restoredFrom: 3 }), alreadyCurrent: false })
    await openHistory()
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 3' }))
    const commentReads = () => http.apiGet.mock.calls.filter(([path]) => String(path).includes('/comments')).length
    await vi.waitFor(() => expect(commentReads()).toBeGreaterThan(0))
    const before = commentReads()
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await vi.waitFor(() => expect(commentReads()).toBeGreaterThan(before))
  })

  it('a 409 on restore shows the conflict prompt', async () => {
    api.restoreDocVersion.mockRejectedValue({ status: 409, detail: 'changed' })
    await openHistory()
    await userEvent.click(await screen.findByRole('button', { name: /Claude/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 2' }))
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('This document changed')).toBeInTheDocument()
  })

  it('opens a shared ?version link on that version', async () => {
    window.history.replaceState(null, '', '/?version=14')
    render(<DocDetailPage />)
    expect(await screen.findByText('body of id-14')).toBeInTheDocument()
  })

  it('a member without edit rights can view and compare but sees no Restore or naming (AC-P0-4.4)', async () => {
    perms.canEdit = false
    await openHistory()
    await screen.findByRole('button', { name: 'View version 14' })
    await userEvent.click(screen.getByRole('button', { name: /Claude/ }))
    expect(screen.getByRole('button', { name: 'Compare version 7 with current' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /name/i })).not.toBeInTheDocument()
    expect(api.restoreDocVersion).not.toHaveBeenCalled()
  })

  describe('a doc with 120 versions (50 per page)', () => {
    const all = Array.from({ length: 120 }, (_, i) => version(120 - i, 1000 - i * 60, 'Bryan', 'u1', { source: 'web' }))
    beforeEach(() => {
      api.listDocVersionPage.mockImplementation(async (_p, _d, _t, cursor: string | null) => {
        if (!cursor) return { versions: all.slice(0, 50), nextCursor: 'c1' }
        if (cursor === 'c1') return { versions: all.slice(50, 100), nextCursor: 'c2' }
        return { versions: all.slice(100), nextCursor: null }
      })
    })

    it('opens ?version=3, found by paging past the first page', async () => {
      window.history.replaceState(null, '', '/?version=3')
      render(<DocDetailPage />)
      expect(await screen.findByText('body of id-3')).toBeInTheDocument()
      expect(api.readDocVersion).toHaveBeenCalledWith('proj-1', 'pd-1', 'id-3', 'tok')
    })

    it('opens ?compare=3..120 when one side is beyond the first page', async () => {
      window.history.replaceState(null, '', '/?compare=3..120&view=source')
      render(<DocDetailPage />)
      await vi.waitFor(() => {
        expect(api.readDocVersion).toHaveBeenCalledWith('proj-1', 'pd-1', 'id-3', 'tok')
        expect(api.readDocVersion).toHaveBeenCalledWith('proj-1', 'pd-1', 'id-120', 'tok')
      })
    })

    it('shows "Version 5 not found." for a number the history does not hold, without reading anything', async () => {
      api.listDocVersionPage.mockImplementation(async (_p, _d, _t, cursor: string | null) =>
        cursor ? { versions: all.filter((v) => v.number < 51 && v.number !== 5), nextCursor: null }
          : { versions: all.slice(0, 50), nextCursor: 'c1' })
      window.history.replaceState(null, '', '/?version=5')
      render(<DocDetailPage />)
      expect(await screen.findByText('Version 5 not found.')).toBeInTheDocument()
      expect(api.readDocVersion).not.toHaveBeenCalled()
    })

  })
})
