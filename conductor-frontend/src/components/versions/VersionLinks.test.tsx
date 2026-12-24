import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('@/components/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/toast')>()),
  toastError: toasts.error, toastSuccess: toasts.success,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock('@/components/layout/CommandPalette', () => ({ registerPaletteActions: () => () => {} }))
vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  const view = { slug: 'ENGINEERING', noun: 'PRD', area: 'ENGINEERING', defaultView: 'list', version: 1, types: ['PRD'], statuses: [], transitions: [] }
  return { ...actual, useWorkflowView: () => view, useWorkflowViewSettled: () => ({ view, settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'DRAFT', displayId: 'COND-42', createdBy: 'user-1',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }
let DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'CURRENT CONTENT' }]
const calls: string[] = []
let memberDenied = false

const summary = (number: number) => ({
  number, sizeBytes: 10, author: { label: 'Claude' }, source: 'agent', createdAt: '2026-12-01T10:00:00Z',
})

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    calls.push(url)
    if (memberDenied) return Promise.reject(Object.assign(new Error('Not found'), { status: 404 }))
    const read = url.match(/\/versions\/(\d+)\?documentId=doc-\d$/)
    if (read) return Promise.resolve({ version: summary(Number(read[1])), content: `TEXT OF ${read[1]}` })
    if (url.includes('/versions')) return Promise.resolve({ versions: [9, 8, 7, 6, 5, 4, 3, 2, 1].map(summary) })
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    if (url.includes('/documents')) return Promise.resolve(DOCS)
    if (url.includes('/members')) return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', name: 'Ada', email: 'a@x.com' }])
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from '@/components/workitems/WorkItemDetailView'

const page = () => render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
const versionCalls = () => calls.filter((u) => u.includes('/versions'))
const open = (search: string) => window.history.replaceState(null, '', `/app/projects/proj-1/engineering/prds/COND-42${search}`)

