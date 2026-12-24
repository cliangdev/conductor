// COND-167: nothing the page does may close the document editor over text the person typed, and an empty or
// re-created document stays on screen. The page is real; only the API is a small in-memory server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
const palette = vi.hoisted(() => ({ actions: [] as { id: string; perform: () => void }[] }))
vi.mock('@/components/layout/CommandPalette', () => ({
  registerPaletteActions: (group: { actions: { id: string; perform: () => void }[] }) => {
    palette.actions = group.actions
    return () => {}
  },
}))
vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  const view = { slug: 'ENGINEERING', noun: 'PRD', area: 'ENGINEERING', defaultView: 'list', version: 1, types: ['PRD'], statuses: [], transitions: [] }
  return { ...actual, useWorkflowView: () => view, useWorkflowViewSettled: () => ({ view, settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'DRAFT', displayId: 'COND-42', createdBy: 'user-1',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }
type Doc = { id: string; filename: string; contentType: string; content: string; contentHash: string }
const server = vi.hoisted(() => ({
  docs: [] as unknown[],
  put: (() => Promise.resolve({})) as (name: string, body: { content: string; baseContentHash?: string }) => Promise<unknown>,
}))
const docs = () => server.docs as Doc[]

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    const one = /\/documents\/([\w-]+)$/.exec(url)
    const all = server.docs as Doc[]
    if (one) return Promise.resolve(all.find((d) => d.id === one[1]))
    if (url.endsWith('/documents')) return Promise.resolve(all.map((d) => ({ ...d, content: undefined })))
    if (url.includes('/members')) return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', name: 'Ada', email: 'a@x.com' }])
    return Promise.resolve([])
  },
  apiPost: vi.fn(() => Promise.resolve({})), apiPatch: vi.fn(),
  apiDelete: (url: string) => {
    const id = url.split('/').at(-1)
    server.docs = (server.docs as Doc[]).filter((d) => d.id !== id)
    return Promise.resolve()
  },
  apiPut: (url: string, body: { content: string }) => server.put(decodeURIComponent(url.split('/').at(-1)!), body),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'
import { allowDocumentDrafts } from './useDocumentDraft'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const doc = (id: string, filename: string, content: string): Doc =>
  ({ id, filename, contentType: 'text/markdown', content, contentHash: `hash-${id}` })
const editor = (name = 'prd.md') => screen.getByRole('region', { name: `Editing ${name}` })
const box = (name = 'prd.md') => within(editor(name)).getByRole('textbox')
const type = (value: string) => fireEvent.change(box(), { target: { value } })

async function edit() {
  render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
}

/** A PUT the test answers when it likes. */
function holdPut() {
  let answer!: (v: unknown) => void
  server.put = () => new Promise((resolve) => { answer = resolve })
  return (v: unknown) => act(async () => { answer(v); await Promise.resolve() })
}

beforeEach(() => {
  localStorage.clear()
  allowDocumentDrafts()
  window.history.replaceState(null, '', '/')
  server.docs = [doc('doc-1', 'prd.md', 'line one'), doc('doc-2', 'notes.md', 'other doc')]
  server.put = () => Promise.resolve({})
})
afterEach(async () => {
  // The unsaved-changes guard takes its history entry off a task later; let that land before the next test.
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 100))
})

