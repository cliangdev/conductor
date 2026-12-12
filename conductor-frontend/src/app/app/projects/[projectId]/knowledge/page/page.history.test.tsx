import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Mocked at the HTTP layer so the wiki's wire shape (revisions, version, author, source) is mapped for real.
const http = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }))
const perms = vi.hoisted(() => ({ canEdit: true }))
vi.mock('@/lib/api', () => ({
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
  apiGet: http.apiGet, apiPost: http.apiPost, apiPut: http.apiPut, apiPatch: vi.fn(), apiDelete: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1' }),
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams({ path: 'eng/arch.md' }),
}))
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok' }) }))
vi.mock('@/contexts/PermissionsContext', () => ({ useCan: () => perms.canEdit }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }), toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="rendered">{content}</div>,
}))
import KnowledgePageRoute from './page'

const base = Date.UTC(2026, 11, 1, 12, 0)
function rev(version: number, minutes: number, author: string | null, extra: Record<string, unknown> = {}) {
  return {
    version, changeKind: 'UPDATE', author, authorId: null, source: 'agent', sizeBytes: null,
    createdAt: new Date(base + minutes * 60_000).toISOString(), ...extra,
  }
}
/** v14 by a person, then v2..v13 by the same agent within 10 minutes. */
function twelveThenOne() {
  const list = [rev(14, 60, 'Bryan', { authorId: 'u1', source: 'web' })]
  for (let n = 13; n >= 2; n--) list.push(rev(n, 40 + (n - 2) * 0.5, 'Claude'))
  return list
}

let revisions: unknown[]
beforeEach(() => {
    window.localStorage.setItem('conductor.versions.showChanges', 'off') // these tests are about the plain version
  vi.clearAllMocks()
  perms.canEdit = true
  window.history.replaceState(null, '', '/')
  revisions = twelveThenOne()
  http.apiGet.mockImplementation(async (url: string) => {
    if (url.includes('/knowledge/pages?')) {
      return [{ path: 'eng/arch.md', version: 14, type: 'component', title: 'Arch', content: 'current text' }]
    }
    const one = url.match(/\/revisions\/(\d+)\?/)
    if (one) return { ...(revisions.find((r) => (r as { version: number }).version === Number(one[1])) as object), content: `body of ${one[1]}` }
    if (url.includes('limit=50')) return { revisions }
    return revisions
  })
})

const rowName = (n: number) => new RegExp(`^v${n} ·`)
async function menuItem(n: number, item: string) {
  await userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}
const inList = () => within(screen.getByRole('complementary', { name: 'Version history' }))

async function openHistory() {
  render(<KnowledgePageRoute />)
  await screen.findByText('current text')
  await userEvent.click(screen.getByRole('button', { name: 'History' }))
}