describe('History links', () => {
  let writeText: ReturnType<typeof vi.fn>
  beforeEach(() => {
    calls.length = 0
    DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'CURRENT CONTENT' }]
    memberDenied = false
    // These tests are about links, not the inline diff, so show versions plain.
    window.localStorage.setItem('conductor.versions.showChanges', 'off')
    writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  })
  afterEach(() => open(''))

  it('opens the compare of versions 3 and 9 from a link, in the view the link names', async () => {
    open('?doc=prd.md&compare=3..9&view=source')
    page()
    expect(await screen.findByText(/^Comparing .+ → .+$/)).toBeInTheDocument()
    expect(screen.getByText(/v3 → v9/)).toBeInTheDocument()
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    expect(versionCalls().some((u) => u.endsWith('/documents/prd.md/versions/3?documentId=doc-1'))).toBe(true)
    expect(versionCalls().some((u) => u.endsWith('/documents/prd.md/versions/9?documentId=doc-1'))).toBe(true)
  })

  it('opens version 7 from a link', async () => {
    open('?doc=prd.md&version=7')
    page()
    expect(await screen.findByText(/^v7 · /)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('prd.md')
    expect(await screen.findByTestId('markdown')).toHaveTextContent('TEXT OF 7')
    expect(screen.queryByText(/not current/)).not.toBeInTheDocument()
  })

  it('Copy link on a version puts an absolute link with the document and version on the clipboard', async () => {
    open('')
    page()
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    await userEvent.click(await screen.findByRole('button', { name: 'More actions for version 7' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }))
    const copied = new URL(writeText.mock.calls[0]![0] as string)
    expect(copied.origin).toBe(window.location.origin)
    expect(copied.pathname).toBe('/app/projects/proj-1/engineering/prds/COND-42')
    expect(copied.searchParams.get('doc')).toBe('prd.md')
    expect(copied.searchParams.get('version')).toBe('7')
  })

  it('Copy link on a compare carries both versions and the view, and the address bar follows the panel', async () => {
    open('?doc=prd.md&compare=3..9&view=source')
    page()
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Rendered' }))
    await userEvent.click(screen.getByRole('button', { name: 'Copy link to this compare' }))
    const copied = new URL(writeText.mock.calls[0]![0] as string)
    expect(copied.searchParams.get('doc')).toBe('prd.md')
    expect(copied.searchParams.get('compare')).toBe('3..9')
    expect(copied.searchParams.get('view')).toBe('rendered')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('rendered')
  })

  it('closing History removes the parameters from the address', async () => {
    open('?doc=prd.md&version=7')
    page()
    await screen.findByText(/^v7 · /)
    expect(window.location.search).toContain('version=7')
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    await waitFor(() => expect(window.location.search).toBe(''))
  })

  it('a version that does not exist shows a plain notice and the list, and is never asked for', async () => {
    open('?doc=prd.md&version=99')
    page()
    expect(await screen.findByText(/Version 99 not found/)).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Version history' })).toBeInTheDocument()
    // The current version (9) is shown instead; the missing one is never asked for.
    expect(await screen.findByTestId('markdown')).toHaveTextContent('TEXT OF 9')
    // Version 99 is never asked for (the newest ones are read in the background for the list's summaries).
    expect(versionCalls().some((u) => u.includes('/versions/99'))).toBe(false)
  })

  it.each(['?doc=prd.md&version=abc', '?doc=prd.md&compare=3..x', '?doc=prd.md&compare=3', '?doc=prd.md&version=-1',
    '?doc=prd.md&version=1e3', '?doc=nope.md&version=7'])('ignores %s without crashing or reading a version', async (search) => {
    open(search)
    page()
    expect(await screen.findByRole('button', { name: 'History' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument()
    expect(versionCalls()).toEqual([])
  })

  it('a non-member gets no panel and no version calls', async () => {
    memberDenied = true
    open('?doc=prd.md&compare=3..9&view=source')
    page()
    expect(await screen.findByText(/Error:/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument()
    expect(versionCalls()).toEqual([])
  })

  it('after Back to current and close, History opens on the list, not on the linked version again', async () => {
    open('?doc=prd.md&version=7')
    page()
    await screen.findByText(/^v7 · /)
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument())
    calls.length = 0
    await userEvent.click(screen.getByRole('button', { name: 'History' }))
    await screen.findByRole('complementary', { name: 'Version history' })
    expect(await screen.findByTestId('markdown')).toHaveTextContent('TEXT OF 9')
    expect(screen.getByText(/^v9 · /)).toBeInTheDocument()
    // Version 7, which the link named, is not what opens.
    expect(screen.queryByText(/^v7 · /)).not.toBeInTheDocument()
  })

  it('the same holds for a compare link', async () => {
    open('?doc=prd.md&compare=3..9&view=source')
    page()
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Back to version' }))
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'History' }))
    await screen.findByRole('complementary', { name: 'Version history' })
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
  })

  it('leaving for another document tab and coming back does not reopen the linked version', async () => {
    DOCS = [...DOCS, { id: 'doc-2', filename: 'notes.md', contentType: 'text/markdown', content: 'NOTES' }]
    open('?doc=prd.md&version=7')
    page()
    await screen.findByText(/^v7 · /)
    // History mode hides the document tabs; leaving it brings them back.
    expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    await userEvent.click(await screen.findByRole('tab', { name: /notes\.md/ }))
    await screen.findByText('NOTES')
    expect(new URLSearchParams(window.location.search).has('version')).toBe(false)
    await userEvent.click(screen.getByRole('tab', { name: /prd\.md/ }))
    await screen.findByText('CURRENT CONTENT')
    expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument()
  })

  it('a missing version also leaves the address, so a refresh does not repeat the notice', async () => {
    open('?doc=prd.md&version=99')
    page()
    await screen.findByText(/Version 99 not found/)
    // The notice is not repeated on refresh: no 99, no compare or view, only the current version that opened instead.
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md&version=9'))
  })

  it('Copy link without a clipboard shows an error instead of throwing', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    open('?doc=prd.md&version=7')
    page()
    await userEvent.click(await screen.findByRole('button', { name: 'More actions for version 7' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }))
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Couldn’t copy the link'))
  })

  it('a notification link (comment + doc) wins over history parameters and nothing breaks', async () => {
    open('?comment=c1&doc=doc-1&version=7')
    page()
    expect(await screen.findByRole('button', { name: 'History' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument()
    expect(screen.getByTestId('markdown')).toHaveTextContent('CURRENT CONTENT')
    expect(versionCalls()).toEqual([])
  })
})
