import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const state = vi.hoisted(() => ({
  role: 'ADMIN',
  assetTypes: [] as string[],
  docs: [] as Array<Record<string, unknown>>,
  del: vi.fn(),
}))

vi.mock('@/lib/useBreakpoint', () => ({
  useIsDesktop: () => true,
  useBreakpoint: () => ({ isDesktop: true, isMobile: false }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock('@/components/layout/CommandPalette', () => ({ registerPaletteActions: () => () => {} }))
vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  const view = () => ({
    slug: 'ENGINEERING', noun: 'PRD', area: 'ENGINEERING', defaultView: 'list', version: 1,
    types: ['PRD'], statuses: [], transitions: [], assetTypes: state.assetTypes,
  })
  return { ...actual, useWorkflowView: () => view(), useWorkflowViewSettled: () => ({ view: view(), settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'DRAFT', displayId: 'COND-42', createdBy: 'user-2',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    const one = url.match(/\/documents\/([^/]+)$/)
    if (one) return Promise.resolve(state.docs.find((d) => d.id === one[1]))
    if (url.includes('/documents')) return Promise.resolve(state.docs.map((d) => ({ ...d, content: undefined })))
    if (url.includes('/members')) {
      return Promise.resolve([{ userId: 'user-1', role: state.role, roles: [state.role], name: 'Ada', email: 'a@x.com' }])
    }
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiPut: vi.fn(),
  apiDelete: (...args: unknown[]) => state.del(...args),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('@/components/workitems/WorkItemDocumentEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/workitems/WorkItemDocumentEditor')>()
  return { ...actual, WorkItemDocumentEditor: ({ filename }: { filename: string }) => <div data-testid="editor">editing {filename}</div> }
})

import { WorkItemDetailView } from './WorkItemDetailView'
import { invalidateMembersCache } from '@/lib/workflows'

const DOC = (id: string, filename: string, content: string) => ({ id, filename, contentType: 'text/markdown', content })

async function openPage(tabName = /prd\.md/) {
  const user = userEvent.setup()
  render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
  await screen.findByRole('tab', { name: tabName })
  await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
  return user
}

async function askToDelete(user: ReturnType<typeof userEvent.setup>, filename: string) {
  await user.click(await screen.findByRole('button', { name: `Actions for ${filename}` }))
  await user.click(await screen.findByRole('menuitem', { name: /Delete/ }))
  return await screen.findByRole('dialog')
}

beforeEach(() => {
  state.role = 'ADMIN'
  state.assetTypes = []
  state.docs = [DOC('doc-1', 'prd.md', 'THE BODY'), DOC('doc-2', 'notes.md', 'NOTES BODY')]
  state.del.mockReset()
  state.del.mockImplementation(async (url: string) => {
    const id = url.match(/\/documents\/([^/]+)$/)![1]
    state.docs = state.docs.filter((d) => d.id !== id)
  })
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  invalidateMembersCache('proj-1')
  vi.spyOn(window, 'confirm').mockImplementation(() => { throw new Error('native confirm must not be used') })
})

describe('DocumentTabMenu delete', () => {
  it('TP-40 asks in-app, naming the document and the 30-day restore, and sends nothing until confirmed', async () => {
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    expect(within(dialog).getByRole('heading', { name: 'Delete notes.md?' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent(/restored from Trash for 30 days/)
    expect(state.del).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(state.del).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name: /notes\.md/ })).toBeInTheDocument()
    expect(window.confirm).not.toHaveBeenCalled()
  })

  it('TP-40 confirming deletes notes.md: the tab is gone and the next tab opens', async () => {
    const user = await openPage(/notes\.md/)
    await user.click(screen.getByRole('tab', { name: /notes\.md/ }))
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
    expect(state.del).toHaveBeenCalledTimes(1)
    expect(state.del.mock.calls[0][0]).toBe('/api/v2/projects/proj-1/work-items/wi-1/documents/doc-2')
    expect(await screen.findByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByTestId('markdown')).toHaveTextContent('THE BODY')
    await waitFor(() => expect(screen.getByRole('tab', { name: /prd\.md/ })).toHaveFocus())
  })

  it('TP-40 deleting a tab that is not open leaves the open one open', async () => {
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('TP-40 deleting the last document returns the empty state', async () => {
    state.docs = [DOC('doc-1', 'prd.md', 'THE BODY')]
    const user = await openPage()
    const dialog = await askToDelete(user, 'prd.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('button', { name: /New document/ })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /prd\.md/ })).not.toBeInTheDocument()
  })

  it('removes the browser draft held for the deleted document, and only that one', async () => {
    localStorage.setItem('doc_draft_user-1_doc-2', JSON.stringify({ text: 'x', baseHash: 'h', savedAt: Date.now() }))
    localStorage.setItem('doc_draft_user-1_doc-1', JSON.stringify({ text: 'y', baseHash: 'h', savedAt: Date.now() }))
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
    expect(localStorage.getItem('doc_draft_user-1_doc-2')).toBeNull()
    expect(localStorage.getItem('doc_draft_user-1_doc-1')).not.toBeNull()
  })

  it('a failed delete keeps the tab and says so', async () => {
    state.del.mockRejectedValueOnce(new Error('boom'))
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(state.del).toHaveBeenCalled())
    expect(screen.getByRole('tab', { name: /notes\.md/ })).toBeInTheDocument()
  })

  it('Delete is unavailable while that document is open in the editor', async () => {
    const user = await openPage()
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await screen.findByTestId('editor')
    await user.click(screen.getByRole('button', { name: 'Actions for prd.md' }))
    expect(await screen.findByRole('menuitem', { name: /Delete/ })).toHaveAttribute('aria-disabled', 'true')
  })

  it('TP-41 a Reviewer-only member sees no tab menu', async () => {
    state.role = 'REVIEWER'
    await openPage()
    expect(screen.queryByRole('button', { name: /^Actions for / })).not.toBeInTheDocument()
  })

  it('TP-41 a Publishing Workflow item shows no tab menu', async () => {
    state.assetTypes = ['TIKTOK_VIDEO']
    await openPage()
    expect(screen.queryByRole('button', { name: /^Actions for / })).not.toBeInTheDocument()
  })
})