describe('Wiki page History', () => {
  it('groups 12 agent saves and 1 person save into 2 entries, and expanding shows the 12 (AC-P0-4.1)', async () => {
    await openHistory()
    await inList().findByText(rowName(14))
    expect(screen.getByText(/12 saves/)).toBeInTheDocument()
    expect(inList().queryByText(rowName(7))).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /12 saves/ }))
    for (let n = 2; n <= 13; n++) expect(inList().getByText(rowName(n))).toBeInTheDocument()
    expect(http.apiGet).toHaveBeenCalledWith(expect.stringContaining('/knowledge/revisions?path=eng%2Farch.md&limit=50'), 'tok')
  })

  it('shows readable names for old rows whose byline is the actor kind, with no source', async () => {
    revisions = [rev(3, 30, 'librarian', { source: null }), rev(2, 0, 'user', { source: null })]
    await openHistory()
    expect(await inList().findByText('Librarian')).toBeInTheDocument()
    expect(inList().getByText('A person')).toBeInTheDocument()
    expect(inList().queryByText('librarian')).not.toBeInTheDocument()
  })

  it('opens on the current version, read by number, in place of the page', async () => {
    await openHistory()
    expect(await screen.findByText('body of 14')).toBeInTheDocument()
    expect(screen.queryByText('current text')).not.toBeInTheDocument()
    expect(screen.getByText('Current version')).toBeInTheDocument()
  })

  it('restores version 3 against the page version, labels the result and reloads the page (AC-P0-4.3)', async () => {
    revisions = [rev(9, 90, 'Bryan', { authorId: 'u1' }), rev(3, 0, 'Ada', { authorId: 'u2' })]
    http.apiPost.mockResolvedValue({
      path: 'eng/arch.md', version: 10, alreadyCurrent: false,
      revision: rev(10, 100, 'Bryan', { authorId: 'u1', source: 'restore', restoredFrom: 3 }),
    })
    await openHistory()
    await menuItem(3, 'Restore this version')
    const pageReads = () => http.apiGet.mock.calls.filter(([u]) => String(u).includes('/knowledge/pages')).length
    const before = pageReads()
    revisions = [rev(10, 200, 'Bryan', { authorId: 'u1', source: 'restore', restoredFrom: 3 }), ...revisions]
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await vi.waitFor(() => expect(http.apiPost).toHaveBeenCalledWith(
      '/api/v1/projects/proj-1/knowledge/revisions/3/restore?path=eng%2Farch.md', { baseVersion: 14 }, 'tok'))
    await vi.waitFor(() => expect(pageReads()).toBeGreaterThan(before))
    expect(await screen.findByText('Restored from version 3')).toBeInTheDocument()
    expect(inList().getByText(rowName(9))).toBeInTheDocument()
  })

  it('a second restore before the page refetch lands sends the version the first one wrote', async () => {
    revisions = [rev(9, 90, 'Bryan', { authorId: 'u1' }), rev(5, 40, 'Ada', { authorId: 'u2' }), rev(3, 0, 'Cy', { authorId: 'u3' })]
    // The page read keeps answering version 14, as it does until the refetch after a restore lands.
    http.apiPost.mockResolvedValueOnce({
      path: 'eng/arch.md', version: 15, alreadyCurrent: false, revision: rev(15, 300, 'Bryan', { authorId: 'u1', source: 'restore', restoredFrom: 3 }),
    }).mockResolvedValueOnce({
      path: 'eng/arch.md', version: 16, alreadyCurrent: false, revision: rev(16, 400, 'Bryan', { authorId: 'u1', source: 'restore', restoredFrom: 5 }),
    })
    await openHistory()
    await menuItem(3, 'Restore this version')
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await vi.waitFor(() => expect(http.apiPost).toHaveBeenCalledTimes(1))
    await menuItem(5, 'Restore this version')
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await vi.waitFor(() => expect(http.apiPost).toHaveBeenCalledTimes(2))
    expect(http.apiPost.mock.calls.map((c) => c[1])).toEqual([{ baseVersion: 14 }, { baseVersion: 15 }])
  })

  it('lists a revision that deleted the page as "Deleted the page", with no View, Compare or Restore', async () => {
    revisions = [rev(9, 90, 'Bryan', { authorId: 'u1' }), rev(8, 60, 'Ada', { authorId: 'u2', changeKind: 'DELETE' }), rev(3, 0, 'Cy', { authorId: 'u3' })]
    await openHistory()
    expect(await screen.findByText('Deleted the page')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More actions for version 8' })).not.toBeInTheDocument()
    expect(inList().getByText(rowName(8)).closest('[role="button"]')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'More actions for version 3' })).toBeInTheDocument()
  })

  it('labels a head revision that deleted a live page "Deleted, then restored from the trash", with no actions', async () => {
    revisions = [rev(8, 60, 'Ada', { authorId: 'u2', changeKind: 'DELETE' }), rev(3, 0, 'Cy', { authorId: 'u3' })]
    await openHistory()
    expect(await screen.findByText('Deleted, then restored from the trash')).toBeInTheDocument()
    expect(screen.queryByText('Deleted the page')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More actions for version 8' })).not.toBeInTheDocument()
  })

  it('a 409 on restore shows the conflict prompt', async () => {
    http.apiPost.mockRejectedValue({ status: 409, detail: 'changed' })
    await openHistory()
    await userEvent.click(await screen.findByRole('button', { name: /12 saves/ }))
    await menuItem(2, 'Restore this version')
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('This document changed')).toBeInTheDocument()
  })

  it('opens a shared ?version link on that version', async () => {
    window.history.replaceState(null, '', '/?path=eng%2Farch.md&version=14')
    render(<KnowledgePageRoute />)
    expect(await screen.findByText('body of 14')).toBeInTheDocument()
  })

  it('a member without edit rights can view and compare but sees no Restore or naming (AC-P0-4.4)', async () => {
    perms.canEdit = false
    await openHistory()
    await userEvent.click(await screen.findByRole('button', { name: /12 saves/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'More actions for version 7' }))
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent)
    expect(items).toEqual(['Compare with current', 'Compare with…', 'Copy link'])
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument()
    expect(http.apiPost).not.toHaveBeenCalled()
  })
})
