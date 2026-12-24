import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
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
type Doc = { id: string; filename: string; contentType: string; content: string; contentHash: string }
let DOCS: Doc[]
const apiPut = vi.fn()

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    const one = /\/documents\/(doc-\d)$/.exec(url)
    if (one) return Promise.resolve(DOCS.find((d) => d.id === one[1]))
    if (url.endsWith('/documents')) return Promise.resolve(DOCS.map((d) => ({ ...d, content: undefined })))
    if (url.includes('/members')) return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', name: 'Ada', email: 'a@x.com' }])
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiDelete: vi.fn(),
  apiPut: (...args: unknown[]) => apiPut(...args),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })


function open() {
  render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
}

async function startTyping() {
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  fireEvent.change(within(screen.getByRole('region', { name: 'Editing prd.md' })).getByRole('textbox'), { target: { value: 'changed' } })
}

async function settleHistory() {
    // Unmounting takes the guard's history entry off with history.back(), which jsdom delivers a moment later.
    // jsdom delivers it on a task of its own; under parallel load a fixed 30 ms wait let the popstate
    // land in the next test and open its prompt. Wait for the popstate itself, with a cap for tests
    // that never pushed a guard entry.
    const delivered = new Promise<void>((resolve) => {
      const done = () => { window.removeEventListener('popstate', done); resolve() }
      window.addEventListener('popstate', done)
      setTimeout(done, 400)
    })
    cleanup()
    await delivered
    await new Promise((resolve) => setTimeout(resolve, 30))
    window.history.replaceState(null, '', '/')
    document.getElementById('outside-link')?.remove()
  }

describe('Work Item document editor: unsaved changes guard', () => {
  beforeEach(() => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one', contentHash: 'hash-1' },
      { id: 'doc-2', filename: 'notes.md', contentType: 'text/markdown', content: 'other doc', contentHash: 'hash-2' },
    ]
  })
  afterEach(settleHistory)

  it('switching document tab with unsaved changes asks first; Keep editing stays', async () => {
    await startTyping()
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(within(screen.getByRole('region', { name: 'Editing prd.md' })).getByRole('textbox')).toHaveValue('changed')
  })

  it('Discard on the tab-switch prompt moves to the other document and drops the editor', async () => {
    await startTyping()
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))

    expect(await screen.findByText('other doc')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Editing prd.md' })).not.toBeInTheDocument()
  })

  it('Back then Discard closes the editor in place when there is nowhere to go back to (TP-172)', async () => {
    await startTyping()
    act(() => { window.history.back() })
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Editing prd.md' })).not.toBeInTheDocument())
    await waitFor(() => expect(window.history.state?.__conductorUnsavedGuard).toBeFalsy())

    // The guard is live again for the next edit.
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(within(screen.getByRole('region', { name: 'Editing prd.md' })).getByRole('textbox'), { target: { value: 'again' } })
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })) })
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
  })

  it('switching tab with no changes does not ask', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
    expect(await screen.findByText('other doc')).toBeInTheDocument()
  })

  it('Cancel with unsaved changes asks first', async () => {
    await startTyping()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
  })

  it('closing or reloading the page asks while changes are unsaved, and not otherwise', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    fireEvent.change(within(screen.getByRole('region', { name: 'Editing prd.md' })).getByRole('textbox'), { target: { value: 'changed' } })
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })

  it('clicking a link to another page asks first; Keep editing cancels the navigation', async () => {
    await startTyping()
    const link = document.createElement('a')
    link.id = 'outside-link'
    link.href = '/app/projects/proj-1/engineering/issues'
    const onClick = vi.fn((e: Event) => e.preventDefault())
    link.addEventListener('click', onClick)
    document.body.appendChild(link)

    await userEvent.click(link)
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onClick).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(onClick).not.toHaveBeenCalled()
  })

  it('Discard on the link prompt lets the navigation through', async () => {
    await startTyping()
    const link = document.createElement('a')
    link.id = 'outside-link'
    link.href = '/app/projects/proj-1/engineering/issues'
    const onClick = vi.fn((e: Event) => e.preventDefault())
    link.addEventListener('click', onClick)
    document.body.appendChild(link)

    await userEvent.click(link)
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(onClick).toHaveBeenCalledTimes(1))
  })

  it('a link to a hash on this page is not asked about', async () => {
    await startTyping()
    const link = document.createElement('a')
    link.id = 'outside-link'
    link.href = '#section'
    document.body.appendChild(link)
    await userEvent.click(link)
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument()
  })
})

