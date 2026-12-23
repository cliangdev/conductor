import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const state = vi.hoisted(() => ({
  role: 'ADMIN',
  assetTypes: [] as string[],
  docs: [] as Array<Record<string, unknown>>,
  del: vi.fn(),
  put: vi.fn(),
  reviewers: [] as Array<Record<string, unknown>>,
  reviews: [] as Array<Record<string, unknown>>,
  comments: [] as Array<Record<string, unknown>>,
  commentFetches: 0,
  listFails: false,
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('@/components/ui/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/toast')>()
  return { ...actual, toastSuccess: state.toastSuccess, toastError: state.toastError }
})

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
    types: ['PRD'],
    statuses: [{ id: 'DRAFT', label: 'Draft', category: 'in_progress' }, { id: 'IN_REVIEW', label: 'In review', category: 'in_progress' }],
    transitions: [{ from: 'IN_REVIEW', to: 'APPROVED', label: 'Approve', requiresReview: true, reviewOutcomes: ['approve', 'request_changes'] }],
    assetTypes: state.assetTypes,
  })
  return { ...actual, useWorkflowView: () => view(), useWorkflowViewSettled: () => ({ view: view(), settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'IN_REVIEW', displayId: 'COND-42', createdBy: 'user-2',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    const one = url.match(/\/documents\/([^/]+)$/)
    if (one) return Promise.resolve(state.docs.find((d) => d.id === one[1]))
    if (url.includes('/documents') && state.listFails) return Promise.reject(Object.assign(new Error('down'), { status: 500 }))
    if (url.includes('/documents')) return Promise.resolve(state.docs.map((d) => ({ ...d, content: undefined })))
    if (/\/reviewers$/.test(url)) return Promise.resolve(state.reviewers)
    if (/\/reviews$/.test(url)) return Promise.resolve(state.reviews)
    if (/\/comments$/.test(url)) { state.commentFetches++; return Promise.resolve(state.comments) }
    if (url.includes('/members')) {
      return Promise.resolve([{ userId: 'user-1', role: state.role, roles: [state.role], name: 'Ada', email: 'a@x.com' }])
    }
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiPut: (...args: unknown[]) => state.put(...args),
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
  state.put.mockReset()
  state.put.mockImplementation(async (url: string) => {
    const filename = decodeURIComponent(url.match(/\/documents\/([^/]+)$/)![1])
    state.docs = [...state.docs, DOC(`doc-new-${filename}`, filename, '# New\n')]
  })
  state.reviewers = []
  state.reviews = []
  state.comments = []
  state.commentFetches = 0
  state.listFails = false
  state.toastSuccess.mockReset()
  state.toastError.mockReset()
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

const REVIEWER = { userId: 'user-3', name: 'Rita Reviewer', email: 'rita@x.com' }
const APPROVED = { reviewerId: 'user-3', name: 'Rita Reviewer', verdict: 'APPROVED', submittedAt: '2026-12-01T00:00:00Z', current: true }

describe('deleting refreshes the rest of the page', () => {
  it('a delete re-reads reviews and comments: the reviewer flag names the removed document, without a reload', async () => {
    state.reviewers = [REVIEWER]
    state.reviews = [{ ...APPROVED, stale: false, changedDocuments: [] }]
    state.comments = [{ id: 'c-1', documentId: 'doc-2', content: 'on notes', replies: [] }]
    state.del.mockImplementation(async (url: string) => {
      const id = url.match(/\/documents\/([^/]+)$/)![1]
      state.docs = state.docs.filter((d) => d.id !== id)
      state.comments = []
      state.reviews = [{ ...APPROVED, stale: true,
        changedDocuments: [{ documentId: 'doc-2', filename: 'notes.md', change: 'removed' }] }]
    })
    const user = await openPage()
    expect(screen.queryByTestId('reviewer-stale-flag')).not.toBeInTheDocument()
    const fetchesBefore = state.commentFetches
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    const flag = await screen.findByTestId('reviewer-stale-flag')
    expect(flag).toHaveTextContent('notes.md')
    await waitFor(() => expect(state.commentFetches).toBeGreaterThan(fetchesBefore))
  })

  it('adding a document re-reads reviews too: the flag names it as added', async () => {
    state.reviewers = [REVIEWER]
    state.reviews = [{ ...APPROVED, stale: false, changedDocuments: [] }]
    state.put.mockImplementation(async (url: string) => {
      const filename = decodeURIComponent(url.match(/\/documents\/([^/]+)$/)![1])
      state.docs = [...state.docs, DOC('doc-new', filename, '# New\n')]
      state.reviews = [{ ...APPROVED, stale: true,
        changedDocuments: [{ documentId: 'doc-new', filename, change: 'added', fromVersion: null, toVersion: 1 }] }]
    })
    const user = await openPage()
    await user.click(screen.getByRole('button', { name: /New document/ }))
    await user.type(await screen.findByLabelText('Filename'), 'fresh.md')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    const flag = await screen.findByTestId('reviewer-stale-flag')
    expect(flag).toHaveTextContent('fresh.md')
  })
})

describe('deleting: failures, races and the address bar', () => {
  it('a 404 means it is already gone: the tab goes, the next opens, the user is told, the draft is removed', async () => {
    localStorage.setItem('doc_draft_user-1_doc-2', JSON.stringify({ text: 'x', baseHash: 'h', savedAt: Date.now() }))
    state.del.mockImplementation(async () => {
      state.docs = state.docs.filter((d) => d.id !== 'doc-2')
      throw Object.assign(new Error('gone'), { status: 404 })
    })
    const user = await openPage(/notes\.md/)
    await user.click(screen.getByRole('tab', { name: /notes\.md/ }))
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
    expect(await screen.findByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect(state.toastSuccess).toHaveBeenCalledWith(expect.stringMatching(/notes\.md.*already deleted/))
    expect(state.toastError).not.toHaveBeenCalled()
    expect(localStorage.getItem('doc_draft_user-1_doc-2')).toBeNull()
  })

  it('a 404 where the re-read still lists the document keeps its draft', async () => {
    localStorage.setItem('doc_draft_user-1_doc-2', JSON.stringify({ text: 'x', baseHash: 'h', savedAt: Date.now() }))
    state.del.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }))
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(state.del).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(localStorage.getItem('doc_draft_user-1_doc-2')).not.toBeNull()
  })

  it('a failed delete keeps the draft and says so', async () => {
    localStorage.setItem('doc_draft_user-1_doc-2', JSON.stringify({ text: 'x', baseHash: 'h', savedAt: Date.now() }))
    state.del.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 500 }))
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(state.toastError).toHaveBeenCalled())
    expect(localStorage.getItem('doc_draft_user-1_doc-2')).not.toBeNull()
    expect(screen.getByRole('tab', { name: /notes\.md/ })).toBeInTheDocument()
  })

  it('?doc= follows to the next tab after the open document is deleted', async () => {
    const user = await openPage(/notes\.md/)
    await user.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBe('notes.md'))
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBe('prd.md'))
  })

  it('?doc= is cleared when the last document is deleted', async () => {
    state.docs = [DOC('doc-1', 'prd.md', 'THE BODY')]
    const user = await openPage()
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBe('prd.md'))
    const dialog = await askToDelete(user, 'prd.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await screen.findByRole('button', { name: /New document/ })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBeNull())
  })

  it('a double-click on Delete sends one request, and Escape does not close the dialog while it runs', async () => {
    let finish!: () => void
    state.del.mockImplementation(() => new Promise<void>((resolve) => {
      finish = () => { state.docs = state.docs.filter((d) => d.id !== 'doc-2'); resolve() }
    }))
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    const button = within(dialog).getByRole('button', { name: 'Delete' })
    await user.dblClick(button)
    await user.keyboard('{Escape}')
    expect(state.del).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await act(async () => { finish() })
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
  })

  it('the neighbour is worked out from the list at the time the delete finishes', async () => {
    state.docs = [DOC('doc-1', 'prd.md', 'A'), DOC('doc-2', 'notes.md', 'B'), DOC('doc-3', 'third.md', 'C')]
    // While the delete is in flight someone else removes the document after notes.md.
    state.del.mockImplementation(async () => {
      state.docs = state.docs.filter((d) => d.id !== 'doc-2' && d.id !== 'doc-3')
    })
    const user = await openPage(/notes\.md/)
    await user.click(screen.getByRole('tab', { name: /notes\.md/ }))
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
    expect(await screen.findByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('after a restore from Trash', () => {
  it('TP-69 the Work Item page lists the restored document and shows its tab after a reload', async () => {
    const trashed = DOC('doc-2', 'notes.md', 'NOTES BODY')
    const user = await openPage()
    const dialog = await askToDelete(user, 'notes.md')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())

    // The Trash page's restore puts the document back on the server; the page is then loaded fresh.
    state.docs = [...state.docs, trashed]
    cleanup()
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    expect(await screen.findByRole('tab', { name: /notes\.md/ })).toBeInTheDocument()
  })
})

describe('a delete whose list reload fails', () => {
  it('still removes the tab, opens the neighbour, does not call the delete failed, and refreshes the page', async () => {
    state.reviewers = []
    const user = await openPage(/notes\.md/)
    await user.click(screen.getByRole('tab', { name: /notes\.md/ }))
    const dialog = await askToDelete(user, 'notes.md')
    const fetchesBefore = state.commentFetches
    state.listFails = true
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /notes\.md/ })).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect(state.toastError).not.toHaveBeenCalledWith(expect.stringMatching(/Could not delete/))
    await waitFor(() => expect(state.commentFetches).toBeGreaterThan(fetchesBefore))
  })

  it('with no document left, shows the empty state and clears ?doc=', async () => {
    state.docs = [DOC('doc-1', 'prd.md', 'THE BODY')]
    const user = await openPage()
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBe('prd.md'))
    const dialog = await askToDelete(user, 'prd.md')
    state.listFails = true
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('button', { name: /New document/ })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /prd\.md/ })).not.toBeInTheDocument()
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBeNull())
  })
})

describe('what a document change refreshes', () => {
  it('an upload reads the comments once, not twice', async () => {
    const user = await openPage()
    await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
    const before = state.commentFetches
    fireEvent.change(screen.getByTestId('document-upload-input'), {
      target: { files: [new File(['# Up\n'], 'up.md', { type: 'text/markdown' })] },
    })
    await screen.findByRole('tab', { name: /up\.md/ })
    await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
    expect(state.commentFetches - before).toBe(1)
    void user
  })

  it('text typed into the title is kept when a document change refreshes the Work Item', async () => {
    const user = await openPage()
    await user.click(await screen.findByRole('button', { name: /My PRD/ }))
    const input = await screen.findByLabelText('Title')
    await user.clear(input)
    await user.type(input, 'Half-typed new tit')
    fireEvent.change(screen.getByTestId('document-upload-input'), {
      target: { files: [new File(['# Up\n'], 'up.md', { type: 'text/markdown' })] },
    })
    await screen.findByRole('tab', { name: /up\.md/ })
    await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
    expect(screen.getByLabelText('Title')).toHaveValue('Half-typed new tit')
  })
})