describe('the editor is never closed over typed text', () => {
  it('F outside the text box does not open Full view while editing', async () => {
    await edit()
    type('typed')
    const before = box()
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(screen.queryByRole('dialog', { name: /full view/ })).not.toBeInTheDocument()
    expect(box()).toBe(before)
    expect(box()).toHaveValue('typed')
  })

  it('Escape outside the text box does not leave Full view while editing', async () => {
    render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
    await userEvent.click(await screen.findByRole('button', { name: 'Full view' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }))
    type('typed')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: /full view/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Close it' })).not.toBeInTheDocument()
    expect(box()).toHaveValue('typed')
  })

  it('the command palette does not leave Full view under an open editor', async () => {
    render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
    await userEvent.click(await screen.findByRole('button', { name: 'Full view' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }))
    type('typed')
    act(() => palette.actions.find((a) => a.id === 'wi-change-status')!.perform())
    expect(await screen.findByText('Save or cancel your edits first')).toBeInTheDocument()
    expect(box()).toHaveValue('typed')
  })

  it('Discard while a save runs keeps the text when that save then fails', async () => {
    await edit()
    type('typed')
    let refuse!: (e: unknown) => void
    server.put = () => new Promise((_, reject) => { refuse = reject })
    await userEvent.click(within(editor()).getByRole('button', { name: 'Save' }))
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await screen.findByText('other doc')
    await act(async () => { refuse(new Error('offline')); await Promise.resolve() })

    await userEvent.click(screen.getByRole('tab', { name: /prd\.md/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await userEvent.click(within(editor()).getByRole('button', { name: 'Restore' }))
    expect(box()).toHaveValue('typed')
  })

  it('Upload is off while editing, and says why', async () => {
    await edit()
    const upload = screen.getByRole('button', { name: 'Upload document' })
    expect(upload).toBeDisabled()
    expect(upload).toHaveAttribute('title', 'Save or cancel your edits before uploading')
    await userEvent.click(within(editor()).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Upload document' })).toBeEnabled()
  })

  it.each(['notes.md', 'prd.md'])('an upload of %s that finishes after editing began leaves the editor open', async (name) => {
    render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
    await screen.findByRole('button', { name: 'Edit' })
    const answer = holdPut()
    fireEvent.change(screen.getByTestId('document-upload-input'), { target: { files: [new File(['uploaded'], name, { type: 'text/markdown' })] } })
    await userEvent.click(await screen.findByRole('button', { name: 'Replace' }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    type('typed')

    server.docs = docs().map((d) => (d.filename === name ? { ...d, content: 'uploaded', contentHash: 'hash-up' } : d))
    await answer({})
    await screen.findByText(`Uploaded ${name}`)
    expect(box()).toHaveValue('typed')

    // Once the editor closes, the page shows what the upload stored rather than the old text.
    if (name === 'prd.md') {
      await userEvent.click(within(editor()).getByRole('button', { name: 'Cancel' }))
      await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
      await waitFor(() => expect(screen.getByTestId('markdown')).toHaveTextContent('uploaded'))
    }
  })

  it('a list refresh keeps the editor open when someone else deleted the document', async () => {
    await edit()
    type('typed')
    server.docs = [doc('doc-2', 'notes.md', 'other doc')]
    // Renaming another document from its tab menu reads the list again.
    await renameOther()
    expect(box()).toHaveValue('typed')

    // Cancelling then moves to a document that still exists.
    await userEvent.click(within(editor()).getByRole('button', { name: 'Cancel' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(await screen.findByText('other doc')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /prd\.md/ })).not.toBeInTheDocument()
  })

  it('a save that returns after its editor was left does not close the editor opened since', async () => {
    await edit()
    type('first')
    const answer = holdPut()
    await userEvent.click(within(editor()).getByRole('button', { name: 'Save' }))
    await userEvent.click(screen.getByRole('tab', { name: /notes\.md/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await screen.findByText('other doc')
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(box('notes.md'), { target: { value: 'typed in notes' } })

    server.docs = docs().map((d) => (d.id === 'doc-1' ? { ...d, content: 'first', contentHash: 'h2' } : d))
    await answer({ contentHash: 'h2' })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(box('notes.md')).toHaveValue('typed in notes')
  })
})

describe('a document never looks lost', () => {
  it.each([['notes.md', 'text/markdown'], ['page.html', 'text/html']])('an empty %s keeps Edit and History', async (filename, contentType) => {
    server.docs = [{ ...doc('doc-1', filename, ''), contentType }]
    render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
    expect(await screen.findByText('Document content is empty.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'History' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(editor(filename)).toBeInTheDocument()
  })

  it('deleting the last document shows the empty state, not the tab the page was opened on', async () => {
    window.history.replaceState(null, '', '/?tab=activity')
    server.docs = [doc('doc-1', 'prd.md', 'line one')]
    render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
    await userEvent.click(await screen.findByRole('tab', { name: /prd\.md/ }))
    await screen.findByText('line one')
    await userEvent.click(screen.getByRole('button', { name: /prd\.md/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Delete/ }))
    expect(await screen.findByRole('button', { name: 'New document' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^Activity/ })).toHaveAttribute('aria-selected', 'false')
  })

  it('"Save as a new document" opens the new document', async () => {
    await edit()
    type('rescued text')
    server.docs = [doc('doc-2', 'notes.md', 'other doc')]
    server.put = (_name, body) => {
      if (body.baseContentHash !== undefined) return Promise.reject(Object.assign(new Error('gone'), { status: 409 }))
      server.docs = [...docs(), { ...doc('doc-3', 'prd.md', body.content), contentHash: 'h3' }]
      return Promise.resolve({ id: 'doc-3', contentHash: 'h3' })
    }
    await userEvent.click(within(editor()).getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save as a new document' }))

    await waitFor(() => expect(screen.getByTestId('markdown')).toHaveTextContent('rescued text'))
    expect(screen.getByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('doc=prd.md')
  })
})

async function renameOther() {
  await userEvent.click(screen.getByRole('button', { name: /notes\.md/ }))
  await userEvent.click(await screen.findByRole('menuitem', { name: /Rename/ }))
  const dialog = await screen.findByRole('dialog')
  const input = within(dialog).getByRole('textbox')
  await userEvent.clear(input)
  await userEvent.type(input, 'notes2.md')
  server.docs = docs().map((d) => (d.id === 'doc-2' ? { ...d, filename: 'notes2.md' } : d))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Rename' }))
  await screen.findByRole('tab', { name: /notes2\.md/ })
}