describe('Work Item document editor: Back and Forward', () => {
  afterEach(settleHistory)
  beforeEach(() => {
    DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one', contentHash: 'hash-1' }]
  })

  it('a popstate while dirty opens the prompt, keeps the text, and puts the guard entry back', async () => {
    await startTyping()
    const pushes = vi.spyOn(window.history, 'pushState')
    const reached = vi.fn()
    window.addEventListener('popstate', reached)

    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })) })

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(pushes).toHaveBeenCalled()
    // Stopped before any listener registered later (Next's router listens in the bubble phase).
    expect(reached).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(within(screen.getByRole('region', { name: 'Editing prd.md' })).getByRole('textbox')).toHaveValue('changed')
    window.removeEventListener('popstate', reached)
    pushes.mockRestore()
  })
})

describe('Work Item document editor: address bar after Discard', () => {
  afterEach(settleHistory)
  beforeEach(() => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one', contentHash: 'hash-1' },
      { id: 'doc-2', filename: 'notes.md', contentType: 'text/markdown', content: 'other doc', contentHash: 'hash-2' },
    ]
  })

  it('Discard on a tab switch leaves the address bar naming the document that is shown (TP-173)', async () => {
    await startTyping()
    await waitFor(() => expect(window.location.search).toContain('doc=prd.md'))
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(await screen.findByText('other doc')).toBeInTheDocument()

    // The guard's own entry goes away asynchronously; give it time to land, then read the address.
    await new Promise((r) => setTimeout(r, 100))
    expect(window.location.search).toContain('doc=notes.md')
    expect(window.location.search).not.toContain('prd.md')
    expect(window.history.state?.__conductorUnsavedGuard).toBeFalsy()
  })
})

describe('Work Item document editor: a confirmed Discard removes the draft (AC-P0-3.4)', () => {
  const KEY = 'doc_draft_user-1_doc-1'
  beforeEach(() => {
    localStorage.clear()
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one', contentHash: 'hash-1' },
      { id: 'doc-2', filename: 'notes.md', contentType: 'text/markdown', content: 'other doc', contentHash: 'hash-2' },
    ]
  })
  afterEach(settleHistory)

  const discard = async () => userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard' }))
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 150)) })

  async function expectNoOfferOnReopen() {
    await settle()
    expect(localStorage.getItem(KEY)).toBeNull()
    cleanup()
    await settle()
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(screen.queryByText(/Restore unsaved changes/)).not.toBeInTheDocument()
  }

  it('tab switch', async () => {
    await startTyping()
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await discard()
    await expectNoOfferOnReopen()
  })

  it('Back and Forward (popstate)', async () => {
    await startTyping()
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })) })
    await discard()
    await expectNoOfferOnReopen()
  })

  it('an in-app link', async () => {
    await startTyping()
    const link = document.createElement('a')
    link.id = 'outside-link'
    link.href = '/app/projects/proj-1/engineering/issues'
    link.addEventListener('click', (e) => e.preventDefault())
    document.body.appendChild(link)
    await userEvent.click(link)
    await discard()
    await expectNoOfferOnReopen()
  })

  it('Cancel', async () => {
    await startTyping()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await discard()
    await expectNoOfferOnReopen()
  })

  it('Keep editing keeps the draft, and it is offered next time', async () => {
    await startTyping()
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Keep editing' }))
    cleanup()
    await settle()
    expect(localStorage.getItem(KEY)).not.toBeNull()
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(await screen.findByText(/Restore unsaved changes/)).toBeInTheDocument()
  })

  it('closing the tab (pagehide) keeps the draft', async () => {
    await startTyping()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(localStorage.getItem(KEY)).not.toBeNull()
  })
})
